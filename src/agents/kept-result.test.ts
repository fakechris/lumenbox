/**
 * A result the host has kept stays its request's, in whatever order things then happen (docs/134, INV-3505).
 *
 * The arrival was decided rightly and the queue then undid it: a report kept for a request was dropped at the next cleanup
 * once the focus had moved, because the cleanup asked whether the owner might act, not whether the request still stood.
 * These walk the orders — arrive, then switch, take up again, stop, restart — on the real bus, focus and inbox, with no
 * model. And who may go on under a request: the one whose open work it is, not anyone who can name it.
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
  w.focus.hold(first, "fork/1", "ada");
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
  assert.match(w.bus.send({ fromId: "bo", toId: "ada", text: "BO_RESULT", work: first, answering: [asked.id] }), /^Recorded/);
  away(w.focus); w.bus.discardRevoked();
  const kept = queued(w.bus).filter(message => message.settles);
  assert.deepEqual(kept.map(message => [message.settles!.delegations, message.noticeOf, message.toolScope, message.text.includes("BO_RESULT")]), [[[asked.id], first.id, [], true]]);
  assert.equal(w.focus.byId(first.id)?.delegations?.[0]?.settled?.why, "returned", "settled once, by the message that was kept");
});

test("open work says only that something is out: going on under the request is for the one whose work it is", () => {
  const { focus } = world(), first = focus.begin("ada", "main", [person("m1")])!;
  focus.hold(first, "fork/1", "ada"); focus.hold(first, "job-9");
  focus.settle(first, "waiting", "waiting for its fork", "dependency");
  away(focus);
  assert.deepEqual([focus.valid(first, "ada"), focus.acting(first, "ada", "fork/1")], [false, true], "the fork Ada started goes on, though Ada starts nothing new");
  assert.deepEqual([focus.member(first, "bo"), focus.acting(first, "bo", "fork/1")], [false, false], "someone the request never involved gets nothing from naming it");
  focus.link(focus.get("ada", "main")!, "ada", "bo");
  assert.equal(focus.acting(first, "bo", "fork/1"), false, "nor does a colleague of another request");
  assert.deepEqual([focus.acting(first, "ada", "job-9"), focus.acting(first, "ada", "fork/2"), focus.acting(first, "ada")], [false, false, false], "a hold nobody runs, work never started, and no work named give nothing");
  focus.release(first, "fork/1");
  assert.equal(focus.acting(first, "ada", "fork/1"), false, "and once it has come back, nothing further");
  const second = world(), again = second.focus.begin("ada", "main", [person("m1")])!;
  second.focus.link(again, "ada", "bo", false); second.focus.hold(again, "fork/1", "ada"); second.focus.settle(again, "waiting", "x", "dependency"); away(second.focus);
  assert.deepEqual([second.focus.member(again, "bo"), second.focus.acting(again, "bo", "fork/1")], [true, false], "the same request, another member, the same local name: still not Bo's");
});
