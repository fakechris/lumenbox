/**
 * One card answered from the page (INV-2496): the old one-item body still works, a card is answered whole with a scope per
 * secret, "not now" is said to the agent, each saved secret is an administration act naming where it may be used and
 * never its value, and a withdrawn ask is gone. Fake values only.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { PersonWaits } from "../host/person-waits.ts";
import { Vault } from "../host/vault.ts";
import type { SecretAsk } from "../host/ask-secret-tool.ts";
import { answerSecret, type SecretRequest } from "./secret-requests.ts";
import { secretAsker, secretRequestRoute } from "./secret-routes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const FAKE = "FAKE-KEY-0123456789abcdef";

test("a saved sandbox credential wakes the requesting principal without opening the grant to another member", () => {
  const w = world();
  try {
    w.ask({ agentId: "ada", agentName: "Ada", group: "ask-1", principalId: "dee", items: [{ id: "SERVICE_KEY", kind: "secret", description: "key" }] });
    let resumed: string | undefined;
    const result = answerSecret({ pending: w.pending, vault: w.vault, scoped: () => true,
      ownerOf: request => request.principalId,
      grantFor: request => ({ holder: `principal:${request.principalId}`, sandbox: true }),
      deliverSystem: (_id, _text, _room, _work, person) => { resumed = person; }, log() {},
    }, "SERVICE_KEY", FAKE, "dee", "ada", "sandbox", "ask-1");
    assert.equal(result, "saved");
    assert.equal(resumed, "dee");
    assert.equal(w.vault.resolve(w.vault.commandId("SERVICE_KEY", resumed), { agentId: "ada", principalId: resumed, where: "sandbox" }), FAKE);
    assert.equal(w.vault.resolve(w.vault.commandId("SERVICE_KEY", resumed), { agentId: "ada", principalId: "another", where: "sandbox" }), undefined);
  } finally { w.cleanup(); }
});

function world(scoped = false) {
  const dir = tempDir("agentbox-secret-routes-");
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  const pending = new PersonWaits<SecretRequest>(null);
  const told: string[] = [], logs: string[] = [], acts: { act: string; subject: string; after?: string }[] = [], events: { id: string; group: string; kind?: string }[] = [];
  const deps = { pending, vault, scoped: () => scoped,
    grantFor: (_row: SecretRequest, scope: string) => ({ holder: "agent:ada", ...(scope === "sandbox" ? { sandbox: true as const } : {}) }),
    deliverSystem: (_agent: string, text: string) => { told.push(text); }, log: (line: string) => { logs.push(line); } };
  const ask = secretAsker({ pending, broadcast: event => events.push(event), publicUrl: () => "https://box.example.test", log: line => logs.push(line) });
  const post = async (route: string, body: Record<string, unknown>) => {
    let reply: { status: number; body: unknown } | undefined;
    await secretRequestRoute(deps, {
      route, body: async () => body, send: (status, sent) => { reply = { status, body: sent }; }, refusedAdmin: () => false, mayReadAgent: () => true,
      actRefused: (...recorded) => { acts.push(...recorded); return false; }, by: "chris", notPending: id => ({ code: "request-not-pending", id }), valueRequired: () => ({ code: "value-required" }),
    });
    return reply!;
  };
  const card = (items: SecretAsk[], group = "ask-1") => ask({ agentId: "ada", agentName: "Ada", group, items });
  return { dir, vault, pending, told, logs, acts, events, ask, post, card, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a card of a setting and two secrets is answered whole: the setting said, one secret for the sandbox, one put off, each act named without its value", async () => {
  const w = world();
  try {
    w.card([
      { id: "ACME_BASE_URL", kind: "value", description: "address" },
      { id: "ACME_COPILOT_API_KEY", kind: "secret", description: "key", use: "host", usable: { host: true, sandbox: true } },
      { id: "LATER_KEY", kind: "secret", description: "later", use: "sandbox", usable: { host: false, sandbox: true } },
    ]);
    assert.deepEqual(w.events.map(event => [event.id, event.kind]), [["ACME_BASE_URL", "value"], ["ACME_COPILOT_API_KEY", "secret"], ["LATER_KEY", "secret"]],
      "one event per item, with the kind asked: the classic page draws each, a setting as a setting (INV-2601)");
    const done = await w.post("POST /api/secrets/requests/answer", {
      answers: [{ id: "ACME_BASE_URL", value: "https://acme.example.test/api", group: "ask-1" }, { id: "ACME_COPILOT_API_KEY", value: FAKE, scope: "sandbox", group: "ask-1" }],
      skip: [{ id: "LATER_KEY", group: "ask-1" }], note: "下周再给",
    });
    assert.equal(done.status, 200);
    assert.deepEqual(w.vault.list().map(secret => [secret.id, secret.grants]), [["ACME_COPILOT_API_KEY", [{ holder: "agent:ada", sandbox: true }]]], "the person's scope, not the agent's preselection; the setting is not stored");
    assert.deepEqual(w.acts, [{ act: "vault.answer", subject: "ACME_COPILOT_API_KEY", after: "agent:ada · this computer and its sandbox" }]);
    assert.equal(w.told.length, 1, "one message for one card");
    assert.match(w.told[0]!, /ACME_BASE_URL = https:\/\/acme\.example\.test\/api/);
    assert.match(w.told[0]!, /ACME_COPILOT_API_KEY: saved for your sandbox commands too/);
    assert.match(w.told[0]!, /Not now: LATER_KEY/);
    assert.match(w.told[0]!, /They said: 下周再给/);
    assert.equal(w.pending.list().length, 0);
    for (const text of [JSON.stringify(done), ...w.told, ...w.logs, JSON.stringify(w.acts)]) assert.ok(!text.includes(FAKE), "never the value");
  } finally {
    w.cleanup();
  }
});

test("the old one-item body still saves, for commands on this computer when that was asked; a secret saved again keeps another holder's grant; unknown, empty and a withdrawn ask are refused", async () => {
  const w = world();
  try {
    w.vault.setSecret({ id: "GITHUB_TOKEN", value: "FAKE-OLD-0123456789", grants: [{ holder: "principal:chris" }] });
    w.card([{ id: "GITHUB_TOKEN", kind: "secret", description: "push", use: "host", usable: { host: true, sandbox: true } }]);
    // A request from before cards carried a group: asked again here without one.
    const { group: _group, ...legacy } = w.pending.list().find(row => row.id === "GITHUB_TOKEN")!;
    w.pending.end(legacy.waitId, { how: "withdrawn", why: "asker-withdrew", by: "test" });
    w.pending.ask(legacy);
    assert.equal((await w.post("POST /api/secrets/requests/answer", { id: "GITHUB_TOKEN", value: "" })).status, 400);
    assert.equal((await w.post("POST /api/secrets/requests/answer", { id: "NOT_ASKED", value: FAKE })).status, 404);
    assert.deepEqual(w.acts, [], "a missing request is refused before an administration act");
    assert.equal((await w.post("POST /api/secrets/requests/answer", { id: "GITHUB_TOKEN", value: FAKE })).status, 200);
    assert.deepEqual(w.vault.list()[0]!.grants, [{ holder: "principal:chris" }, { holder: "agent:ada" }]);
    assert.match(w.told.at(-1)!, /GITHUB_TOKEN: saved for commands on this computer — name it in `secrets` of RunOnHost or local_run/);
    // A key the person keeps to this computer, for an agent with nothing there: it is told so, plainly.
    w.card([{ id: "ONLY_HERE", kind: "secret", description: "x", use: "sandbox", usable: { host: false, sandbox: true } }]);
    await w.post("POST /api/secrets/requests/answer", { answers: [{ id: "ONLY_HERE", value: FAKE, scope: "host", group: "ask-1" }] });
    assert.match(w.told.at(-1)!, /you have no such command, so you cannot use it\. Do not ask for it in the chat or a terminal/);
    // Withdrawn by the agent: gone from the page, and an answer to it is refused.
    w.card([{ id: "CHANGED_PLAN", kind: "secret", description: "x", use: "sandbox", usable: { host: false, sandbox: true } }]);
    const events = w.events.length;
    assert.equal(w.ask({ agentId: "ada", withdraw: "all" }), "CHANGED_PLAN");
    assert.equal(w.pending.list().length, 0);
    assert.equal(w.events.length, events, "no event: on the classic page that event draws a card");
    assert.equal((await w.post("POST /api/secrets/requests/answer", { id: "CHANGED_PLAN", value: FAKE })).status, 404);
    assert.deepEqual((await w.post("POST /api/secrets/requests/dismiss", { id: "CHANGED_PLAN" })).body, { dismissed: false });
  } finally {
    w.cleanup();
  }
});

test("INV-2591: a delayed non-secret Save cannot answer a newer AskSecret generation for the same setting", async () => {
  const w = world();
  try {
    w.card([{ id: "ACME_BASE_URL", kind: "value", description: "address" }], "ask-old");
    w.card([{ id: "ACME_BASE_URL", kind: "value", description: "address" }], "ask-new");
    const stale = await w.post("POST /api/secrets/requests/answer", { id: "ACME_BASE_URL", value: "https://old.example.test/api", group: "ask-old" });
    assert.equal(stale.status, 409);
    assert.equal(w.pending.list().find(row => row.id === "ACME_BASE_URL")?.group, "ask-new");
    assert.equal((await w.post("POST /api/secrets/requests/answer", { id: "ACME_BASE_URL", value: "https://unversioned.example.test/api" })).status, 409,
      "a group-less old client cannot answer a grouped current request");
    assert.deepEqual(w.told, [], "the stale setting is not delivered to the agent");

    const current = await w.post("POST /api/secrets/requests/answer", { id: "ACME_BASE_URL", value: "https://new.example.test/api", group: "ask-new" });
    assert.equal(current.status, 200);
    assert.match(w.told[0]!, /https:\/\/new\.example\.test\/api/);
    assert.doesNotMatch(w.told[0]!, /old\.example\.test/);
  } finally {
    w.cleanup();
  }
});

test("INV-2591: a delayed dummy-secret Save cannot answer a newer same-key AskSecret generation", async () => {
  const w = world();
  try {
    w.card([{ id: "SYNTHETIC_API_KEY", kind: "secret", description: "synthetic key" }], "ask-old");
    w.card([{ id: "SYNTHETIC_API_KEY", kind: "secret", description: "synthetic key" }], "ask-new");
    const stale = await w.post("POST /api/secrets/requests/answer", { id: "SYNTHETIC_API_KEY", value: FAKE, group: "ask-old" });
    assert.equal(stale.status, 409);
    assert.equal(w.pending.list().find(row => row.id === "SYNTHETIC_API_KEY")?.group, "ask-new");
    assert.deepEqual(w.vault.list(), [], "the stale value never reaches the vault");
    assert.deepEqual(w.told, [], "the stale save is not delivered to the agent");
    assert.deepEqual(w.acts, [], "a rejected generation does not create a vault administration act");

    assert.equal((await w.post("POST /api/secrets/requests/answer", { id: "SYNTHETIC_API_KEY", value: FAKE, group: "ask-new" })).status, 200);
    assert.deepEqual(w.vault.list().map(secret => secret.id), ["SYNTHETIC_API_KEY"]);
  } finally {
    w.cleanup();
  }
});

test("INV-2591: a stale or group-less skip/dismiss cannot partially complete the current batch", async () => {
  const w = world();
  try {
    w.card([
      { id: "SYNTHETIC_API_KEY", kind: "secret", description: "current", use: "host", usable: { host: true, sandbox: true } },
      { id: "LATER_KEY", kind: "secret", description: "later", use: "host", usable: { host: true, sandbox: true } },
    ], "ask-current");
    const answer = { id: "SYNTHETIC_API_KEY", value: FAKE, group: "ask-current" };
    const unchanged = () => {
      assert.equal(w.pending.list().length, 2);
      assert.equal(w.pending.list().find(row => row.id === "SYNTHETIC_API_KEY")?.group, "ask-current");
      assert.equal(w.pending.list().find(row => row.id === "LATER_KEY")?.group, "ask-current");
      assert.deepEqual(w.vault.list(), [], "the valid answer in a refused batch never reaches the vault");
      assert.deepEqual(w.acts, [], "a refused batch creates no vault act");
      assert.deepEqual(w.told, [], "a refused batch is not delivered");
    };

    assert.equal((await w.post("POST /api/secrets/requests/answer", { answers: [answer], skip: [{ id: "LATER_KEY", group: "ask-old" }] })).status, 409);
    unchanged();
    assert.equal((await w.post("POST /api/secrets/requests/answer", { answers: [answer], skip: [{ id: "LATER_KEY" }] })).status, 409);
    unchanged();
    assert.equal((await w.post("POST /api/secrets/requests/dismiss", { id: "LATER_KEY", group: "ask-old" })).status, 409);
    unchanged();
    assert.equal((await w.post("POST /api/secrets/requests/dismiss", { id: "LATER_KEY" })).status, 409);
    unchanged();

    assert.equal((await w.post("POST /api/secrets/requests/answer", { answers: [answer], skip: [{ id: "LATER_KEY", group: "ask-current" }] })).status, 200);
    assert.deepEqual(w.vault.list().map(secret => secret.id), ["SYNTHETIC_API_KEY"]);
    assert.equal(w.acts.length, 1);
    assert.equal(w.told.length, 1);
    assert.equal(w.pending.list().length, 0);
  } finally {
    w.cleanup();
  }
});

test("INV-2591: duplicate current saves have one vault write and one delivery", async () => {
  const w = world();
  try {
    w.card([{ id: "SYNTHETIC_API_KEY", kind: "secret", description: "synthetic" }], "ask-current");
    const body = { id: "SYNTHETIC_API_KEY", value: FAKE, group: "ask-current" };
    const replies = await Promise.all([
      w.post("POST /api/secrets/requests/answer", body),
      w.post("POST /api/secrets/requests/answer", body),
    ]);
    assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 404]);
    assert.equal(w.pending.list().length, 0);
    assert.deepEqual(w.vault.list().map(secret => secret.id), ["SYNTHETIC_API_KEY"]);
    assert.equal(w.acts.length, 1);
    assert.equal(w.told.length, 1);
  } finally {
    w.cleanup();
  }
});

test("an occupied name requires a fresh confirmation, preserving the old grant and the whole card", async () => {
  const w = world(true);
  try {
    const id = "SERVICE_KEY", group = "ask-1";
    w.vault.setSecret({ id, description: "other", value: "original", grants: [{ holder: "agent:other" }] });
    w.card([{ id, kind: "secret", description: "key" }, { id: "ENDPOINT", kind: "value", description: "address" }]);
    const send = (saveAs?: string) => w.post("POST /api/secrets/requests/answer", { answers: [
      { id, group, value: FAKE, scope: "sandbox", saveAs }, { id: "ENDPOINT", group, value: "example.test" },
    ] });
    const first = await send();
    assert.equal(first.status, 409);
    assert.equal((first.body as any).code, "secret-name-conflict");
    assert.equal((first.body as any).saveAs, "MY_SERVICE_KEY");
    assert.equal((await send("UNRELATED")).status, 409);
    w.vault.setSecret({ id: "MY_SERVICE_KEY", description: "mine", value: "prior", grants: [{ holder: "principal:alice" }] });
    assert.equal((await send("MY_SERVICE_KEY")).status, 409);
    assert.equal(w.pending.list().length, 2);
    assert.equal(w.acts.length, 0);
    const name = "MY_SERVICE_KEY_2";
    const result = await send(name);
    assert.equal(result.status, 200);
    assert.equal(w.pending.list().length, 0);
    assert.equal(w.acts[0]?.subject, name);
    assert.match(w.told[0]!, /MY_SERVICE_KEY_2/);
    assert.match(w.told[0]!, /ENDPOINT = example.test/);
    assert.ok(!JSON.stringify([w.told, w.logs, w.acts, result, first]).includes(FAKE));
    const reopened = new Vault(join(w.dir, "vault.json"), join(w.dir, "vault-audit.jsonl"));
    assert.equal(reopened.resolve(id, { agentId: "other" }), "original");
    assert.equal(reopened.resolve("MY_SERVICE_KEY", { agentId: "ada", principalId: "alice" }), "prior");
    assert.equal(reopened.resolve(name, { agentId: "ada", principalId: "alice", where: "sandbox" }), FAKE);
    assert.equal(reopened.resolve(name, { agentId: "other", principalId: "bob", where: "sandbox" }), undefined);
  } finally { w.cleanup(); }
});

test("two members can answer identical requests on one agent without renaming, even with a legacy grant", () => {
  const w = world();
  try {
    const id = "SERVICE_KEY";
    w.vault.setSecret({ id, value: "previous", grants: [{ holder: "agent:previous" }] });
    for (const person of ["one", "two"]) {
      w.ask({ agentId: "ada", agentName: "Ada", principalId: person, group: person, items: [{ id, kind: "secret", description: "key" }] });
      const result = answerSecret({ pending: w.pending, vault: w.vault, scoped: () => true,
        ownerOf: row => row.principalId, grantFor: row => ({ holder: `principal:${row.principalId}`, sandbox: true }),
        deliverSystem: (_agent, text) => { assert.ok(text.includes(id)); assert.ok(!text.includes("@member/")); }, log() {},
      }, id, "synthetic-" + person, person, "ada", "sandbox", person);
      assert.equal(result, "saved");
    }
    for (const principalId of ["one", "two"]) {
      assert.equal(w.vault.resolve(w.vault.commandId(id, principalId), { agentId: "ada", principalId, where: "sandbox" }), "synthetic-" + principalId);
    }
    assert.equal(w.vault.resolve(id, { agentId: "previous" }), "previous");
  } finally { w.cleanup(); }
});
