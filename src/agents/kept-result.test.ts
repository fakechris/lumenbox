/**
 * A result that was kept stays its request's, in whatever order things then happen (docs/134, INV-3529, INV-3602).
 *
 * The arrival was decided rightly and the queue then undid it: a result kept for a request was dropped at the next cleanup
 * once the focus had moved, because the cleanup asked whether the owner might act, not whether the request still stood.
 * These walk the orders — arrive, then switch, take up again, stop, restart — on the real bus, focus and inbox, with no
 * model, for a fork's report and for a colleague's answer. A command's end is walked in job-end-return.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { AgentBus } from "./bus.ts";
import { Inbox } from "./inbox.ts";
import { WorkAttention, type WorkStamp } from "./work-attention.ts";
import type { InboundMessage } from "./admitted-message.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const person = (id: string, over: Partial<InboundMessage> = {}): InboundMessage =>
  ({ id, admissionKind: "person" as const, fromId: "user", fromName: "Mia", principalId: "p", text: "Compile the numbers", priority: false, receivedAt: new Date().toISOString(), ...over });
function world(at = (() => { const dir = tempDir("agentbox-kept-result-"); return { work: join(dir, "work.json"), inbox: join(dir, "inbox.jsonl") }; })()) {
  const focus = new WorkAttention(at.work), inbox = new Inbox<InboundMessage>(at.inbox);
  const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
  const bus = new AgentBus(registry as never, async () => undefined as never, () => {}, inbox, false, undefined, focus);
  bus.holdUntil = new Promise<void>(() => {});
  return { at, focus, inbox, bus };
}
let serial = 0;
const away = (focus: WorkAttention) => focus.begin("ada", "main", [person(`n${++serial}`, { workRelation: "new", steerable: false })])!;
const back = (focus: WorkAttention, first: WorkStamp) => { focus.settle(focus.get("ada", "main")!, "answered", "done"); assert.ok(focus.resumePlan(focus.byId(first.id)!)); };
const queued = (bus: AgentBus) => ((bus as unknown as { pending: Map<string, InboundMessage[]> }).pending.get("ada") ?? []);
/** Ada's request has a fork out and waits; the fork's report arrives while the request has the focus, and is kept unread. */
function reported(w = world()) {
  const first = w.focus.begin("ada", "main", [person("m1")])!;
  w.focus.hold(first, "fork/1");
  w.focus.settle(first, "waiting", "waiting for its fork", "dependency");
  assert.equal(w.bus.deliverSystem("ada", "FORK_RESULT", "main", first, undefined, undefined, undefined, { forkReceipt: "f1" }).how, "queued");
  w.focus.release(first, "fork/1");
  return { ...w, first };
}
const shape = (message: InboundMessage | undefined) => message && [message.forkReceipt, message.work?.generation, message.noticeOf, message.toolScope];

test("arrive, switch, read: the kept report is still there, a notice of its request", () => {
  const { focus, bus, inbox, first } = reported();
  away(focus); bus.discardRevoked();
  assert.equal(inbox.pending().length, 1, "kept");
  assert.deepEqual(queued(bus).map(shape), [["f1", undefined, first.id, []]], "under the request, with nothing to act with");
});

test("arrive, switch, take up again, read: the kept report is read under the request as it is now", () => {
  const { focus, bus, inbox, first } = reported();
  away(focus); back(focus, first); bus.discardRevoked();
  const now = focus.byId(first.id)!.generation;
  assert.ok(now > first.generation);
  assert.equal(inbox.pending().length, 1, "kept");
  assert.deepEqual(queued(bus).map(shape), [["f1", now, undefined, undefined]]);
  assert.equal(focus.eligible("ada", "main", queued(bus)[0]!), true, "and the owner's turn may take it");
});

test("arrive, switch, clean up, take up again: a report that became a notice stays kept", () => {
  const { focus, bus, inbox, first } = reported();
  away(focus); bus.discardRevoked(); back(focus, first); bus.discardRevoked();
  assert.equal(inbox.pending().length, 1);
  assert.deepEqual(queued(bus).map(message => [message.forkReceipt, message.noticeOf, message.toolScope]), [["f1", first.id, []]]);
});

test("arrive, stop, read: a stopped request keeps nothing", () => {
  const { focus, bus, inbox, first } = reported();
  focus.cancel(focus.get("ada", "main")!, "user", "the person stopped it"); bus.discardRevoked();
  assert.deepEqual([inbox.pending().length, queued(bus).length, focus.byId(first.id)?.status], [0, 0, "cancelled"]);
});

for (const moved of ["nothing else happened", "the focus moved", "the request was taken up again"] as const) {
  test(`arrive, restart, recover (${moved}): the report is found again, once`, () => {
    const before = reported();
    if (moved !== "nothing else happened") away(before.focus);
    if (moved === "the request was taken up again") back(before.focus, before.first);
    const after = world(before.at);
    after.bus.recover(); after.bus.discardRevoked();
    assert.equal(after.inbox.pending().length, 1, "kept across the restart");
    assert.deepEqual(queued(after.bus).map(message => message.forkReceipt), ["f1"]);
    after.bus.discardRevoked();
    assert.equal(queued(after.bus).length, 1, "and not twice");
  });
}

test("a colleague's answer kept while the request had the focus survives the focus moving before it is read", () => {
  const w = world(), first = w.focus.begin("ada", "main", [person("m1")])!;
  assert.match(w.bus.send({ fromId: "ada", toId: "bo", text: "the quotes", work: first }), /^Recorded/);
  const asked = w.inbox.pending().map(row => row.message)[0]!;
  w.focus.settle(first, "waiting", "waiting for related work", "dependency");
  assert.match(w.bus.send({ fromId: "bo", toId: "ada", text: "BO_RESULT", work: first, answering: [asked.id], relayed: true }), /^Recorded/);
  const before = queued(w.bus).filter(message => message.settles).map(message => message.settles);
  assert.equal(before.length, 1, "the answer is queued under the request, which has the focus");
  assert.deepEqual([before[0]!.delegations, w.focus.byId(first.id)!.delegations?.map(d => [d.id, d.settled?.why])], [[asked.id], [[asked.id, "returned"]]], "a final answer: it ends the delegation it answers");
  away(w.focus); w.bus.discardRevoked();
  const kept = queued(w.bus).filter(message => message.settles);
  assert.deepEqual(kept.map(message => [message.settles, message.noticeOf, message.work, message.toolScope, message.fromId, message.text.includes("BO_RESULT"), /^From bo, for a request of yours that was set aside/.test(message.text)]),
    [[before[0], first.id, undefined, [], "system", true, true]], "kept as a notice of the request: what it ends, whose word it is, and nothing to act with");
  assert.deepEqual(new Inbox<InboundMessage>(w.at.inbox).pending().map(row => row.message).filter(message => message.settles).map(message => message.noticeOf), [first.id], "on disk too, for a restart to find");
  w.focus.cancel({ ...first, generation: w.focus.byId(first.id)!.generation }, "user", "the person stopped it"); w.bus.discardRevoked();
  assert.deepEqual(queued(w.bus).filter(message => message.settles), [], "and gone once the request is stopped");
});
