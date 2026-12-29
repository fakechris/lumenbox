/**
 * Who decides what.
 *
 * Three kinds of setting answer to different people: what the installation *is*
 * (provider, key, box, channels) and what the organisation *is* (roster, scopes,
 * budgets) are an admin's to decide, while a person's own access is their own. The
 * settings dialog hides what you may not decide — but hiding is the experience, and
 * this is the boundary. These assertions are what stop it drifting back into
 * decoration, which is exactly what had happened: a driver could rewrite the
 * provider and its key, and a viewer who signed in could drive an agent, because
 * identity arrived through the session while authority was still being read from a
 * gateway header that is not there.
 */

import { enableTestInvites } from "../testing/invite-fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startWebServer } from "./server.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { defaultLimits, PolicyGate } from "../host/policy.ts";
import { Principals } from "../host/principals.ts";
import { OutboxDrafts, OUTBOX_FILE } from "../host/outbox-drafts.ts";
import { PersonWaits } from "../host/person-waits.ts";
import type { Handover } from "./handover-requests.ts";
import type { SecretRequest } from "./secret-requests.ts";
import { heartbeatSlug, seedStanding, standingDir } from "../host/standing.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

// These requests carry identity the way the hosted gateway sends it, so this file runs as a box behind one (INV-1543).
process.env.AGENTBOX_TRUST_GATEWAY_IDENTITY = "1";

const PORT = 7922;
const BASE = `http://127.0.0.1:${PORT}`;

test("installation and organisation are an admin's; a person's own access is theirs", async () => {
  const home = tempDir("agentbox-roles-");
  enableTestInvites(home);
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined;
  try {
    new AgentRegistry(join(home, "agents")).create({ name: "Pause subject" });
    stop = await startWebServer({
      port: PORT,
      host: "127.0.0.1",
      token: "t0k",
      useBox: false,
      onLog: () => {},
    });
    const ui = { "content-type": "application/json", authorization: "Bearer t0k" };

    /** Signs somebody in the way a real person does: an invite code, then cookies. */
    const signIn = async (role: string, name: string): Promise<string> => {
      const invite = (await (
        await fetch(`${BASE}/api/channels/invite`, {
          method: "POST",
          headers: ui,
          body: JSON.stringify({ role }),
        })
      ).json()) as { code: string };
      const response = await fetch(`${BASE}/api/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: invite.code, name }),
      });
      return response.headers
        .getSetCookie()
        .map(cookie => cookie.split(";")[0])
        .join("; ");
    };
    const dana = await signIn("driver", "Dana");
    const vic = await signIn("viewer", "Vic");

    const status = async (path: string, jar: string, body?: unknown): Promise<number> =>
      (
        await fetch(`${BASE}${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: { "content-type": "application/json", cookie: jar },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        })
      ).status;

    // What the installation is, and what the organisation is: an admin's.
    assert.equal(await status("/api/channels", dana), 403, "channel roster and invitation secrets");
    assert.equal(await status("/api/channels", vic), 403, "viewers cannot read invitation secrets");
    assert.equal(await status("/api/config", dana, { provider: "anthropic" }), 403, "provider");
    for (const jar of [dana, vic]) {
      for (const route of ["/api/config/models/minimax", "/api/config/test", "/api/long-work", "/api/box/up", "/api/boxes/attach", "/api/boxes/update", "/api/boxes/detach"]) {
        assert.equal(await status(route, jar, {}), 403, route);
      }
    }
    const get = async (path: string, headers: HeadersInit) => (await fetch(BASE + path, { headers })).json();
    const first = (await get("/api/state", ui)).agents[0].id;
    const pause = (operation: string) => fetch(BASE + "/api/agents/" + operation, {
      method: "POST", headers: ui, body: JSON.stringify({ id: first, reason: "admin-only-pause" }),
    });
    assert.equal((await pause("pause")).status, 200);
    assert.equal((await get("/api/state", ui)).agents[0].pause.reason, "admin-only-pause");
    for (const jar of [dana, vic]) {
      assert.equal(await status("/api/agents/resume", jar, { id: first }), 403);
      assert.doesNotMatch(JSON.stringify(await get("/api/state", { cookie: jar })), /admin-only-pause/);
    }
    assert.equal((await pause("resume")).status, 200);
    assert.equal((await get("/api/state", ui)).agents[0].pause, undefined);
    const providerUrl = "http://127.0.0.1:1/installation-provider";
    writeFileSync(join(home, "config.json"), JSON.stringify({ provider: "custom", baseUrl: providerUrl }));
    assert.equal((await get("/api/config", ui)).config.baseUrl, providerUrl);
    for (const [jar, role] of [[dana, "driver"], [vic, "viewer"]] as const) {
      const headers = { cookie: jar };
      assert.equal((await get("/api/me", headers)).role, role);
      assert.equal((await get("/api/state", headers)).provider, undefined, "no provider URL in member state");
      const config = await get("/api/config", headers);
      assert.deepEqual(Object.keys(config), ["presets"], "the agent editor still gets a provider catalogue");
      assert.ok(config.presets.length > 0);
      const setup = await get("/api/setup", headers);
      // What getting started is computed from (INV-2311): a driver learns whether a model is set and how their own boxes stand, never the installation's controls.
      assert.deepEqual(Object.keys(setup), role === "driver" ? ["installationId", "edition", "byBox", "key", "hasPersonalBox"] : ["installationId", "edition"]);
      if (role === "driver") assert.equal(setup.hasPersonalBox, false);
    }
    assert.equal(await status("/api/scopes", dana, { scopes: [] }), 403, "scopes");
    assert.equal(await status("/api/principals", dana, { principals: [] }), 403, "roster");
    assert.equal(await status("/api/channels/approve", dana, { identity: "x" }), 403, "knocks");
    assert.equal(await status("/api/teaching-drafts", vic), 403, "private teaching drafts");
    for (const action of ["approve", "reject", "clarify"]) {
      assert.equal(await status(`/api/teaching-drafts/${action}`, dana, { id: "draft", digest: "hash" }), 403, "teaching publication needs admin");
    }

    // A person's own access is their own — and needs no principal named, because the
    // session already says who is asking.
    const minted = await fetch(`${BASE}/api/mcp/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: dana },
      body: JSON.stringify({ label: "my editor" }),
    });
    const token = (await minted.json()) as { token?: string };
    assert.equal(minted.status, 200);
    assert.ok(token.token?.startsWith("lmbx_"), "a driver may issue their own");

    // And the work it does carries their name, which is the point of issuing it to a
    // person rather than to the installation.
    await fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token.token}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "assign_task", arguments: { brief: "dana's work" } },
      }),
    });
    const board = (await (await fetch(`${BASE}/api/tasks`, { headers: ui })).json()) as {
      tasks: { title: string; requester: string }[];
    };
    const theirs = board.tasks.find(task => task.title === "dana's work");
    // To the person, by the id the roster keeps her under (INV-3418): one of its making, not the sign-in the token was made from.
    const requesterOnRoster = new Principals().list().find(person => person.id === theirs?.requester);
    assert.ok(requesterOnRoster !== undefined && requesterOnRoster.identities.some(identity => identity.startsWith("web:")) && !requesterOnRoster.identities.includes(requesterOnRoster.id), `attributed: ${theirs?.requester}`);

    // A viewer watches. Reading is the whole of it.
    assert.equal(await status("/api/prompt", vic, { agentId: "x", text: "go" }), 403, "driving");
    assert.equal(await status("/api/mcp/tokens", vic, { label: "nope" }), 403, "tokens");
    assert.equal(await status("/api/tasks", vic), 200, "but the board is readable");

    // The desktop with nobody signed in (INV-1681) is the installation's one admin: its Mine
    // lists that person's tokens — the supervision and watchdog ones are issued to them — and
    // Issue gives it one, instead of an empty list and a 400. With no single admin it is asked whom.
    const operator = async (path: string, body?: unknown) => {
      const response = await fetch(`${BASE}${path}`, { method: body === undefined ? "GET" : "POST", headers: ui, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const nobody = await operator("/api/mcp/tokens", { label: "my editor" });
    assert.equal(nobody.status, 400);
    assert.deepEqual((await operator("/api/mcp")).body.setup, { admins: 0, bootstrap: false }, "a nonempty driver/viewer roster cannot bootstrap");
    const before = (await operator("/api/mcp")).body.tokens;
    const nonexistent = await operator("/api/mcp/tokens", { label: "no owner", principalId: "missing-person" });
    assert.equal(nonexistent.status, 400);
    assert.equal(nonexistent.body.code, "token-needs-person");
    assert.deepEqual((await operator("/api/mcp")).body.tokens, before, "refusals mint nothing");
    // A program reads the code; a person reads the words in their language, the count in both (INV-1686).
    assert.equal(nobody.body.code, "token-needs-person");
    assert.match(String(nobody.body.error), /有 0 位管理员/, "no admin to issue it to is said, with the count, in the default language");
    const asked = await fetch(`${BASE}/api/mcp/tokens`, { method: "POST", headers: { ...ui, "accept-language": "en-US,en;q=0.9" }, body: JSON.stringify({ label: "my editor" }) });
    assert.match(String(((await asked.json()) as { error: string }).error), /has 0 admins/, "and in English to a browser that asks for it");
    const people = (await operator("/api/channels")).body.principals as unknown[];
    assert.equal((await operator("/api/principals", { principals: [...people, { id: "chris", name: "Chris", role: "admin" }] })).status, 200);
    const issued = await operator("/api/mcp/tokens", { label: "watchdog" });
    assert.equal(issued.status, 200);
    const listed = () => operator("/api/mcp").then(answer => answer.body.tokens as { principalId: string; label: string; createdAt: string; mine: boolean }[]);
    const shown = (await listed()).filter(token => token.mine);
    assert.deepEqual(shown.map(token => [token.principalId, token.label]), [["chris", "watchdog"]], "the admin's, not Dana's");
    assert.equal((await operator("/api/mcp/tokens/revoke", { createdAt: shown[0]!.createdAt })).status, 200);
    assert.equal((await listed()).some(token => token.mine), false, "and revoked from there");
  } finally {
    // Released, or the port and its timers outlive the test and the runner hangs.
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

// ── behind a gateway, the gateway's word is the roster (2026-09-08, k8s) ──────────────────
//
// On the multi-tenant control plane every request arrives with x-agentbox-user and
// x-agentbox-role, and the tenant's roster lives in the control plane. This pod's own roster is
// empty, so consulting it turned a tenant's owner into a viewer on their first click ("This
// account can watch but not drive").

test("a role asserted by the gateway is honoured over the pod's empty roster", async () => {
  const home = tempDir("agentbox-roles-gw-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined;
  try {
    stop = await startWebServer({ port: PORT + 1, host: "127.0.0.1", token: "t0k", useBox: false, onLog: () => {} });
    const base = `http://127.0.0.1:${PORT + 1}`;
    const as = (role: string) => ({
      "content-type": "application/json",
      authorization: "Bearer t0k",
      "x-agentbox-user": "u-chris",
      "x-agentbox-role": role,
    });
    const status = async (path: string, role: string, body: unknown): Promise<number> =>
      (await fetch(`${base}${path}`, { method: "POST", headers: as(role), body: JSON.stringify(body) })).status;

    // An owner drives and administers; a member drives; a viewer watches.
    assert.notEqual(await status("/api/templates/stamp", "owner", {}), 403, "owner stamps");
    assert.notEqual(await status("/api/scopes", "owner", { scopes: [] }), 403, "owner administers");
    assert.notEqual(await status("/api/templates/stamp", "member", {}), 403, "member stamps");
    assert.equal(await status("/api/scopes", "member", { scopes: [] }), 403, "member does not administer");
    assert.equal(await status("/api/templates/stamp", "viewer", {}), 403, "viewer watches");
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

// The approval gate, the MCP page and the restart were the routes #794's role scoping did not reach
// (INV-2083): a driver or viewer read every box's approvals and grants, a driver revoked any agent's
// grant and restarted the installation, and a viewer read everyone's token metadata.
test("approvals, grants, tokens and the restart answer to the boxes a person may enter", async () => {
  const home = tempDir("agentbox-roles-boxes-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined;
  try {
    new Principals().save([
      { id: "ada", name: "Ada", role: "driver", identities: ["web:ada"] },
      { id: "vic", name: "Vic", role: "viewer", identities: ["web:vic"] },
      { id: "bob", name: "Bob", role: "driver", identities: ["web:bob"] },
      { id: "olga", name: "Olga", role: "admin", identities: ["web:olga"] },
    ]);
    const registry = new AgentRegistry(join(home, "agents"));
    const [one, two] = (["one", "two"] as const).map(id => {
      registry.attachBox({ id, name: id, kind: "attached", endpoint: { baseUrl: "http://127.0.0.1:1", tokenFile: join(home, `${id}.token`) },
        members: id === "one" ? ["ada", "vic"] : ["bob"], displayFloor: 1, workDir: "/home/box/work", createdAt: new Date().toISOString() });
      return registry.create({ name: `Agent ${id}`, boxId: id }).id;
    }) as [string, string];
    // One question waiting and one standing grant per box, on the gate the server replays at start.
    const gate = new PolicyGate({ path: join(home, "policy.jsonl"), boxOf: id => registry.boxOf(id).id, limits: { ...defaultLimits(), approvalRequiredTools: ["bash"] } });
    const ask = (agentId: string, command: string, principalId?: string) => {
      const decision = gate.check({ kind: "tool", agentId, agentName: agentId, tool: "bash", input: { command }, ...(principalId ? { principalId, personId: principalId } : {}) }); // as a turn records who asked: the name and the roster person (askedBy)
      assert.ok(!decision.allow && decision.approval);
      return decision.approval;
    };
    const shared = registry.create({ name: "Shared agent" }).id;
    const adas = ask(one, "deploy waiting Ada", "ada"), bobs = ask(two, "deploy waiting Bob", "bob"), unclaimed = ask(shared, "deploy waiting unclaimed");
    const sharedAda = ask(shared, "deploy confidential Ada", "ada");
    const draftConsent = gate.requestConfirmation({ principalId: "ada", personId: "ada", agentId: shared, agentName: "Shared agent", description: "private draft request" });
    new OutboxDrafts(join(home, OUTBOX_FILE)).record({ ...{ principalId: "ada", personId: "ada" }, id: "draft", approvalId: draftConsent.id,
      agentId: shared, agentName: "Shared agent", conversation: "main", kind: "message",
      target: "here", body: "private draft body", why: "share an update" });
    const wait = { agentId: shared, agentName: "Shared agent", principalId: "ada", personId: "ada", at: new Date().toISOString() };
    new PersonWaits<SecretRequest>(join(home, "secret-requests.jsonl")).ask({ ...wait, id: "TEST_TOKEN", waitId: "secret", group: "card", kind: "secret", description: "private credential instructions" });
    new PersonWaits<Handover>(join(home, "handovers.jsonl")).ask({ ...wait, id: "desktop", waitId: "desktop", instruction: "private desktop instructions", reason: "auth" });
    for (const [agentId, who] of [[one, "ada"], [two, "bob"]] as const) {
      assert.ok(gate.grant(ask(agentId, `deploy granted ${who}`, who).id, "user", "always"));
    }
    // A routine per box: each agent's heartbeat, which needs no box to be listed (INV-2094).
    for (const agentId of [one, two]) { seedStanding(registry.dirFor(agentId), agentId); writeFileSync(join(standingDir(registry.dirFor(agentId)), "HEARTBEAT.md"), "- [ ] check in\n"); }
    let base = "";
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "t0k", useBox: false, onLog: () => {}, onReady: url => { base = url; } });
    const gateway = { ada: "member", vic: "viewer", bob: "member", olga: "owner" } as const;
    const call = async (who: keyof typeof gateway, path: string, body?: unknown) => {
      const response = await fetch(base + path, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
        headers: { "content-type": "application/json", authorization: "Bearer t0k", "x-agentbox-user": `web:${who}`, "x-agentbox-role": gateway[who] } });
      return { status: response.status, data: (await response.json()) as Record<string, unknown> };
    };
    type Item = { agentId: string; fingerprint: string; id: string };
    const policy = async (who: keyof typeof gateway) => {
      const got = await call(who, "/api/policy");
      assert.equal(got.status, 200, JSON.stringify(got.data));
      return { pending: (got.data.pending as Item[]).map(item => item.agentId), standing: got.data.standing as Item[] };
    };

    for (const who of ["ada", "vic"] as const) {
      const seen = await policy(who);
      assert.deepEqual(seen.pending, who === "ada" ? [one, shared, shared] : [], `${who} sees only their waiting approvals`);
      assert.deepEqual(seen.standing.map(grant => grant.agentId), [one], `${who} sees only box one's grants`);
    }
    const all = await policy("olga");
    assert.deepEqual(all.pending, [shared], "an admin can read the unclaimed approval only");
    const facts = (await call("olga", "/api/policy")).data;
    assert.deepEqual((facts.operationalWaits as { kind: string }[]).map(item => item.kind).sort(), ["approval", "approval", "approval", "approval", "draft", "handover", "secret"]);
    assert.doesNotMatch(JSON.stringify(facts), /deploy confidential Ada|deploy granted bob|deploy waiting Bob|private /);
    for (const [path, key, words, answer, body] of [
      ["/api/outbox", "drafts", "private draft body", "/api/outbox/decide", { id: "draft", decision: "reject", reason: "not this" }],
      ["/api/secrets/requests", "requests", "private credential instructions", "/api/secrets/requests/answer", { id: "TEST_TOKEN", group: "card", value: "synthetic-test-value" }],
      ["/api/handover", "pending", "private desktop instructions", "/api/handover/back", { agent: shared, id: "desktop" }],
    ] as const) {
      assert.match(JSON.stringify((await call("ada", path)).data[key]), new RegExp(words));
      for (const who of ["bob", "olga", "vic"] as const) {
        assert.deepEqual((await call(who, path)).data[key], []);
        assert.notEqual((await call(who, answer, body)).status, 200, answer);
      }
      assert.equal((await call("ada", answer, body)).status, 200, answer);
    }
    const vault = await call("olga", "/api/vault");
    assert.match(JSON.stringify(vault.data), /TEST_TOKEN/);
    assert.doesNotMatch(JSON.stringify(vault.data), /private credential instructions|synthetic-test-value/);
    assert.equal((await call("olga", "/api/vault", { id: "TEST_TOKEN", value: "not-mine" })).status, 403);
    const entry = (vault.data.secrets as { id: string; name: string }[]).find(row => row.name === "TEST_TOKEN")!;
    assert.equal((await call("olga", "/api/vault", { id: entry.id, value: "not-mine" })).status, 403);
    assert.equal((await call("olga", "/api/vault/remove", { id: "TEST_TOKEN" })).status, 404);
    assert.equal((await call("olga", "/api/vault/remove", { id: entry.id })).status, 200, "security revocation remains global");
    assert.doesNotMatch(JSON.stringify((await call("olga", "/api/vault")).data), /TEST_TOKEN/);
    const made = await call("ada", "/api/tasks", { title: "Ada's private task", assigneeId: one });
    assert.equal(made.status, 200);
    const task = made.data.task as { id: string };
    for (const who of ["olga", "bob"] as const) {
      assert.doesNotMatch(JSON.stringify((await call(who, "/api/tasks")).data), /Ada's private task/);
      assert.equal((await call(who, "/api/tasks/update", { id: task.id, title: "rewritten" })).status, 404);
      assert.equal((await call(who, "/api/tasks/commit", { id: task.id })).status, 404);
    }
    assert.equal((await call("ada", "/api/tasks/update", { id: task.id, title: "Ada's updated task" })).status, 200);
    // Signed in as web:ada, she is the roster's "ada": her request is recorded so, and she may drop it (INV-2819, INV-2971).
    assert.equal((made.data.task as { requester?: string }).requester, "ada", "the requester is the roster id, not the sign-in");
    const own = (await call("ada", "/api/tasks", { title: "Ada's errand", assigneeId: one })).data.task as { id: string };
    const dropped = await call("ada", "/api/tasks/update", { id: own.id, status: "dropped" });
    assert.equal(dropped.status, 200, JSON.stringify(dropped.data));
    assert.equal((dropped.data.task as { status: string }).status, "dropped");
    const theirs = all.standing.find(grant => grant.agentId === two)!, ours = all.standing.find(grant => grant.agentId === one)!;

    assert.equal((await call("ada", "/api/policy/revoke", { fingerprint: theirs.fingerprint })).status, 403, "a driver does not revoke another box's grant");
    assert.equal((await call("vic", "/api/policy/revoke", { fingerprint: ours.fingerprint })).status, 403, "a viewer revokes nothing");
    assert.equal((await call("ada", "/api/approve", { id: bobs.id })).status, 404, "nor answers its approvals");
    for (const who of ["bob", "olga", "vic"] as const) {
      assert.notEqual((await call(who, "/api/approve", { id: sharedAda.id })).status, 200, "membership in the same box is not ownership");
    }
    assert.equal((await call("ada", "/api/deny", { id: sharedAda.id })).status, 200);
    assert.equal((await call("ada", "/api/deny", { id: adas.id })).status, 200);
    assert.equal((await call("olga", "/api/deny", { id: unclaimed.id })).status, 200);
    // An approval answered through the API names who answered it (R8, INV-2204), not only that a person did.
    assert.equal((await call("bob", "/api/deny", { id: bobs.id, reason: "not today" })).status, 200);
    assert.ok(readFileSync(join(home, "policy.jsonl"), "utf8").split("\n").some(line => line.includes(`"id":"${bobs.id}"`) && line.includes('"by":"user:bob"') && line.includes("approval-denied")));
    assert.equal((await call("ada", "/api/policy/revoke", { fingerprint: ours.fingerprint })).status, 200, "her own box's grant is hers to end");
    assert.equal((await call("olga", "/api/policy/revoke", { fingerprint: theirs.fingerprint })).status, 200, "an admin's reach is the installation");
    assert.deepEqual((await policy("olga")).standing, [], "both ended, and only those two");

    // Tokens: everybody their own, nobody else's; the installation's servers are an admin's.
    for (const who of ["ada", "bob"] as const) assert.equal((await call(who, "/api/mcp/tokens", { label: who })).status, 200);
    const tokens = async (who: keyof typeof gateway) => (await call(who, "/api/mcp")).data;
    assert.deepEqual(((await tokens("ada")).tokens as { label: string }[]).map(token => token.label), ["ada"]);
    const viewer = await tokens("vic");
    assert.deepEqual(viewer.tokens, [], "a viewer reads no one else's tokens");
    assert.deepEqual(viewer.servers, [], "nor the installation's servers");
    assert.ok(viewer.setup, "the setup notice the Mine page reads is still there");
    assert.deepEqual(((await tokens("olga")).tokens as { label: string }[]).map(token => token.label).sort(), ["ada", "bob"]);

    // Running a routine by hand is for the people of the box whose agent runs it (INV-2094).
    assert.equal((await call("ada", "/api/schedules/run", { slug: heartbeatSlug(two) })).status, 403, "a driver does not fire another box's routine");
    assert.equal((await call("bob", "/api/schedules/run", { slug: heartbeatSlug(two) })).status, 200, "its own box's driver does");
    assert.equal((await call("olga", "/api/schedules/run", { slug: heartbeatSlug(one) })).status, 403, "installation administration alone cannot run another box’s work");

    // Restarting the installation is an admin's. Only the refusals are exercised: an admin's would exit the process.
    for (const who of ["ada", "vic"] as const) assert.equal((await call(who, "/api/restart", {})).status, 403, `${who} may not restart`);
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test("a wait nobody is recorded as asking for is the Admin's as the operator, whoever is in its box now (INV-2976)", async () => {
  const home = tempDir("agentbox-roles-unowned-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined;
  try {
    new Principals().save([
      { id: "bob", name: "Bob", role: "driver", identities: ["web:bob"] },
      { id: "olga", name: "Olga", role: "admin", identities: ["web:olga"] },
    ]);
    const registry = new AgentRegistry(join(home, "agents"));
    // Bob is the box's only member today. The approval was raised by a routine (no caller), possibly under whoever was its member then.
    registry.attachBox({ id: "solo", name: "solo", kind: "attached", endpoint: { baseUrl: "http://127.0.0.1:1", tokenFile: join(home, "solo.token") },
      members: ["bob"], displayFloor: 1, workDir: "/home/box/work", createdAt: new Date().toISOString() });
    const agentId = registry.create({ name: "Solo agent", boxId: "solo" }).id;
    const gate = new PolicyGate({ path: join(home, "policy.jsonl"), boxOf: id => registry.boxOf(id).id, limits: { ...defaultLimits(), approvalRequiredTools: ["bash"] } });
    const routine = gate.check({ kind: "tool", agentId, agentName: "Solo agent", tool: "bash", input: { command: "nightly cleanup" } });
    const bobs = gate.check({ kind: "tool", agentId, agentName: "Solo agent", tool: "bash", input: { command: "bob's deploy" }, principalId: "bob", personId: "bob" });
    assert.ok(!routine.allow && routine.approval && !bobs.allow && bobs.approval);
    let base = "";
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "t0k", useBox: false, onLog: () => {}, onReady: url => { base = url; } });
    const gateway = { bob: "member", olga: "owner" } as const;
    const call = async (who: keyof typeof gateway, path: string, body?: unknown) => {
      const response = await fetch(base + path, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
        headers: { "content-type": "application/json", authorization: "Bearer t0k", "x-agentbox-user": `web:${who}`, "x-agentbox-role": gateway[who] } });
      return { status: response.status, data: (await response.json()) as Record<string, unknown> };
    };
    const pending = async (who: keyof typeof gateway) => ((await call(who, "/api/policy")).data.pending as { id: string }[]).map(item => item.id);
    assert.deepEqual(await pending("bob"), [bobs.approval.id], "being the box's only member today does not make a routine's approval Bob's");
    assert.equal((await call("bob", "/api/approve", { id: routine.approval.id })).status, 404);
    assert.deepEqual(await pending("olga"), [routine.approval.id], "the Admin reads the one nobody asked for, and not Bob's");
    const needs = (await call("olga", "/api/attention")).data as { mine: { ref: string; unowned?: true }[] };
    assert.deepEqual(needs.mine.filter(item => item.ref === routine.approval!.id).map(item => item.unowned), [true], "its row says it fell to the Admin as the operator");
    assert.equal((await call("olga", "/api/deny", { id: routine.approval.id })).status, 200);
    assert.equal((await call("olga", "/api/deny", { id: bobs.approval.id })).status, 404, "an Admin does not answer a member's own");
    assert.equal((await call("bob", "/api/deny", { id: bobs.approval.id })).status, 200);
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
