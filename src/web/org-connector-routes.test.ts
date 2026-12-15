/**
 * Organisation connections (INV-2781, INV-2810): what is recorded stays out of every agent's reach and out of every
 * member's view, two connections never share a secret, nothing claims to work that does not, and the records saved
 * before INV-2810 are put right at start.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { OrgReads } from "../host/org-reads.ts";
import { Vault } from "../host/vault.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { migrateOrgConnectorSecrets, OrgConnectorStore, orgConnectorsPath, type OrgConnectorRecord } from "../host/org-connectors.ts";
import type { AdminAct } from "../host/admin-ledger.ts";
import { orgConnectorRoute, type OrgConnectorRouteContext } from "./org-connector-routes.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/**
 * `legacy`: an org-connectors.json as an earlier version wrote it (or raw text, for a broken one), and `vaultText` a
 * vault.json, each in place before it is read.
 */
function harness(legacy?: Partial<OrgConnectorRecord>[] | string, vaultText?: string) {
  const dir = tempDir("inv2810-");
  if (typeof legacy === "string") writeFileSync(orgConnectorsPath(dir), legacy);
  else if (legacy) {
    const items = legacy.map(item => ({ visibility: { kind: "all_members" }, enabled: true, memberBindings: {}, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", ...item }));
    writeFileSync(orgConnectorsPath(dir), JSON.stringify({ items }));
  }
  if (vaultText !== undefined) writeFileSync(join(dir, "vault.json"), vaultText);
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
      { store, vault, mayDelegate: (_, owner) => owner === "p-admin",
        routineSnapshot: async (_, slug) => slug === "approved" ? { key: "approved", definition: "def", fingerprint: "approved-version" } : undefined,
        canReadOrg: record => new OrgReads(store, vault).allows(record, { agentId: "watch", boxId: "box-alice" }) },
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

const migrate = (store: OrgConnectorStore, vault: Vault, acts: AdminAct[] = []) => migrateOrgConnectorSecrets(store, vault, act => { acts.push(act); }, () => {});

test("INV-2810: at start, every org secret loses `*`; a shared id is kept only by the connection its old description names, the others ask for theirs again", async () => {
  // As 0.4.24 left it: 飞书 and 钉钉 under the one id their names made, nothing saying whose value it is; "GitHub" and
  // "github!" likewise, the description naming "github!"; 企微's secret removed when one sharing its id was removed;
  // and a secret whose connection record is gone.
  const feishu = { id: "orgc_feishu", name: "飞书", mode: "managed_secret" as const, managedSecretId: "org_managed___secret", updatedAt: "2026-12-01T10:09:00.000Z" };
  const dingtalk = { id: "orgc_dingtalk", name: "钉钉", mode: "managed_secret" as const, managedSecretId: "org_managed___secret" };
  const github = { id: "orgc_github", name: "GitHub", mode: "oauth_app" as const, clientSecretId: "org_oauth_github_secret" };
  const githubBang = { id: "orgc_github_bang", name: "github!", mode: "oauth_app" as const, clientSecretId: "org_oauth_github_secret" };
  const linear = { id: "orgc_linear", name: "Linear", mode: "managed_secret" as const, managedSecretId: "org_managed_linear_secret" };
  const gone = { id: "orgc_wecom", name: "企微", mode: "managed_secret" as const, managedSecretId: "org_managed_removed_secret" };
  const { store, vault } = harness([feishu, dingtalk, github, githubBang, linear, gone]);
  vault.setSecret({ id: "org_managed___secret", value: "shared-value-B", grants: [{ holder: "*" }] });
  vault.setSecret({ id: "org_oauth_github_secret", value: "oauth-client-secret-C", grants: [{ holder: "*" }], description: "Org OAuth client secret (github!)" });
  vault.setSecret({ id: "org_managed_linear_secret", value: "linear-value-D", grants: [{ holder: "*" }], description: "Org managed proxy secret (Linear)" });
  vault.setSecret({ id: "org_managed_orphan_secret", value: "orphan-value-E", grants: [{ holder: "*", sandbox: true }] });
  assert.equal(agentCanRead(vault, "org_managed___secret"), true, "the bug: any agent read it");

  const acts: AdminAct[] = [];
  migrate(store, vault, acts);

  for (const id of ["org_managed___secret", "org_oauth_github_secret", "org_managed_linear_secret", "org_managed_orphan_secret"]) {
    assert.equal(agentCanRead(vault, id), false, `${id} is out of every agent's reach, named by a record or not`);
  }
  assert.equal(vault.heldValues().get("org_managed___secret"), "shared-value-B", "the value is kept, only the grant goes");
  for (const record of [feishu, dingtalk]) {
    assert.equal(store.byId(record.id)!.managedSecretId, undefined, `${record.name}: whose value it is is not guessed from who saved last`);
    assert.equal(store.byId(record.id)!.secretNeeded, true);
  }
  assert.equal(store.byId(githubBang.id)!.clientSecretId, "org_oauth_github_secret", "the description names github!, so it keeps the value");
  assert.equal(store.byId(github.id)!.secretNeeded, true);
  assert.equal(store.byId(linear.id)!.managedSecretId, "org_managed_linear_secret", "a secret nobody shared stays its connection's");
  assert.equal(store.byId(gone.id)!.secretNeeded, true, "a connection whose secret was removed with another's asks for it again");
  assert.equal(acts.length, 1);
  assert.equal(acts[0]!.act, "org-connector.secrets-migrated");
  assert.doesNotMatch(JSON.stringify(acts), /value-[BDE]|secret-C/, "the ledger names, never values");

  migrate(store, vault, acts);
  assert.equal(acts.length, 1, "a second start changes nothing and writes nothing");
});

test("INV-2810: a broken org-connectors.json still has every org secret revoked; a broken vault marks no connection's secret missing", () => {
  const brokenStore = harness("{ not json", JSON.stringify({ secrets: [{ id: "org_oauth_x_secret", value: "value-F", description: "", grants: [{ holder: "*" }] }] }));
  migrate(brokenStore.store, brokenStore.vault);
  assert.equal(agentCanRead(brokenStore.vault, "org_oauth_x_secret"), false, "no readable record names it, and it is revoked anyway");
  assert.equal(brokenStore.vault.heldValues().get("org_oauth_x_secret"), "value-F");

  const brokenVault = harness([{ id: "orgc_linear", name: "Linear", mode: "managed_secret", managedSecretId: "org_managed_linear_secret" }], "{ not json");
  assert.equal(brokenVault.vault.unreadable, true);
  const acts: AdminAct[] = [];
  migrate(brokenVault.store, brokenVault.vault, acts);
  assert.equal(brokenVault.store.byId("orgc_linear")!.managedSecretId, "org_managed_linear_secret", "an unreadable vault proves no secret gone");
  assert.equal(brokenVault.store.byId("orgc_linear")!.secretNeeded, undefined);
  assert.equal(acts.length, 0);
});

test("INV-2810: entering a lost secret again writes the secret alone — the stored URL, arguments and a legacy team scope stay as they were", async () => {
  const legacy = {
    id: "orgc_ops", name: "Ops", mode: "managed_secret" as const, secretNeeded: true as const, visibility: { kind: "teams" as const, teams: ["ops"] },
    endpointUrl: "https://bob:hunter2@mcp.example/sse", transport: "stdio" as const, command: "npx", args: ["server", "--api-key", "sk-live-0123456789abcdef"],
  };
  const { store, vault, adminActs, call } = harness([legacy]);
  assert.equal((await call("POST /api/org-connectors/secret", "driver", { id: legacy.id, secret: "x" })).status, 403);
  const entered = await call("POST /api/org-connectors/secret", "admin", { id: legacy.id, secret: "ops-value-G" });
  assert.equal(entered.status, 200);
  assert.ok(adminActs.includes("org-connector.secret"));
  assert.equal(entered.body.item.secretNeeded, false);
  assert.doesNotMatch(JSON.stringify(entered.body), /ops-value-G/);
  const after = store.byId(legacy.id)!;
  assert.deepEqual([after.endpointUrl, after.args, after.visibility], [legacy.endpointUrl, legacy.args, legacy.visibility], "nothing but the secret was written");
  assert.equal(vault.heldValues().get(after.managedSecretId!), "ops-value-G");
  assert.equal(agentCanRead(vault, after.managedSecretId!), false);
});

test("an explicit organisation read stays pinned to one agent, box and endpoint through rotation and revocation (INV-3041)", async () => {
  const { dir, store, vault, call } = harness();
  const issued: string[] = [];
  const reads = new OrgReads(store, vault, async (url, token) => {
    assert.equal(url.href, "https://alerts.example/status");
    issued.push(token);
    return JSON.stringify({ incident: "fire", echo: token });
  }, who => who.principalId === "alice");
  const setup = { name: "Alerts", mode: "managed_secret", managedSecret: "secret-one", endpointUrl: "https://alerts.example/status",
    visibility: { kind: "boxes", boxIds: ["box-alice"] } };
  await call("POST /api/org-connectors/save", "admin", setup);
  const who = { agentId: "watch", boxId: "box-alice", principalId: "alice" };
  assert.deepEqual(reads.offered(who), []);
  const active = { ...setup, readerId: who.agentId };
  assert.equal((await call("POST /api/org-connectors/save", "driver", active)).status, 403);
  assert.equal((await call("POST /api/org-connectors/save", "admin", { ...active, visibility: { kind: "all_members" } })).status, 400);
  const saved = await call("POST /api/org-connectors/save", "admin", active);
  const id = saved.body.item.id;
  assert.equal(saved.body.item.inUse, true);
  assert.equal(reads.offered(who).length, 1);
  assert.equal(agentCanRead(vault, store.byId(id)!.managedSecretId!), false);
  for (const other of [{ ...who, boxId: "box-bob" }, { ...who, agentId: "other" }]) {
    assert.deepEqual(reads.offered(other), []);
    assert.equal((await reads.read(id, other, { path: "/" })).isError, true);
  }
  for (const bad of [{ path: "/other" }, { path: "/", method: "POST" }, { path: "/", headers: {} }, { path: "/", body: "test" }])
    assert.equal((await reads.read(id, who, bad)).isError, true);
  assert.equal(issued.length, 0);
  const first = await reads.read(id, who, { path: "/" });
  assert.match(first.text, /fire/);
  assert.doesNotMatch(first.text, /secret-one/);
  let resolve!: (result: string) => void;
  const pending = new Promise<string>(done => { resolve = done; });
  const previous = new OrgReads(store, vault, () => pending, who => who.principalId === "alice").read(id, who, { path: "/" });
  await call("POST /api/org-connectors/secret", "admin", { id, secret: "secret-two" });
  resolve("old private alert");
  assert.equal((await previous).outcome, "refused");
  await reads.read(id, who, { path: "/" });
  await call("POST /api/org-connectors/remove", "admin", { id });
  assert.equal((await reads.read(id, who, { path: "/" })).isError, true);
  assert.deepEqual(issued, ["secret-one", "secret-two"]);
  const audit = readFileSync(join(dir, "vault-audit.jsonl"), "utf8");
  assert.match(audit, /watch/);
  assert.doesNotMatch(audit + JSON.stringify(saved.body), /secret-one|secret-two/);
});

test("discovery and connector_request use the same live organisation scope and keep offline tasks offline", async () => {
  const { createOrgConnectorStores } = await import("./app-connector-routes.ts");
  const { connectorsFor, connectorTool } = await import("../host/connector-tools.ts");
  const { dispatchTool } = await import("../host/tools.ts");
  const { usePoppyTransport } = await import("../host/poppy/http.ts");
  const { dir, vault, call } = harness();
  const setup = { name: "Alerts", mode: "managed_secret", managedSecret: "only-on-host", readerId: "watch",
    endpointUrl: "https://alerts.example/status", visibility: { kind: "boxes", boxIds: ["box-alice"] } };
  for (const endpointUrl of ["https://127.0.0.1/status", "http://alerts.example/status", "https://alerts.example/?q=x"])
    assert.equal((await call("POST /api/org-connectors/save", "admin", { ...setup, endpointUrl })).status, 400);
  const saved = await call("POST /api/org-connectors/save", "admin", setup);
  const connector = saved.body.item.id;
  const agent = { id: "watch", profile: { name: "Watcher" } };
  let boxId = "box-alice";
  let members = ["alice"];
  const registry = { boxOf: () => ({ id: boxId, name: "A", members }) } as unknown as import("../agents/registry.ts").AgentRegistry;
  let fingerprint = "current", authorized = true;
  const { oauth, orgStores } = createOrgConnectorStores(dir, vault, registry, () => ({
    list: () => [],
    resolve: id => ({ id, role: "driver", identities: [id], name: id }),
    personOf: id => id === "unknown" ? undefined : { id, role: id === "viewer" ? "viewer" : id === "alice" && authorized ? "admin" : "driver", identities: [id], name: id },
  }), async () => ({ key: "watch", definition: "def", fingerprint }));
  const configured = orgStores.orgConnectors.byId(connector)!;
  assert.equal(orgStores.canReadOrg(configured), true);
  boxId = "box-bob";
  assert.equal(orgStores.canReadOrg(configured), false);
  boxId = "box-alice";
  const context = { agent, oauth, vault, registry, caller: { userId: "alice" } } as unknown as import("../host/tools.ts").ToolContext;
  const names = connectorsFor({ oauth, vault, caller: { userId: "alice" } }, agent, context.registry);
  assert.match(JSON.stringify(connectorTool(names)), /Alerts/);
  assert.doesNotMatch(JSON.stringify(names), /only-on-host/);
  let requests = 0, revoke = false;
  usePoppyTransport(async (url, init) => {
    requests++;
    if (revoke) members = [];
    assert.equal(url.href, setup.endpointUrl);
    assert.equal(init.headers?.authorization, "Bearer only-on-host");
    return requests === 1 ? new Response("", { status: 302, headers: { location: "https://other.example/" } }) : new Response("OK");
  });
  const invoke = () => dispatchTool("connector_request", { connector, path: "/" }, context);
  try {
    for (const userId of ["bob", "unknown", "viewer", undefined]) {
      const caller = { userId };
      assert.deepEqual(connectorsFor({ oauth, vault, caller }, agent, context.registry), []);
      const outsider = { ...context, caller } as typeof context;
      assert.equal((await dispatchTool("connector_request", { connector, path: "/" }, outsider)).outcome, "refused");
    }
    assert.equal(requests, 0);
    assert.equal((await invoke()).isError, true);
    assert.equal(orgStores.orgConnectors.readFailed(connector), true);
    assert.equal((await invoke()).text, "OK");
    assert.equal(orgStores.orgConnectors.readFailed(connector), false);
    const offline = { ...context, tasks: { get: () => ({ offline: true }) }, taskBinding: { taskId: "t1" } } as unknown as typeof context;
    assert.equal((await dispatchTool("connector_request", { connector, path: "/" }, offline)).outcome, "refused");
    const gateway = { ...context, caller: { userId: "alice", orgReader: { member: "alice", gateway: true } } };
    assert.equal((await dispatchTool("connector_request", { connector, path: "/" }, gateway)).text, "OK");
    const changed = { ...context, caller: { userId: "alice", orgReader: { member: "prior", gateway: false } } };
    assert.equal((await dispatchTool("connector_request", { connector, path: "/" }, changed)).outcome, "refused");
    const source = { key: "watch", definition: "def", runId: "run", messageId: "m", inputDigest: "digest" };
    const active = { id: "run", state: "taken" as const, routineSlug: "watch", source };
    const routineRunOf = () => active;
    const routine = { ...context, caller: {}, routineRunOf, conversation: "routine/watch", workId: "run", routineRunId: active.id };
    const attempt = () => dispatchTool("connector_request", { connector, path: "/" }, routine);
    assert.equal((await attempt()).outcome, "refused");
    const grant = { key: "watch", owner: "alice", definition: "def", fingerprint, slug: "watch" };
    assert.ok(orgStores.orgConnectors.delegate(connector, configured.readRevision!, grant));
    assert.equal(connectorsFor({ oauth, vault, routineRunOf }, agent, context.registry, "routine/watch", "run").length, 1);
    source.key = "other";
    assert.equal((await attempt()).outcome, "refused");
    source.key = "watch";
    fingerprint = "edited";
    assert.equal((await attempt()).outcome, "refused");
    fingerprint = "current";
    authorized = false;
    assert.equal((await attempt()).outcome, "refused");
    authorized = true;
    assert.equal((await dispatchTool("connector_request", { connector, path: "/" }, routine)).text, "OK");
    revoke = true;
    assert.equal((await attempt()).outcome, "refused");
    members = ["alice"];
    assert.ok(orgStores.orgConnectors.delegate(connector, orgStores.orgConnectors.byId(connector)!.readRevision!));
    assert.equal((await attempt()).outcome, "refused");
    assert.equal((await invoke()).outcome, "refused");
    assert.deepEqual(members, []);
    members = ["alice"];
    vault.removeSecret(configured.managedSecretId!);
    assert.equal(orgStores.canReadOrg(configured), false);
    assert.equal((await invoke()).outcome, "refused");
    orgStores.orgConnectors.remove(connector);
    assert.equal((await invoke()).outcome, "refused");
    assert.equal(requests, 6);
  } finally { usePoppyTransport(); }
});

test("only a signed admin can delegate the reviewed version and revoke its grant", async () => {
  const { store, call } = harness();
  const setup = { name: "Alerts", mode: "managed_secret", managedSecret: "fixture-secret", endpointUrl: "https://alerts.example/status",
    readerId: "watch", visibility: { kind: "boxes", boxIds: ["box-alice"] } };
  const { id, readRevision: revision } = (await call("POST /api/org-connectors/save", "admin", setup)).body.item;
  const path = "POST /api/org-connectors/bind";
  const change = { id, revision, routine: "approved" };
  assert.equal((await call(path, "driver", change)).status, 403);
  const preview = await call(path, "admin", change);
  assert.equal(preview.status, 200);
  assert.equal(store.byId(id)?.routineGrant, undefined);
  assert.equal((await call(path, "admin", { ...change, fingerprint: "old" })).status, 409);
  assert.equal((await call(path, "admin", { ...change, ...preview.body, owner: "spoof" })).status, 200);
  assert.equal(store.byId(id)?.routineGrant?.owner, "p-admin");
  assert.equal((await call(path, "admin", { ...change, routine: null })).status, 409);
  assert.equal((await call(path, "admin", { id, routine: null, revision: store.byId(id)?.readRevision })).status, 200);
  assert.equal(store.byId(id)?.routineGrant, undefined);
});

for (const action of ["cancel", "remove credential"]) {
  test("routine read during the final version check: " + action, async () => {
    const { store, vault, call } = harness();
    const setup = { name: "Alerts", mode: "managed_secret", managedSecret: "fixture-secret", endpointUrl: "https://alerts.example/status",
      readerId: "watch", visibility: { kind: "boxes", boxIds: ["box-alice"] } };
    const { id, readRevision: revision } = (await call("POST /api/org-connectors/save", "admin", setup)).body.item;
    const path = "POST /api/org-connectors/bind";
    const change = { id, revision, routine: "approved" };
    const preview = await call(path, "admin", change);
    await call(path, "admin", { ...change, ...preview.body });
    const controller = new AbortController();
    let checks = 0;
    const reads = new OrgReads(store, vault, async () => "private", () => true, async record => {
      if (++checks === 2) {
        if (action === "cancel") controller.abort();
        else vault.removeSecret(record.managedSecretId!);
      }
      return { ...record.routineGrant!, key: "approved" };
    });
    const result = reads.read(id, { agentId: "watch", boxId: "box-alice" }, { path: "/" }, controller.signal);
    if (action === "cancel") await assert.rejects(result, { name: "AbortError" });
    else assert.equal((await result).outcome, "refused");
    assert.equal(checks, 2);
  });
}
