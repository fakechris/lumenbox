/**
 * One card answered from the page (INV-2496): the old one-item body still works, a card is answered whole with a scope per
 * secret, "not now" is said to the agent, each saved secret is an administration act naming where it may be used and
 * never its value, and a withdrawn ask is gone. Fake values only.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "../host/vault.ts";
import type { SecretAsk } from "../host/ask-secret-tool.ts";
import type { SecretRequest } from "./secret-requests.ts";
import { secretAsker, secretRequestRoute } from "./secret-routes.ts";

const FAKE = "FAKE-KEY-0123456789abcdef";

function world() {
  const dir = mkdtempSync(join(tmpdir(), "agentbox-secret-routes-"));
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  const pending = new Map<string, SecretRequest>();
  const told: string[] = [], logs: string[] = [], acts: { act: string; subject: string; after?: string }[] = [], events: { id: string }[] = [];
  const deps = { pending, vault, deliverSystem: (_agent: string, text: string) => { told.push(text); }, log: (line: string) => { logs.push(line); } };
  const ask = secretAsker({ pending, broadcast: event => events.push(event), publicUrl: () => "https://box.example.test", log: line => logs.push(line) });
  const post = async (route: string, body: Record<string, unknown>) => {
    let reply: { status: number; body: unknown } | undefined;
    await secretRequestRoute(deps, {
      route, body: async () => body, send: (status, sent) => { reply = { status, body: sent }; }, refusedAdmin: () => false, mayReadAgent: () => true,
      actRefused: (...recorded) => { acts.push(...recorded); return false; }, by: "chris", notPending: id => ({ code: "request-not-pending", id }), valueRequired: () => ({ code: "value-required" }),
    });
    return reply!;
  };
  const card = (items: SecretAsk[]) => ask({ agentId: "ada", agentName: "Ada", group: "ask-1", items });
  return { dir, vault, pending, told, logs, acts, events, ask, post, card, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a card of a setting and two secrets is answered whole: the setting said, one secret for the sandbox, one put off, each act named without its value", async () => {
  const w = world();
  try {
    w.card([
      { id: "AIMDR_BASE_URL", kind: "value", description: "address" },
      { id: "AIMDR_COPILOT_API_KEY", kind: "secret", description: "key", use: "host", usable: { host: true, sandbox: true } },
      { id: "LATER_KEY", kind: "secret", description: "later", use: "sandbox", usable: { host: false, sandbox: true } },
    ]);
    assert.deepEqual(w.events.map(event => event.id), ["AIMDR_BASE_URL", "AIMDR_COPILOT_API_KEY", "LATER_KEY"], "one event per item: the classic page draws each");
    const done = await w.post("POST /api/secrets/requests/answer", {
      answers: [{ id: "AIMDR_BASE_URL", value: "https://aimdr.example.test/api" }, { id: "AIMDR_COPILOT_API_KEY", value: FAKE, scope: "sandbox" }],
      skip: ["LATER_KEY"], note: "下周再给",
    });
    assert.equal(done.status, 200);
    assert.deepEqual(w.vault.list().map(secret => [secret.id, secret.grants]), [["AIMDR_COPILOT_API_KEY", [{ holder: "agent:ada", sandbox: true }]]], "the person's scope, not the agent's preselection; the setting is not stored");
    assert.deepEqual(w.acts, [{ act: "vault.answer", subject: "AIMDR_COPILOT_API_KEY", after: "agent:ada · this computer and its sandbox" }]);
    assert.equal(w.told.length, 1, "one message for one card");
    assert.match(w.told[0]!, /AIMDR_BASE_URL = https:\/\/aimdr\.example\.test\/api/);
    assert.match(w.told[0]!, /AIMDR_COPILOT_API_KEY: saved for your sandbox commands too/);
    assert.match(w.told[0]!, /Not now: LATER_KEY/);
    assert.match(w.told[0]!, /They said: 下周再给/);
    assert.equal(w.pending.size, 0);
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
    assert.equal((await w.post("POST /api/secrets/requests/answer", { id: "GITHUB_TOKEN", value: "" })).status, 400);
    assert.equal((await w.post("POST /api/secrets/requests/answer", { id: "NOT_ASKED", value: FAKE })).status, 404);
    assert.equal((await w.post("POST /api/secrets/requests/answer", { id: "GITHUB_TOKEN", value: FAKE })).status, 200);
    assert.deepEqual(w.vault.list()[0]!.grants, [{ holder: "principal:chris" }, { holder: "agent:ada" }]);
    assert.match(w.told.at(-1)!, /GITHUB_TOKEN: saved for commands on this computer — name it in `secrets` of RunOnHost or local_run/);
    // A key the person keeps to this computer, for an agent with nothing there: it is told so, plainly.
    w.card([{ id: "ONLY_HERE", kind: "secret", description: "x", use: "sandbox", usable: { host: false, sandbox: true } }]);
    await w.post("POST /api/secrets/requests/answer", { answers: [{ id: "ONLY_HERE", value: FAKE, scope: "host" }] });
    assert.match(w.told.at(-1)!, /you have no such command, so you cannot use it\. Do not ask for it in the chat or a terminal/);
    // Withdrawn by the agent: gone from the page, and an answer to it is refused.
    w.card([{ id: "CHANGED_PLAN", kind: "secret", description: "x", use: "sandbox", usable: { host: false, sandbox: true } }]);
    const events = w.events.length;
    assert.equal(w.ask({ agentId: "ada", withdraw: "all" }), "CHANGED_PLAN");
    assert.equal(w.pending.size, 0);
    assert.equal(w.events.length, events, "no event: on the classic page that event draws a card");
    assert.equal((await w.post("POST /api/secrets/requests/answer", { id: "CHANGED_PLAN", value: FAKE })).status, 404);
    assert.deepEqual((await w.post("POST /api/secrets/requests/dismiss", { id: "CHANGED_PLAN" })).body, { dismissed: false });
  } finally {
    w.cleanup();
  }
});
