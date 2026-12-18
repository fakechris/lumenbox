import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Draft } from "./outbox-drafts.ts";
import { Scheduler } from "./schedule.ts";
import { routineConversation } from "./routine-session.ts";

const hook = { slug: "collect", name: "Collect", boxId: "blue", path: "/p" };
const agent = "ada";
const privateText = "private-note";
const draft = (id: string, boxId = hook.boxId, slug = hook.slug): Draft => ({
  id, agentId: agent, agentName: agent, conversation: "main", kind: "message", target: privateText, body: privateText,
  why: privateText, approvalId: privateText, createdAt: new Date().toISOString(), status: "waiting",
  routine: { slug, boxId, contentHash: privateText, reason: "no_grant", declaration: { action: "send_message", channel: "chat", target: privateText } },
});

test("the live projection separates open attempts, pending sends, drafts and pushes, including an old unverified effect", async () => {
  const drafts: Draft[] = [
    draft("ob-aaaaaaaa"), draft("ob-bbbbbbbb", "red"), draft("ob-cccccccc", "blue", "other"),
    { ...draft("ob-dddddddd"), agentId: "bob" },
    { ...draft("ob-eeeeeeee"), status: "approved", seenAt: "earlier", delivery: { delivered: false, uncertain: true, at: "now" } },
    { ...draft("ob-ffffffff"), status: "approved", delivery: { delivered: false, at: "now" } },
    draft(privateText),
  ];
  let unavailable = false;
  const scheduler = new Scheduler({
    path: null, homeBox: () => "home", due: async () => [], hooked: async () => [hook], defaultAgent: () => agent,
    routineDrafts: () => { if (unavailable) throw new Error(privateText); return drafts; },
    run: () => new Promise(() => {}),
  });
  await scheduler.fireWebhook(hook, "start");
  const run = scheduler.liveRunIn(routineConversation(hook.slug))!;
  const read = run.readFacts!;
  const view = () => read(agent, hook.boxId)!;
  assert.ok(view().includes(run.id));
  assert.equal(read("bob", hook.boxId), undefined);
  assert.equal(read(agent, "red"), undefined);
  assert.equal(read(agent, undefined), undefined);
  const current = randomUUID(), old = randomUUID(), prior = randomUUID();
  run.activity!({ kind: "attempt", id: current, tool: privateText });
  await scheduler.fireWebhook(hook, privateText);
  // Model a recovery run with an outstanding prior attempt. This view does not
  // depend on whether the scheduler currently admits such a run.
  const base = { slug: run.key, at: new Date().toISOString(), run: old, agent };
  const effect = { ...base, event: "finished", effect: "unknown" } as const;
  scheduler.incidents.note({ ...effect, pendingEffects: [{ id: prior, tool: privateText }] });
  const other = randomUUID();
  for (const identity of [{ agent: "bob" }, { slug: hook.slug }, { slug: "other@blue" }]) {
    scheduler.incidents.note({ ...effect, ...identity, run: randomUUID(), pendingEffects: [{ id: other, tool: privateText }] });
  }
  const send = { ...base, event: "receipt", receipt: { kind: "send", status: "queued", destination: privateText, attempt: old, id: "a".repeat(64) } } as const;
  scheduler.incidents.note({ ...send, alertIds: [] });
  const shown = view();
  assert.ok(shown.includes(current) && shown.includes(old) && shown.includes(prior));
  assert.ok(!shown.includes(other));
  assert.match(shown, /Queued pushes=1/);
  assert.match(shown, /Open sends .*?=1 \[queued\//);
  assert.match(shown, /awaiting approval=2 \[ob-aaaaaaaa, \?\]/);
  assert.match(shown, /delivery unconfirmed=1 \[ob-eeeeeeee\]/);
  assert.doesNotMatch(shown, /private-note|ob-(bbbbbbbb|cccccccc|dddddddd|ffffffff)/);
  const [held] = scheduler.incidents.waiting(run.key);
  assert.ok(held && held.receipt.kind === "effect" && shown.includes(held.receipt.id));
  assert.equal(scheduler.incidents.waiting(run.key).length, 2, "two agents' effect holds remain; queued sends are not human verifications");
  run.activity!({ kind: "result", id: current, outcome: "ok" });
  scheduler.incidents.note({ ...base, event: "receipt", alertIds: [], receipt: { ...held.receipt, status: "not-delivered" } });
  scheduler.incidents.note({ ...send, alertIds: [], receipt: { ...send.receipt, status: "delivered" } });
  unavailable = true;
  const fresh = view();
  assert.ok(!fresh.includes(current) && !fresh.includes(old) && !fresh.includes(prior));
  assert.match(fresh, /Outbox unavailable/);
  assert.ok(!fresh.includes(privateText));
  run.state = "ended";
  assert.equal(read(agent, hook.boxId), undefined);
  scheduler.stop();
});
