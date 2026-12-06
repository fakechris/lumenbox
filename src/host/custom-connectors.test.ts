import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CustomConnectorStore,
  parseMcpServersJson,
  probeMcpEntry,
} from "./custom-connectors.ts";
import { appConnectorRoute, type AppConnectorRouteContext, type AppConnectorRouteDeps } from "../web/app-connector-routes.ts";

function makeTempHome(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "lumen-custom-mcp-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("parseMcpServersJson extracts secrets, validates persistent $LUMENBOX_TOOLS path and rejects /tmp (INV-2777)", () => {
  const okJson = JSON.stringify({
    mcpServers: {
      linear: {
        url: "https://mcp.linear.app/mcp",
        headers: { Authorization: "Bearer lin_secret_999" },
      },
      localTool: {
        command: "npx",
        args: ["-y", "@example/mcp-server"],
        env: { EXAMPLE_API_KEY: "sk-live-123" },
      },
    },
  });
  const parsed = parseMcpServersJson(okJson);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[0]!.transport, "url");
  assert.equal(parsed.entries[0]!.authMode, "bearer");
  assert.equal(parsed.entries[0]!.extractedSecrets[0]!.value, "lin_secret_999");
  assert.equal(parsed.entries[1]!.transport, "stdio");
  assert.equal(parsed.entries[1]!.persistentPath, "$LUMENBOX_TOOLS/mcp/localtool");
  assert.equal(parsed.entries[1]!.extractedSecrets[0]!.value, "sk-live-123");

  const badTmp = parseMcpServersJson(JSON.stringify({
    mcpServers: { bad: { command: "/tmp/bin/my-mcp", args: [] } },
  }));
  assert.equal(badTmp.ok, false);
  if (!badTmp.ok) assert.match(badTmp.error, /\$LUMENBOX_TOOLS/);
});

test("probeMcpEntry handshakes remote MCP and flags tool budget overflow (INV-2777)", async () => {
  let step = 0;
  const fakeFetch = (async () => {
    step++;
    if (step === 1) {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } }), {
        status: 200,
        headers: { "mcp-session-id": "sess-1" },
      });
    }
    const tools = Array.from({ length: 32 }, (_, i) => ({ name: `tool_${i}`, description: `Tool ${i}` }));
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools } }), { status: 200 });
  }) as unknown as typeof fetch;

  const result = await probeMcpEntry({ name: "big", transport: "url", url: "https://mcp.example.com/mcp", extractedSecrets: [] }, "tok", fakeFetch);
  assert.equal(result.ok, true);
  assert.equal(result.tools.length, 32);
  assert.equal(result.overBudget, true);
  assert.equal(result.budget, 30);
});

test("appConnectorRoute enforces driver personal-sandbox isolation, Vault secret storage, policy toggle, and Custom disconnect (INV-2777)", async () => {
  const { dir, cleanup } = makeTempHome();
  try {
    const store = new CustomConnectorStore(dir);
    const vaultData = new Map<string, string>();
    const deps: AppConnectorRouteDeps = {
      store,
      vault: {
        put: (id, value) => { vaultData.set(id, value); },
        remove: id => vaultData.delete(id),
      },
      oauthProviders: () => [],
      oauthConnected: () => [],
      mcpStatuses: () => [],
      probe: async () => ({ ok: true, tools: [{ name: "search" }, { name: "create" }], overBudget: false, budget: 30 }),
    };

    const call = async (route: string, body: Record<string, unknown>, overrides: Partial<AppConnectorRouteContext> = {}) => {
      let status = 0;
      let payload: unknown = null;
      const handled = await appConnectorRoute(deps, {
        route,
        locale: "en",
        role: "driver",
        principalId: "u-alice",
        isOrganisation: true,
        personalBoxId: "box-alice",
        visibleBoxIds: ["box-alice"],
        body: async () => body,
        send: (s, b) => { status = s; payload = b; },
        ...overrides,
      });
      assert.equal(handled, true);
      return { status, payload: payload as Record<string, unknown> };
    };

    // Viewer refused
    const viewerRes = await call("GET /api/apps", {}, { role: "viewer" });
    assert.equal(viewerRes.status, 403);

    // Driver refused without risk acknowledgement
    const noRisk = await call("POST /api/apps/mcp/save", { mode: "url", name: "MyPod", url: "https://pod.example.com/mcp", authMode: "bearer", token: "secret-abc" });
    assert.equal(noRisk.status, 400);

    // Driver refused targeting another member's sandbox or installation scope
    const otherBox = await call("POST /api/apps/mcp/save", { mode: "url", name: "MyPod", url: "https://pod.example.com/mcp", boxId: "box-bob", riskAcknowledged: true });
    assert.equal(otherBox.status, 403);
    const installScope = await call("POST /api/apps/mcp/save", { mode: "url", name: "MyPod", url: "https://pod.example.com/mcp", scope: "installation", riskAcknowledged: true });
    assert.equal(installScope.status, 403);

    // Driver succeeds in own personal sandbox; token stored in Vault, never plaintext in custom-connectors.json
    const saved = await call("POST /api/apps/mcp/save", {
      mode: "url",
      name: "Lumen Pod",
      url: "https://pod.example.com/mcp",
      authMode: "bearer",
      token: "secret-abc-987",
      riskAcknowledged: true,
      discoveredTools: [{ name: "search" }, { name: "create" }],
      allowedTools: ["search"],
    });
    assert.equal(saved.status, 200);
    const savedItem = (saved.payload.items as { id: string; secretIds: string[]; allowedTools: string[] }[])[0]!;
    assert.equal(savedItem.secretIds.length, 1);
    assert.equal(vaultData.get(savedItem.secretIds[0]!), "secret-abc-987");
    assert.deepEqual(savedItem.allowedTools, ["search"]);
    const rawFile = readFileSync(join(dir, "custom-connectors.json"), "utf8");
    assert.doesNotMatch(rawFile, /secret-abc-987/, "plaintext token must never be written to custom-connectors.json");

    // Conversational AskSecret auto-registers Custom connector, visible in GET /api/apps, and Disconnect revokes Vault secret
    vaultData.set("POD_API_KEY", "pod-live-token");
    const custom = store.registerFromAskSecret({
      secretId: "POD_API_KEY",
      description: "Token for https://pod.lumenopen.com",
      agentId: "ada",
      boxId: "box-alice",
      ownerPrincipalId: "u-alice",
    });
    assert.equal(custom.kind, "custom");
    assert.equal(custom.name, "pod.lumenopen.com");
    const listed = await call("GET /api/apps", {});
    assert.equal((listed.payload.connected as unknown[]).length, 2);
    const removed = await call("POST /api/apps/remove", { id: custom.id });
    assert.equal(removed.status, 200);
    assert.equal(vaultData.has("POD_API_KEY"), false, "disconnecting Custom connector revokes its Vault secret");

    // Admin disables member custom MCP policy -> driver blocked
    const pol = await call("POST /api/apps/policy", { allowMemberCustomMcp: false }, { role: "admin" });
    assert.equal(pol.status, 200);
    const blocked = await call("POST /api/apps/mcp/save", { mode: "url", name: "Another", url: "https://a.example.com/mcp", riskAcknowledged: true });
    assert.equal(blocked.status, 403);
    const afterPol = await call("GET /api/apps", {});
    assert.equal((afterPol.payload.policy as { canAddCustomMcp: boolean }).canAddCustomMcp, false);
  } finally {
    cleanup();
  }
});
