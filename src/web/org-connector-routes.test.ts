/**
 * Organisation connections (INV-2781, INV-2810): what is recorded stays out of every agent's reach and out of every
 * member's view, two connections never share a secret, nothing claims to work that does not, and the records saved
 * before INV-2810 are put right at start.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { Vault } from "../host/vault.ts";
import { writeFileSync } from "node:fs";
import { migrateOrgConnectorSecrets, OrgConnectorStore, orgConnectorsPath, type OrgConnectorRecord } from "../host/org-connectors.ts";
import type { AdminAct } from "../host/admin-ledger.ts";
import { orgConnectorRoute, type OrgConnectorRouteContext } from "./org-connector-routes.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** `legacy`: an org-connectors.json as an earlier version wrote it, in place before the store reads it. */
function harness(legacy?: Partial<OrgConnectorRecord>[]) {
  const dir = tempDir("inv2810-");
  if (legacy) {
    const items = legacy.map(item => ({ visibility: { kind: "all_members" }, enabled: true, memberBindings: {}, ...item }));
    writeFileSync(orgConnectorsPath(dir), JSON.stringify({ items }));
  }
  const store = new OrgConnectorStore(dir);
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  const adminActs: string[] = [];
  async function call(
    route: string,
    role: OrgConnectorRouteContext["role"],
    bodyObj: Record<string, unknown> = {},
  ): Promise<{ status: number; body: Record<string, any> }> {
    let reply = { status: 0, body: {} as Record<string, any> };
    const handled = await orgConnectorRoute(
      { store, vault },
      {
        route,
        role,
        personId: role === "driver" ? "p-alice" : "p-admin",
        principalId: role === "driver" ? "feishu:ou_alice" : "web:admin",
        visibleBoxIds: role === "driver" ? ["box-alice"] : ["box-main", "box-alice", "box-bob"],
        body: async () => bodyObj,
        send: (status, body) => { reply = { status, body: body as Record<string, any> }; },
        refusedAdmin: () => {
          if (role !== "admin") { reply = { status: 403, body: { code: "role-needed" } }; return true; }
          return false;
        },
        adminActRefused: act => { adminActs.push(act.act); return false; },
        log: () => {},
      },
    );
    assert.equal(handled, true);
    return reply;
  }
  return { dir, store, vault, adminActs, call };
}

/** Every way an agent's turn asks the vault for a secret: a host command, a sandbox command, a browser fill. */
function agentCanRead(vault: Vault, id: string): boolean {
  const caller = { agentId: "agent-of-alice", principalId: "p-alice", boxId: "box-alice" };
  return vault.resolve(id, caller) !== undefined || vault.resolve(id, { ...caller, where: "sandbox" }) !== undefined
    || vault.covers(id, caller) || vault.usernameOf(id, caller) !== undefined;
}

test("INV-2810: an organisation secret is stored for the host only, under an id of its own, and no member's agent can read it", async () => {
  const { store, vault, adminActs, call } = harness();
  assert.equal((await call("GET /api/org-connectors", "viewer")).status, 403);

  const feishu = await call("POST /api/org-connectors/save", "admin", { name: "飞书", mode: "managed_secret", endpointUrl: "https://mcp.example/feishu", managedSecret: "feishu-secret-A" });
  const dingtalk = await call("POST /api/org-connectors/save", "admin", { name: "钉钉", mode: "managed_secret", endpointUrl: "https://mcp.example/dingtalk", managedSecret: "dingtalk-secret-B" });
  const oauth = await call("POST /api/org-connectors/save", "admin", { name: "GitHub", mode: "oauth_app", provider: "github", clientId: "cli_1", clientSecret: "oauth-client-secret-C" });
  assert.equal(feishu.status, 200);
  assert.ok(adminActs.includes("org-connector.save"));
  for (const reply of [feishu, dingtalk, oauth]) assert.doesNotMatch(JSON.stringify(reply.body), /secret-[ABC]/, "a save never answers with the value");

  const [a, b, c] = [feishu, dingtalk, oauth].map(reply => store.byId(reply.body.item.id)!) as [OrgConnectorRecord, OrgConnectorRecord, OrgConnectorRecord];
  const ids = [a.managedSecretId!, b.managedSecretId!, c.clientSecretId!];
  assert.equal(new Set(ids).size, 3, "two names of only Chinese characters no longer share one id");
  for (const id of ids) {
    assert.deepEqual(vault.list().find(secret => secret.id === id)?.grants, [], "no grant: not `*`, not anyone");
    assert.equal(agentCanRead(vault, id), false, `a member's agent reads ${id} by no route`);
  }
  assert.equal(vault.heldValues().get(b.managedSecretId!), "dingtalk-secret-B", "saving 钉钉 kept its own value");

  const members = await call("GET /api/org-connectors", "driver");
  assert.doesNotMatch(JSON.stringify(members.body), /secret-[ABC]/);
  assert.ok(members.body.items.every((item: { inUse: boolean }) => item.inUse === false), "nothing is shown as ready");

  assert.equal((await call("POST /api/org-connectors/remove", "admin", { id: a.id })).status, 200);
  assert.equal(vault.heldValues().has(a.managedSecretId!), false, "飞书's secret goes with it");
  assert.equal(vault.heldValues().get(b.managedSecretId!), "dingtalk-secret-B", "removing 飞书 leaves 钉钉's secret");
});

test("INV-2810: what is not wired says so — binding is refused, a team scope and a credential in a URL or argument are refused, members see URLs without credentials", async () => {
  const { store, call } = harness();
  const template = await call("POST /api/org-connectors/save", "admin", { name: "Linear", mode: "shared_template", endpointUrl: "https://mcp.linear.app/sse", secretSlotName: "LINEAR_API_KEY" });
  const bind = await call("POST /api/org-connectors/bind", "driver", { id: template.body.item.id, personalSecret: "lin_api_alice" });
  assert.equal(bind.status, 409, "no member sign-in or key reaches an agent yet, so nothing is bound");
  assert.equal(bind.body.code, "org-connectors-not-in-use");
  assert.equal(Object.keys(store.byId(template.body.item.id)!.memberBindings).length, 0);

  assert.equal((await call("POST /api/org-connectors/save", "admin", { name: "Ops", mode: "managed_secret", visibility: { kind: "teams", teams: ["ops"] } })).body.code, "org-connectors-scope-unsupported");
  assert.equal((await call("POST /api/org-connectors/save", "admin", { name: "Leaky", mode: "managed_secret", endpointUrl: "https://bob:hunter2@mcp.example/sse" })).body.code, "org-connectors-inline-secret");
  assert.equal((await call("POST /api/org-connectors/save", "admin", { name: "Leaky", mode: "shared_template", command: "npx", args: ["server", "--api-key", "sk-live-0123456789abcdef"] })).body.code, "org-connectors-inline-secret");
  assert.equal((await call("POST /api/org-connectors/save", "admin", { name: "Leaky", mode: "managed_secret", authHeader: "Bearer sk-live-0123456789abcdef" })).body.code, "org-connectors-auth-header-invalid");

  // A record saved before INV-2810 with credentials in it: members see it cleaned.
  store.upsert({ name: "Legacy", mode: "shared_template", endpointUrl: "https://bob:hunter2@mcp.example/sse?token=sk-live-0123456789abcdef&team=x", transport: "stdio",
    command: "npx", args: ["server", "--api-key", "sk-live-0123456789abcdef"], authHeader: "Bearer sk-live-0123456789abcdef", visibility: { kind: "all_members" }, enabled: true });
  const seen = JSON.stringify((await call("GET /api/org-connectors", "driver")).body);
  assert.doesNotMatch(seen, /hunter2|sk-live-0123456789abcdef/, "no credential in what a member reads");
  assert.match(seen, /mcp\.example\/sse/, "the endpoint itself is still shown");
});

test("INV-2810: at start, connections that shared one secret id keep it for the one saved last, the others ask for theirs again, and `*` is revoked", async () => {
  // As 0.4.24 left it: 钉钉 saved after 飞书 under the one id both names made, granted to every agent, so the value there
  // is 钉钉's; GitHub alone; 企微's secret removed when a connection sharing its id was removed.
  const at = (minute: number) => `2026-12-01T10:0${minute}:00.000Z`;
  const feishu = { id: "orgc_feishu", name: "飞书", mode: "managed_secret" as const, managedSecretId: "org_managed___secret", createdAt: at(1), updatedAt: at(1) };
  const dingtalk = { id: "orgc_dingtalk", name: "钉钉", mode: "managed_secret" as const, managedSecretId: "org_managed___secret", createdAt: at(2), updatedAt: at(3) };
  const github = { id: "orgc_github", name: "GitHub", mode: "oauth_app" as const, clientSecretId: "org_oauth_github_secret", createdAt: at(1), updatedAt: at(1) };
  const gone = { id: "orgc_wecom", name: "企微", mode: "managed_secret" as const, managedSecretId: "org_managed_removed_secret", createdAt: at(1), updatedAt: at(4) };
  const { store, vault, call } = harness([feishu, dingtalk, github, gone]);
  vault.setSecret({ id: "org_managed___secret", value: "dingtalk-secret-B", grants: [{ holder: "*" }] });
  vault.setSecret({ id: "org_oauth_github_secret", value: "oauth-client-secret-C", grants: [{ holder: "*" }] });
  assert.equal(agentCanRead(vault, "org_managed___secret"), true, "the bug: any agent read it");

  const acts: AdminAct[] = [];
  migrateOrgConnectorSecrets(store, vault, act => { acts.push(act); }, () => {});

  assert.equal(agentCanRead(vault, "org_managed___secret"), false);
  assert.equal(agentCanRead(vault, "org_oauth_github_secret"), false);
  assert.equal(vault.heldValues().get("org_managed___secret"), "dingtalk-secret-B", "the value is kept, only the grant goes");
  assert.equal(store.byId(dingtalk.id)!.managedSecretId, "org_managed___secret", "the connection saved last keeps the value it saved");
  assert.equal(store.byId(dingtalk.id)!.secretNeeded, undefined);
  assert.equal(store.byId(feishu.id)!.managedSecretId, undefined, "飞书 no longer points at 钉钉's secret");
  assert.equal(store.byId(feishu.id)!.secretNeeded, true, "飞书 asks for its secret again");
  assert.equal(store.byId(gone.id)!.secretNeeded, true, "a connection whose secret was removed with another's asks for it again");
  assert.equal(store.byId(github.id)!.clientSecretId, "org_oauth_github_secret");
  assert.equal(acts.length, 1);
  assert.equal(acts[0]!.act, "org-connector.secrets-migrated");
  assert.doesNotMatch(JSON.stringify(acts), /secret-[BC]/, "the ledger names, never values");

  migrateOrgConnectorSecrets(store, vault, act => { acts.push(act); }, () => {});
  assert.equal(acts.length, 1, "a second start changes nothing and writes nothing");

  // The admin enters 飞书's secret again: it gets an id of its own, and 钉钉's is untouched.
  const resaved = await call("POST /api/org-connectors/save", "admin", { id: feishu.id, name: "飞书", mode: "managed_secret", managedSecret: "feishu-secret-A" });
  assert.equal(resaved.body.item.secretNeeded, false);
  const feishuId = store.byId(feishu.id)!.managedSecretId!;
  assert.notEqual(feishuId, "org_managed___secret");
  assert.equal(vault.heldValues().get(feishuId), "feishu-secret-A");
  assert.equal(vault.heldValues().get("org_managed___secret"), "dingtalk-secret-B");
});
