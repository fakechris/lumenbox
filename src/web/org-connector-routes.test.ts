/**
 * Unit & security tests for Organisation Unified Connectors (INV-2781):
 *   - Mode A: Org OAuth app -> 1-click member bind (never leaks clientSecret) -> handover clears only outgoing member token
 *   - Mode B: Managed public secret -> host-side proxy header injection, out-of-scope refusal, zero plaintext in API response
 *   - Mode C: Shared MCP template -> member activates with personal key stored in personal scope
 *   - Policy Floor: readOnly / requireWriteApproval / blockedTools lock enforcement
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { Vault } from "../host/vault.ts";
import { isLockedByPolicyFloor, OrgConnectorStore } from "../host/org-connectors.ts";
import { orgConnectorRoute, type OrgConnectorRouteContext } from "./org-connector-routes.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("INV-2781: Mode A/B/C delivery, zero plaintext leakage, scope isolation, handover cleanup & policy floor", async () => {
  const dir = tempDir("inv2781-");
  const store = new OrgConnectorStore(dir);
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  const adminActs: string[] = [];

  async function call(
    route: string,
    role: OrgConnectorRouteContext["role"],
    bodyObj: Record<string, unknown> = {},
    overrides: Partial<OrgConnectorRouteContext> = {},
  ): Promise<{ status: number; body: Record<string, any> }> {
    let reply = { status: 0, body: {} as Record<string, any> };
    const handled = await orgConnectorRoute(
      { store, vault },
      {
        route,
        role,
        principalId: role === "driver" ? "alice" : "admin-1",
        personalBoxId: role === "driver" ? "box-alice" : "box-main",
        teams: role === "driver" ? ["engineering"] : [],
        visibleBoxIds: role === "driver" ? ["box-alice"] : ["box-main", "box-alice", "box-bob"],
        body: async () => bodyObj,
        send: (status, body) => { reply = { status, body: body as Record<string, any> }; },
        refusedAdmin: () => {
          if (role !== "admin") { reply = { status: 403, body: { code: "role-needed" } }; return true; }
          return false;
        },
        adminActRefused: act => { adminActs.push(act.act); return false; },
        log: () => {},
        ...overrides,
      },
    );
    assert.equal(handled, true);
    return reply;
  }

  // 1. Viewer is refused
  const viewerRes = await call("GET /api/org-connectors", "viewer");
  assert.equal(viewerRes.status, 403);

  // 2. Mode A: Admin creates Org OAuth app (clientSecret stored in Vault, never returned)
  const saveA = await call("POST /api/org-connectors/save", "admin", {
    name: "Corp Feishu",
    mode: "oauth_app",
    provider: "feishu",
    clientId: "cli_123",
    clientSecret: "super-secret-oauth-client",
    visibility: { kind: "all_members" },
    policyFloor: { requireWriteApproval: true },
  });
  assert.equal(saveA.status, 200);
  assert.equal(saveA.body.item.hasClientSecret, true);
  assert.equal(JSON.stringify(saveA.body).includes("super-secret-oauth-client"), false);
  assert.ok(adminActs.includes("org-connector.save"));

  // Member binds in 1 click without touching clientSecret
  const bindA = await call("POST /api/org-connectors/bind", "driver", { id: saveA.body.item.id });
  assert.equal(bindA.status, 200);
  assert.equal(bindA.body.item.bound, true);

  // Handover clears alice's binding for box-alice, while keeping Corp Feishu org app intact!
  const handover = await call("POST /api/org-connectors/handover-clear", "admin", { boxId: "box-alice" });
  assert.equal(handover.status, 200);
  assert.equal(handover.body.clearedCount, 1);
  assert.ok(adminActs.includes("org-connector.handover-clear"));
  const afterHandover = await call("GET /api/org-connectors", "driver");
  assert.equal(afterHandover.body.items[0].name, "Corp Feishu");
  assert.equal(afterHandover.body.items[0].bound, false);

  // 3. Mode B: Managed public secret (teams: ["engineering"]) — host proxy injects header, zero plaintext in API
  const saveB = await call("POST /api/org-connectors/save", "admin", {
    name: "Internal Warehouse MCP",
    mode: "managed_secret",
    endpointUrl: "https://mcp.internal.example/sse",
    managedSecret: "org-warehouse-token-999",
    visibility: { kind: "teams", teams: ["engineering"] },
    policyFloor: { readOnly: true },
  });
  assert.equal(saveB.status, 200);
  assert.equal(JSON.stringify(saveB.body).includes("org-warehouse-token-999"), false);

  const resolveSecret = (id: string) => vault.heldValues().get(id);
  const proxyOk = store.buildManagedProxyHeaders(
    saveB.body.item.id,
    { admin: false, teams: ["engineering"], visibleBoxIds: ["box-alice"] },
    resolveSecret,
  );
  assert.equal(proxyOk.ok, true);
  if (proxyOk.ok) assert.equal(proxyOk.headers.Authorization, "Bearer org-warehouse-token-999");

  const proxyDenied = store.buildManagedProxyHeaders(
    saveB.body.item.id,
    { admin: false, teams: ["sales"], visibleBoxIds: ["box-bob"] },
    resolveSecret,
  );
  assert.equal(proxyDenied.ok, false);
  if (!proxyDenied.ok) assert.equal(proxyDenied.reason, "forbidden");

  // 4. Mode C: Shared MCP template with personal key slot
  const saveC = await call("POST /api/org-connectors/save", "admin", {
    name: "Linear Template",
    mode: "shared_template",
    endpointUrl: "https://mcp.linear.app/sse",
    secretSlotName: "LINEAR_API_KEY",
    visibility: { kind: "all_members" },
  });
  assert.equal(saveC.status, 200);
  const bindCMissing = await call("POST /api/org-connectors/bind", "driver", { id: saveC.body.item.id });
  assert.equal(bindCMissing.status, 400);
  const bindCOk = await call("POST /api/org-connectors/bind", "driver", {
    id: saveC.body.item.id,
    personalSecret: "lin_api_alice_123",
  });
  assert.equal(bindCOk.status, 200);
  assert.equal(bindCOk.body.item.bound, true);
  assert.equal(JSON.stringify(bindCOk.body).includes("lin_api_alice_123"), false);

  // 5. Policy floor lock checks
  assert.deepEqual(isLockedByPolicyFloor({ readOnly: true }, { isWrite: true }), { locked: true, reason: "read_only" });
  assert.deepEqual(isLockedByPolicyFloor({ readOnly: true }, { isWrite: false }), { locked: false });
  assert.deepEqual(isLockedByPolicyFloor({ requireWriteApproval: true }, { isWrite: true }), { locked: true, reason: "write_approval" });
  assert.deepEqual(isLockedByPolicyFloor({ blockedTools: ["drop_table"] }, { isWrite: false, toolName: "drop_table" }), { locked: true, reason: "blocked_tool" });
});
