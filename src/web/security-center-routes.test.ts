/**
 * Unit tests for Secure Store & Permissions Ledger routes (INV-2778).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveHostSecrets } from "../host/host-secrets.ts";
import { sandboxSecretsFor } from "../host/sandbox-secrets.ts";
import { Vault } from "../host/vault.ts";
import { migratePersonalBoxGrants } from "../host/vault-box-grants.ts";
import { PolicyGate } from "../host/policy.ts";
import { BrowserSessionStore } from "../host/browser-session-store.ts";
import { maskAccountIdentifier, revokeStoredBrowserSession, securityCenterRoute, type SecurityCenterContext, type SecurityCenterDeps } from "./security-center-routes.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import vm from "node:vm";
import { NEXT_SET_VAULT_JS } from "./next-set-vault-ui.ts";

useTempDirCleanup();

test("maskAccountIdentifier masks email and username identifiers without leaking full values (INV-2778)", () => {
  assert.equal(maskAccountIdentifier("sally@gmail.com"), "s***@g***.com");
  assert.equal(maskAccountIdentifier("alice.smith@corp.example.io"), "a***@c***.io");
  assert.equal(maskAccountIdentifier("chris"), "ch***s");
  assert.equal(maskAccountIdentifier("ab"), "a***");
});

test("securityCenterRoute enforces member isolation, hides plaintext, and supports permissions ledger + reset (INV-2778)", async () => {
  const dir = tempDir("inv2778-");
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  const askModes = new PolicyGate({ path: join(dir, "policy.jsonl") });
  const sessions = new BrowserSessionStore(dir);
  const standing = [
    { fingerprint: "fp-alice", agentId: "agent-alice", description: "git status" },
    { fingerprint: "fp-bob", agentId: "agent-bob", description: "rm -rf" },
  ];
  const adminActs: string[] = [];

  // Seed an organisation-wide secret and another member's secret
  vault.setSecret({ id: "ORG_MASTER_KEY", description: "Org key", value: "super-secret-org", grants: [{ holder: "*" }] });
  vault.setSecret({ id: "BOB_TOKEN", description: "Bob token", value: "super-secret-bob", grants: [{ holder: "principal:bob" }] });

  sessions.upsert({
    boxId: "box-alice",
    display: 1,
    domain: "linear.app",
    origin: "https://linear.app",
    source: "desktop-ui",
    cookieCount: 4,
    storageKeys: 1,
    importedAt: "2026-12-06T00:00:00Z",
  });
  sessions.upsert({
    boxId: "box-bob",
    display: 1,
    domain: "notion.so",
    origin: "https://notion.so",
    source: "desktop-ui",
    cookieCount: 2,
    storageKeys: 0,
    importedAt: "2026-12-06T00:00:00Z",
  });

  const deps: SecurityCenterDeps = {
    vault,
    neededBy: () => ({}),
    askModes,
    connectors: () => [],
    browserSites: () => ["intranet.example.com"],
    browserSessions: () => sessions.list(),
    revokeBrowserSession: record => revokeStoredBrowserSession(
      record,
      async (boxId) => ({ boxId: boxId ?? "box-alice", result: { ok: true, url: "", title: "", snapshot: "", note: "cleared" } }),
      (b, d, dom) => sessions.remove(b, d, dom),
    ),
    standingGrants: () => [...standing],
    revokeStanding: fp => {
      const idx = standing.findIndex(item => item.fingerprint === fp);
      if (idx < 0) return false;
      standing.splice(idx, 1);
      return true;
    },
    routines: async () => [
      { agentId: "agent-alice", name: "Daily digest", triggerType: "schedule", enabled: true },
      { agentId: "agent-bob", name: "Bob sync", triggerType: "schedule", enabled: true },
    ],
  };

  async function call(
    route: string,
    role: SecurityCenterContext["role"],
    bodyObj: Record<string, unknown> = {},
    overrides: Partial<SecurityCenterContext> = {},
  ): Promise<{ status: number; body: Record<string, any> }> {
    let reply = { status: 0, body: {} as Record<string, any> };
    const handled = await securityCenterRoute(deps, {
      route,
      role,
      principalId: role === "driver" ? "alice" : "admin-1",
      isOrganisation: true,
      personalBoxId: role === "driver" ? "box-alice" : "box-main",
      visibleBoxIds: role === "driver" ? ["box-alice"] : ["box-main", "box-alice", "box-bob"],
      ownAgentIds: role === "driver" ? ["agent-alice"] : ["agent-main"],
      own: role === "driver" ? { boxIds: ["box-alice"], agentIds: ["agent-alice"] } : { boxIds: ["box-main"], agentIds: ["agent-main"] },
      seesAgent: id => role === "admin" || id === "agent-alice",
      body: async () => bodyObj,
      send: (status, body) => { reply = { status, body: body as Record<string, any> }; },
      refusedAdmin: () => {
        if (role !== "admin") { reply = { status: 403, body: { code: "role-needed" } }; return true; }
        return false;
      },
      adminActRefused: act => { adminActs.push(act.act); return false; },
      log: () => {},
      ...overrides,
    });
    assert.equal(handled, true, `expected ${route} to be handled`);
    return reply;
  }

  // 1. Viewer is refused
  const viewerRes = await call("GET /api/secure-store", "viewer");
  assert.equal(viewerRes.status, 403);
  assert.equal(viewerRes.body.code, "security-denied");

  // 2. Driver cannot see ORG_MASTER_KEY or BOB_TOKEN
  const initialDriver = await call("GET /api/secure-store", "driver");
  assert.equal(initialDriver.status, 200);
  assert.deepEqual(initialDriver.body.websites, []);
  assert.deepEqual(initialDriver.body.apiKeys, []);

  // 3. Driver saves a website login credential: masked account returned, plaintext NEVER returned
  const saveWeb = await call("POST /api/secure-store/save", "driver", {
    kind: "website",
    site: "https://github.com/login",
    account: "alice@company.com",
    value: "my-top-secret-password",
  });
  assert.equal(saveWeb.status, 200);
  assert.equal(saveWeb.body.item.kind, "website");
  assert.deepEqual(saveWeb.body.item.domains, ["github.com"]);
  assert.equal(saveWeb.body.item.maskedAccount, "a***@c***.com");
  assert.equal(JSON.stringify(saveWeb.body).includes("my-top-secret-password"), false);

  // 4. Driver cannot overwrite or remove ORG_MASTER_KEY or BOB_TOKEN
  const overwriteOrg = await call("POST /api/secure-store/save", "driver", { kind: "api", id: "ORG_MASTER_KEY", value: "hijack" });
  assert.equal(overwriteOrg.status, 403);
  assert.equal(overwriteOrg.body.code, "security-secret-denied");
  // An organisation connection's secret is granted to nobody (INV-2810): not even an Admin re-grants one through these routes.
  vault.setSecret({ id: "org_managed_abc", value: "org-held", grants: [] });
  for (const [route, body] of [
    ["POST /api/secure-store/save", { kind: "api", id: "org_managed_abc", value: "x", scope: "organisation" }],
    ["POST /api/secure-store/save", { kind: "api", id: "ORG_OAUTH_NEW", value: "x" }],
    ["POST /api/vault", { id: "org_managed_abc", grants: [{ holder: "*" }] }],
  ] as const) {
    const reserved = await call(route, "admin", body);
    assert.equal(reserved.body.code, "secret-id-reserved", `${route} ${body.id}`);
  }
  assert.deepEqual(vault.list().find(s => s.id === "org_managed_abc")?.grants, [], "still granted to nobody");
  vault.removeSecret("org_managed_abc");

  const removeBob = await call("POST /api/secure-store/remove", "driver", { id: "BOB_TOKEN" });
  assert.equal(removeBob.status, 404);
  assert.equal(removeBob.body.code, "security-secret-not-found");
  assert.ok(vault.list().some(s => s.id === "BOB_TOKEN"), "Bob's token must remain intact");

  // 5. Driver reads Permissions Ledger — scoped to alice's own sandbox/agents
  const permBefore = await call("GET /api/permissions", "driver");
  assert.equal(permBefore.status, 200);
  assert.equal(permBefore.body.defaultMode, "important_only");
  assert.equal(permBefore.body.counts.websites, 1);
  assert.equal(permBefore.body.counts.local, 1);
  assert.equal(permBefore.body.counts.routines, 1);

  // 6. Switch default approval mode to always_ask
  const setMode = await call("POST /api/permissions/default", "driver", { defaultMode: "always_ask" });
  assert.equal(setMode.status, 200);
  assert.equal(setMode.body.defaultMode, "always_ask");
  assert.equal(askModes.askMode("alice").defaultMode, "always_ask", "the page writes the gate's own record (INV-2820)");

  // 7. Clear sandbox browser cookies clears only alice's box, not bob's
  const clearRes = await call("POST /api/permissions/clear-browser", "driver");
  assert.equal(clearRes.status, 200);
  assert.equal(clearRes.body.clearedCount, 1);
  assert.equal(sessions.list().length, 1);
  assert.equal(sessions.list()[0]!.boxId, "box-bob");

  // 8. Reset defaults restores important_only and revokes only alice's standing grant
  const resetRes = await call("POST /api/permissions/reset", "driver");
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.body.defaultMode, "important_only");
  assert.equal(resetRes.body.revokedCount, 1);
  assert.equal(standing.length, 1);
  assert.equal(standing[0]!.agentId, "agent-bob");

  // 9. Admin mutation records admin ledger acts
  const adminMode = await call("POST /api/permissions/default", "admin", { defaultMode: "always_ask" });
  assert.equal(adminMode.status, 200);
  assert.ok(adminActs.includes("permissions.default"));
});

test("INV-2792: personal install usability & box: migration, per-owner site isolation, admin non-overwrite, usable username, and untrimmed value", async () => {
  const dir = tempDir("inv2792-");
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
    const askModes = new PolicyGate({ path: join(dir, "policy.jsonl") });
    const call = async (route: string, role: "admin" | "driver", body: Record<string, unknown>, opts: { principalId?: string; personalBoxId?: string; isOrganisation?: boolean } = {}) => {
      let status = 0;
      let payload: any = null;
      await securityCenterRoute(
        {
          vault,
          neededBy: () => ({}),
          askModes,
          connectors: () => [],
          browserSites: () => [],
          browserSessions: () => [],
          revokeBrowserSession: async () => true,
          standingGrants: () => [],
          revokeStanding: () => false,
          routines: () => [],
        },
        {
          route,
          role,
          principalId: opts.principalId,
          isOrganisation: opts.isOrganisation ?? true,
          personalBoxId: opts.personalBoxId,
          visibleBoxIds: opts.personalBoxId ? [opts.personalBoxId] : [],
          ownAgentIds: ["agent-1"],
          own: { boxIds: opts.personalBoxId ? [opts.personalBoxId] : [], agentIds: ["agent-1"] },
          seesAgent: () => true,
          body: async () => body,
          send: (s, b) => { status = s; payload = b; },
          refusedAdmin: () => false,
          adminActRefused: () => false,
          log: () => {},
        },
      );
      return { status, body: payload };
    };

    // Two admins using one agent have distinct command bindings even when their display names normalize alike.
    const saveKey = (principalId: string, scope: string, value: string, sandbox = true) =>
      call("POST /api/secure-store/save", "admin", { kind: "api", scope, id: "SERVICE_KEY", value, sandbox }, { principalId });
    const first = await saveKey("a-b", "personal", "first");
    const second = await saveKey("a_b", "personal", "second");
    const org = await saveKey("a-b", "organisation", "shared");
    assert.equal(first.body.item.name, "SERVICE_KEY");
    assert.equal(second.body.item.name, "SERVICE_KEY");
    assert.equal(org.body.item.name, "ORG__SERVICE_KEY");
    assert.equal(new Set([first.body.item.id, second.body.item.id, org.body.item.id]).size, 3);
    const inventory = (await call("GET /api/secure-store", "admin", {}, { principalId: "a-b" })).body.apiKeys;
    assert.ok(inventory.some((item: { id: string; restricted?: boolean }) => item.id === second.body.item.id && item.restricted));
    const driver = (await call("GET /api/secure-store", "driver", {}, { principalId: "a-b" })).body.apiKeys;
    assert.ok(!driver.some((item: { id: string }) => item.id === second.body.item.id));
    const host = (principalId: string) => resolveHostSecrets(vault, ["SERVICE_KEY", "ORG__SERVICE_KEY"], "fixture",
      { agentId: "agent-1", principalId, scopeGrants: () => false }).env;
    assert.deepEqual(host("a_b"), { SERVICE_KEY: "second", ORG__SERVICE_KEY: "shared" });
    assert.deepEqual(host("a-b"), { SERVICE_KEY: "first", ORG__SERVICE_KEY: "shared" });
    const reopened = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
    assert.equal(reopened.resolve(first.body.item.id, { agentId: "agent-1", principalId: "a_b", scopeGrants: true }), undefined);
    assert.equal(reopened.resolve(first.body.item.id, { agentId: "agent-1", scopeGrants: true }), undefined);
    const box = (userId: string) => sandboxSecretsFor({ vault, agent: { id: "agent-1", profile: { name: "Ada" } }, caller: { userId } } as Parameters<typeof sandboxSecretsFor>[0],
      ["SERVICE_KEY"], undefined, "fixture", false);
    assert.deepEqual((box("a_b") as { ok: { env: unknown } }).ok.env, { SERVICE_KEY: "second" });
    await saveKey("a-b", "personal", "rotated", false);
    assert.ok("refused" in box("a-b")!);
    assert.equal(host("a-b").SERVICE_KEY, "rotated");
    assert.equal((await call("POST /api/secure-store/remove", "driver", { id: first.body.item.id }, { principalId: "a_b" })).status, 404);
    await call("POST /api/secure-store/remove", "driver", { id: first.body.item.id }, { principalId: "a-b" });
    assert.deepEqual(host("a-b"), { ORG__SERVICE_KEY: "shared" });
    assert.equal(host("a_b").SERVICE_KEY, "second");

    // 1. Personal installation (no principalId): default personal save is immediately usable by agent; untrimmed value & usable username preserved
    const personalSave = await call("POST /api/secure-store/save", "admin", {
      kind: "website",
      domains: "github.com",
      account: "chris@example.com",
      value: "  leading-and-trailing-pw  ",
      label: "GitHub",
    }, { principalId: undefined, personalBoxId: "box-local", isOrganisation: false });
    assert.equal(personalSave.status, 200);
    const personalId = personalSave.body.item.id as string;
    assert.equal(vault.covers(personalId, { agentId: "agent-1" }), true, "personal install secret must be covered for agent");
    assert.equal(vault.resolve(personalId, { agentId: "agent-1" }), "  leading-and-trailing-pw  ", "secret value must not be trimmed");
    assert.equal(vault.usernameOf(personalId, { agentId: "agent-1" }), "chris@example.com", "usable username must be stored");
    assert.equal(JSON.stringify(personalSave.body).includes("chris@example.com"), false, "UI response stays masked");

    // 2. Reading the page writes nothing: a legacy box:<id> grant is moved once at start (INV-2808, vault-box-grants.test.ts)
    vault.setSecret({ id: "legacy_box_secret", value: "old-val", grants: [{ holder: "box:box-local" }] });
    const getPersonal = await call("GET /api/secure-store", "admin", {}, { principalId: undefined, personalBoxId: "box-local", isOrganisation: false });
    assert.equal(getPersonal.status, 200);
    assert.deepEqual(vault.list().find(s => s.id === "legacy_box_secret")?.grants, [{ holder: "box:box-local" }]);

    // 3. Organisation: Alice, Bob, and Admin each save github.com without overwriting each other
    const aliceSave = await call("POST /api/secure-store/save", "driver", {
      kind: "website", domains: "github.com", account: "alice@co.com", value: "alice-pw",
    }, { principalId: "u-alice", personalBoxId: "box-alice" });
    assert.equal(aliceSave.status, 200);
    const aliceId = aliceSave.body.item.id as string;

    const bobSave = await call("POST /api/secure-store/save", "driver", {
      kind: "website", domains: "github.com", account: "bob@co.com", value: "bob-pw",
    }, { principalId: "u-bob", personalBoxId: "box-bob" });
    assert.equal(bobSave.status, 200);
    const bobId = bobSave.body.item.id as string;
    assert.notEqual(aliceId, bobId);

    const adminSave = await call("POST /api/secure-store/save", "admin", {
      kind: "website", domains: "github.com", account: "admin@co.com", value: "admin-pw", scope: "personal",
    }, { principalId: "u-admin", personalBoxId: "box-admin" });
    assert.equal(adminSave.status, 200);
    const adminId = adminSave.body.item.id as string;
    assert.notEqual(adminId, aliceId);
    assert.equal(vault.resolve(aliceId, { agentId: "agent-a", principalId: "u-alice" }), "alice-pw");
    assert.equal(vault.resolve(bobId, { agentId: "agent-b", principalId: "u-bob" }), "bob-pw");

    // Admin explicitly targeting Alice's secret ID is refused, held or not (does not overwrite Alice's personal secret)
    const adminOverwriteAlice = await call("POST /api/secure-store/save", "admin", {
      id: aliceId, kind: "website", domains: "github.com", value: "hijacked", scope: "personal",
    }, { principalId: "u-admin", personalBoxId: "box-admin" });
    assert.deepEqual([adminOverwriteAlice.status, adminOverwriteAlice.body.code], [400, "secret-id-reserved"]);
    assert.equal(vault.resolve(aliceId, { agentId: "agent-a", principalId: "u-alice" }), "alice-pw");

    // INV-2822: two long sites that differ only past the 64th character of their id are two secrets, not one overwriting the other.
    const alice = { principalId: "u-alice", personalBoxId: "box-alice" };
    const longSite = (region: string) => call("POST /api/secure-store/save", "driver", { kind: "website", domains: `quarterly-reports.department-of-regional-statistics.${region}.example.org`, value: `pw-${region}` }, alice);
    const east = await longSite("east"), west = await longSite("west");
    assert.notEqual(east.body.item.id, west.body.item.id);
    assert.ok(east.body.item.name.length <= 64 && west.body.item.name.length <= 64);
    assert.deepEqual([east.body.item.id, west.body.item.id].map(id => vault.resolve(id, { agentId: "agent-a", principalId: "u-alice" })), ["pw-east", "pw-west"]);
    // A value of only spaces is no value.
    const blank = await call("POST /api/secure-store/save", "driver", { kind: "website", domains: "blank.example.org", value: "   " }, alice);
    assert.deepEqual([blank.status, blank.body.code], [400, "value-required"]);
    // Somebody else's secret answers a save without a value exactly as one that does not exist: it cannot be probed (INV-2793).
    const bob = { principalId: "u-bob", personalBoxId: "box-bob" };
    const probe = async (id: string) => { const answer = await call("POST /api/secure-store/save", "driver", { kind: "website", id, domains: "github.com" }, bob); return [answer.status, answer.body.code]; };
    vault.setSecret({ id: "site_held_by_alice", value: "alice-old", domains: ["github.com"], grants: [{ holder: "principal:u-alice" }] });
    assert.deepEqual(await probe("site_held_by_alice"), await probe("site_nobody_github_com"));
    assert.deepEqual(await probe("site_held_by_alice"), [400, "value-required"]);
    // Alice's own login is edited where it is, by the id she was given.
    const again = await call("POST /api/secure-store/save", "driver", { kind: "website", id: aliceId, domains: "github.com", value: "alice-new" }, { principalId: "u-alice", personalBoxId: "box-alice" });
    assert.equal(again.body.item.id, aliceId);
    assert.equal(vault.resolve(aliceId, { agentId: "agent-a", principalId: "u-alice" }), "alice-new");
});

test("INV-3380: a member's save under any explicit id answers the same whether or not another member holds that id", async () => {
  const dir = tempDir("inv3380-");
  const vaultWith = (name: string, held: boolean) => {
    const vault = new Vault(join(dir, `${name}.json`), join(dir, `${name}.jsonl`));
    if (held) for (const [id, domains] of [["TEAM_KEY", undefined], ["shared_login", ["shop.example"]], [`l${"o".repeat(63)}`, ["shop.example"]]] as const) {
      vault.setSecret({ id, value: `ada-${id}`, username: "ada", grants: [{ holder: "principal:u-ada" }], ...(domains ? { domains: [...domains] } : {}) });
    }
    return vault;
  };
  const save = async (vault: Vault, body: Record<string, unknown>) => {
    let answer: { status: number; body: any } = { status: 0, body: null };
    const deps = { vault, neededBy: () => ({}) } as unknown as SecurityCenterDeps;
    await securityCenterRoute(deps, {
      route: "POST /api/secure-store/save", role: "driver", principalId: "u-bo", isOrganisation: true, personalBoxId: "box-bo", visibleBoxIds: ["box-bo"], ownAgentIds: ["agent-bo"], own: { boxIds: ["box-bo"], agentIds: ["agent-bo"] }, seesAgent: () => true,
      body: async () => body, send: (status, reply) => { answer = { status, body: reply }; }, refusedAdmin: () => false, adminActRefused: () => false, log: () => {},
    });
    return answer;
  };
  const free = vaultWith("free", false), taken = vaultWith("taken", true);
  const before = taken.list(), saved: [string, string][] = [];
  for (const scope of [undefined, "personal"]) {
    for (const [kind, id, name] of [["api", "TEAM_KEY", "TEAM_KEY"], ["website", "shared_login", "shared_login"], ["website", `l${"o".repeat(80)}`, undefined]] as const) {
      const body = { kind, id, value: "bo-value", ...(kind === "website" ? { domains: "shop.example", account: "bo@example.test" } : {}), ...(scope ? { scope } : {}) };
      const [a, b] = [await save(free, body), await save(taken, body)];
      assert.equal(a.status, 200, `${kind} ${id} ${scope}`);
      assert.deepEqual(b, a, `${kind} ${id} ${scope}`);
      if (name) saved.push([name, a.body.item.id]);
    }
  }
  const bo = { agentId: "agent-bo", principalId: "u-bo" }, ada = { agentId: "agent-ada", principalId: "u-ada" };
  for (const [name, id] of saved) {
    assert.equal(taken.resolve(taken.commandId(name, "u-bo"), bo), "bo-value");
    assert.equal(taken.resolve(taken.commandId(name, "u-ada"), ada), `ada-${name}`, "the earlier record stays its holder's");
    assert.equal(taken.resolve(id, ada), undefined);
  }
  assert.deepEqual(taken.list().filter(row => before.some(old => old.id === row.id)), before);
});

test("INV-2808: on an organisation the signed-out operator's page read and start leave box: grants alone, and its personal save is refused", async () => {
  const dir = tempDir("inv2808-");
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  vault.setSecret({ id: "TEAM_X_KEY", value: "team-x-value", grants: [{ holder: "box:team-x" }] });
  vault.setSecret({ id: "ALICE_KEY", value: "alice-value", grants: [{ holder: "box:box-alice" }] });
  const before = vault.list().map(s => ({ id: s.id, grants: s.grants }));
  const deps: SecurityCenterDeps = {
    vault, neededBy: () => ({}), askModes: new PolicyGate({ path: join(dir, "policy.jsonl") }), connectors: () => [], browserSites: () => [], browserSessions: () => [],
    revokeBrowserSession: async () => true, standingGrants: () => [], revokeStanding: () => false, routines: () => [],
  };
  let lastReply: any = null;
  const operator = async (route: string, body: Record<string, unknown> = {}) => {
    let status = 0, reply: any = null;
    await securityCenterRoute(deps, {
      route, role: "admin", isOrganisation: true, visibleBoxIds: ["team-x", "box-alice"], ownAgentIds: [], own: { boxIds: [], agentIds: [] }, seesAgent: () => true,
      body: async () => body, send: (s, b) => { status = s; reply = b; }, refusedAdmin: () => false, adminActRefused: () => false, log: () => {},
    });
    lastReply = reply; return status;
  };

  assert.equal(await operator("GET /api/secure-store"), 200);
  assert.equal(lastReply.personalScope, false, "the page defaults this caller to the organisation scope");
  // What start does on an organisation: nothing, and no record that it ran.
  const ledger = join(dir, "vault-migrations.jsonl");
  assert.deepEqual(migratePersonalBoxGrants(vault, { personal: false, installationBoxId: "box-main", connectorSecretIds: [], ledger }), { ran: false, moved: [] });
  assert.deepEqual(vault.list().map(s => ({ id: s.id, grants: s.grants })), before, "box: grants are unchanged");
  assert.equal(existsSync(ledger), false);
  for (const id of ["TEAM_X_KEY", "ALICE_KEY"]) {
    assert.equal(vault.covers(id, { agentId: "agent-unrelated" }), false, `${id} is not anybody's`);
    assert.equal(vault.covers(id, { agentId: "agent-bob", principalId: "u-bob" }), false, `${id} is not Bob's`);
  }

  // "Personal" for the signed-out operator of an organisation would be `*`: refused, nothing written.
  assert.equal(await operator("POST /api/secure-store/save", { kind: "api", label: "Ops", value: "v" }), 400);
  assert.equal(vault.list().length, 2);
  assert.equal(await operator("POST /api/secure-store/save", { kind: "api", label: "Ops", value: "v", scope: "organisation" }), 200);
});

test("INV-2793: offline clear returns 503 & keeps records, members cannot touch shared sandboxes/agents, ledger records each box and actor", async () => {
  const dir = tempDir("inv2793-");
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  const askModes = new PolicyGate({ path: join(dir, "policy.jsonl") });
  const sessions = new BrowserSessionStore(dir);
  sessions.upsert({ boxId: "box-alice", display: 1, domain: "mail.example.com", origin: "https://mail.example.com", cookieCount: 3, storageKeys: 0, source: "chrome", importedAt: "2026-12-06T00:00:00Z" });
  sessions.upsert({ boxId: "box-team", display: 1, domain: "admin.example.com", origin: "https://admin.example.com", cookieCount: 9, storageKeys: 0, source: "chrome", importedAt: "2026-12-06T00:00:00Z" });

  const standing = [
    { fingerprint: "fp-alice", agentId: "agent-alice", description: "ls" },
    { fingerprint: "fp-team", agentId: "agent-team", description: "deploy" },
  ];
  const revokedWithBy: { fp: string; by?: string }[] = [];
  const ledgerActs: { act: string; subject: string }[] = [];

  // 1. Offline sandbox dispatch returns undefined -> revokeStoredBrowserSession returns false and KEEPS record
  const offlineOk = await revokeStoredBrowserSession(
    sessions.list()[0]!,
    async boxId => ({ boxId: boxId ?? "", result: undefined }),
    (b, d, dom) => sessions.remove(b, d, dom),
  );
  assert.equal(offlineOk, false);
  assert.equal(sessions.list().length, 2, "offline sandbox must not delete stored session record");

  const runRoute = async (
    route: string,
    role: "admin" | "driver",
    opts: { personalBoxId?: string; ownBoxIds?: string[]; visibleBoxIds?: string[]; ownAgentIds?: string[]; offline?: boolean; isOrganisation?: boolean } = {},
  ) => {
    let status = 0;
    let payload: any = null;
    await securityCenterRoute(
      {
        vault,
        neededBy: () => ({}),
        askModes,
        connectors: () => [],
        browserSites: () => ["mail.example.com", "admin.example.com"],
        browserSessions: () => sessions.list(),
        revokeBrowserSession: r => revokeStoredBrowserSession(
          r,
          async boxId => ({ boxId: boxId ?? "", result: opts.offline ? undefined : { url: "", title: "", snapshot: "" } }),
          (b, d, dom) => sessions.remove(b, d, dom),
        ),
        standingGrants: () => [...standing],
        revokeStanding: (fp, by) => {
          revokedWithBy.push({ fp, by });
          const idx = standing.findIndex(s => s.fingerprint === fp);
          if (idx >= 0) { standing.splice(idx, 1); return true; }
          return false;
        },
        routines: () => [],
      },
      {
        route,
        role,
        principalId: role === "admin" ? "u-admin" : "u-alice",
        isOrganisation: opts.isOrganisation ?? true,
        personalBoxId: opts.personalBoxId,
        visibleBoxIds: opts.visibleBoxIds ?? ["box-alice", "box-team"],
        ownAgentIds: opts.ownAgentIds ?? ["agent-alice"],
        own: { boxIds: opts.ownBoxIds ?? (opts.personalBoxId ? [opts.personalBoxId] : []), agentIds: opts.ownAgentIds ?? ["agent-alice"] },
        seesAgent: () => true, // even if driver can see team agent, reset must only touch ownAgentIds
        body: async () => ({}),
        send: (s, b) => { status = s; payload = b; },
        refusedAdmin: () => false,
        adminActRefused: act => { ledgerActs.push({ act: act.act, subject: act.subject ?? "" }); return false; },
        log: () => {},
      },
    );
    return { status, body: payload };
  };

  // 2. Driver without personalBoxId cannot see or clear team sandbox sessions
  const permNoPersonal = await runRoute("GET /api/permissions", "driver", { personalBoxId: undefined });
  assert.equal(permNoPersonal.body.counts.websites, 0);
  const adminInventory = await runRoute("GET /api/permissions", "admin", { visibleBoxIds: ["box-team"] });
  assert.deepEqual(adminInventory.body.items.websites.map((row: { kind: string; domain: string }) => [row.kind, row.domain]), [
    ["session", ""], ["session", "admin.example.com"], ["allowlist", "mail.example.com"],
  ], "a private session does not change which allowlist entries the administrator receives");
  const clearNoPersonal = await runRoute("POST /api/permissions/clear-browser", "driver", { personalBoxId: undefined });
  assert.equal(clearNoPersonal.status, 200);
  assert.equal(clearNoPersonal.body.clearedCount, 0);
  assert.equal(sessions.list().length, 2, "shared team sandbox sessions must remain untouched");

  // 3. Offline clear returns 503 and preserves records
  const clearOffline = await runRoute("POST /api/permissions/clear-browser", "driver", { personalBoxId: "box-alice", offline: true });
  assert.equal(clearOffline.status, 503);
  assert.equal(clearOffline.body.code, "security-sandbox-offline");
  assert.equal(sessions.list().length, 2);

  // 4. Driver reset revokes ONLY ownAgentIds (never team agent), passes `by`, and writes ledger
  const resetDriver = await runRoute("POST /api/permissions/reset", "driver", { personalBoxId: "box-alice" });
  assert.equal(resetDriver.status, 200);
  assert.equal(resetDriver.body.revokedCount, 1);
  assert.deepEqual(revokedWithBy, [{ fp: "fp-alice", by: "u-alice" }]);
  assert.equal(standing.length, 1);
  assert.equal(standing[0]!.agentId, "agent-team");
  assert.ok(ledgerActs.some(a => a.act === "permissions.reset" && a.subject === "u-alice"));

  // 5. In an organisation an Admin's press reaches only the Admin's own sandboxes and agents, like anybody's: both of them, where there are two
  sessions.upsert({ boxId: "box-admin-2", display: 1, domain: "wiki.example.com", origin: "https://wiki.example.com", cookieCount: 1, storageKeys: 0, source: "chrome", importedAt: "2026-12-06T00:00:00Z" });
  sessions.upsert({ boxId: "box-admin", display: 1, domain: "docs.example.com", origin: "https://docs.example.com", cookieCount: 1, storageKeys: 0, source: "chrome", importedAt: "2026-12-06T00:00:00Z" });
  standing.push({ fingerprint: "fp-alice-2", agentId: "agent-alice", description: "ls" }, { fingerprint: "fp-admin", agentId: "agent-admin", description: "ls" }, { fingerprint: "fp-admin-2", agentId: "agent-admin-2", description: "ls" });
  const mine = { personalBoxId: "box-admin", ownBoxIds: ["box-admin", "box-admin-2"], visibleBoxIds: ["box-admin", "box-admin-2", "box-alice", "box-team"], ownAgentIds: ["agent-admin", "agent-admin-2"] };
  ledgerActs.length = 0;
  revokedWithBy.length = 0;
  const clearAdmin = await runRoute("POST /api/permissions/clear-browser", "admin", mine);
  assert.equal(clearAdmin.body.clearedCount, 2);
  assert.deepEqual(sessions.list().map(s => s.boxId).sort(), ["box-alice", "box-team"], "other people's and Team sandboxes keep their logins");
  const resetAdmin = await runRoute("POST /api/permissions/reset", "admin", mine);
  assert.equal(resetAdmin.body.revokedCount, 2);
  assert.deepEqual(revokedWithBy, [{ fp: "fp-admin", by: "u-admin" }, { fp: "fp-admin-2", by: "u-admin" }]);
  assert.deepEqual(standing.map(s => s.agentId), ["agent-team", "agent-alice"]);
  assert.deepEqual(ledgerActs, [{ act: "permissions.clear-browser", subject: "box-admin-2" }, { act: "permissions.clear-browser", subject: "box-admin" }, { act: "permissions.reset", subject: "u-admin" }]);
  assert.equal((await runRoute("GET /api/permissions", "admin", mine)).body.quickActions, "own");

  // An Admin without a sandbox has nothing of their own here: nothing is touched
  const none = { personalBoxId: undefined, ownAgentIds: [] };
  assert.equal((await runRoute("POST /api/permissions/clear-browser", "admin", none)).body.clearedCount, 0);
  assert.equal((await runRoute("POST /api/permissions/reset", "admin", none)).body.revokedCount, 0);
  assert.deepEqual([sessions.list().length, standing.length], [2, 2]);

  // 6. On a single-machine installation the Owner is everybody: both still act on everything
  const owner = { personalBoxId: "box-alice", isOrganisation: false };
  ledgerActs.length = 0;
  assert.equal((await runRoute("GET /api/permissions", "admin", owner)).body.quickActions, "installation");
  assert.equal((await runRoute("POST /api/permissions/clear-browser", "admin", owner)).body.clearedCount, 2);
  assert.equal((await runRoute("POST /api/permissions/reset", "admin", owner)).body.revokedCount, 2);
  assert.deepEqual(ledgerActs.map(a => a.subject), ["box-alice", "box-team", "all"]);
});

test("the Secure Store page sends a password as typed, spaces and all, as the server keeps it (INV-2792, INV-2822)", () => {
  type Node = { value: string; kids: Node[]; type?: string; press?: () => void; appendChild(kid: Node): void; addEventListener(name: string, run: () => void): void; setAttribute(): void };
  const inputs: Node[] = [];
  const node = (tag: string): Node => {
    const one: Node = { value: "", kids: [], appendChild(kid) { one.kids.push(kid); }, addEventListener(_name, run) { one.press = run; }, setAttribute() {} };
    if (tag === "input") inputs.push(one);
    return one;
  };
  const posted: Record<string, unknown>[] = [];
  const ctx = vm.createContext({
    el: (tag: string) => node(tag), t: (key: string) => key, labelled: (_text: string, control: Node) => control, render() {}, toast() {}, failed() {},
    postJson: (_url: string, body: Record<string, unknown>) => { posted.push(body); return new Promise(() => {}); },
  });
  vm.runInContext(NEXT_SET_VAULT_JS, ctx);
  const form = vm.runInContext("vaultAddForm(false)", ctx) as Node;
  const [site, , , , secret] = inputs;
  site!.value = "intranet.example.org";
  secret!.value = "  pass phrase  ";
  const save = form.kids.at(-1)!.kids[0]!;
  save.press!();
  assert.equal(posted[0]!.value, "  pass phrase  ");
});
