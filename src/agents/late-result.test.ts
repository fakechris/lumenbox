/**
 * A request set aside for another keeps what it had already asked for (INV-3482).
 *
 * Focus, identity and authority are three questions. Moving a conversation's focus to a newer request used to answer all
 * three "no" for the one before it: the colleague it was waiting for was refused when it came back with the result, and
 * the request waited for that result for good.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { WorkAttention } from "./work-attention.ts";
import { lateResult } from "./late-result.ts";
import type { InboundMessage } from "./admitted-message.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const person = (id: string, over: Partial<InboundMessage> = {}): InboundMessage =>
  ({ id, admissionKind: "person" as const, fromId: "user", fromName: "Mia", principalId: "p", text: "Collect the quotes", priority: false, receivedAt: new Date().toISOString(), ...over });

/** Ada's request asked Bo and Cy, its turn ended waiting for them, and the person then started another request. */
function setAside(path?: string) {
  const focus = new WorkAttention(path);
  const first = focus.begin("ada", "main", [person("m1")])!;
  focus.link(first, "ada", "bo"); focus.link(first, "ada", "cy");
  focus.settle(first, "waiting", "waiting for related work", "dependency");
  const second = focus.begin("ada", "main", [person("m2", { workRelation: "new", steerable: false })])!;
  assert.notEqual(second.id, first.id);
  assert.deepEqual([focus.get("ada", "main")?.id, focus.byId(first.id)?.status, focus.byId(first.id)?.awaiting], [second.id, "waiting", ["bo", "cy"]]);
  return { focus, first, second };
}

/** What the bus does with a result once it has kept it. */
const take = (focus: WorkAttention, stamp: Parameters<WorkAttention["returning"]>[0], from: string, to: string): string | undefined => {
  const request = focus.returning(stamp, from, to);
  if (request) focus.returned(request.id, from, to);
  return request?.id;
};

test("set aside: each awaited member's result comes back once and clears its own debt; the focus stays where it is", () => {
  const { focus, first, second } = setAside();
  assert.equal(focus.returning(first, "bo", "ada")?.id, first.id);
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["bo", "cy"], "asking whether it is a result clears nothing: the debt stands until the result has been kept");
  assert.equal(take(focus, first, "bo", "ada"), first.id);
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["cy"], "only the one that answered");
  assert.equal(take(focus, first, "bo", "ada"), undefined, "a second return from the same member is not taken again");
  focus.returned(first.id, "bo", "ada");
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["cy"], "and clearing a debt already cleared changes nothing");
  assert.equal(take(focus, first, "cy", "ada"), first.id);
  assert.deepEqual([focus.byId(first.id)?.awaiting, focus.byId(first.id)?.status], [[], "waiting"], "nothing owed, and still the owner's to take up: a result is not the work being done");
  assert.deepEqual([focus.get("ada", "main")?.id, focus.byId(second.id)?.status, focus.byId(second.id)?.awaiting], [second.id, "running", []], "the current request is untouched");
});

test("set aside: the return gives nobody anything new to act with", () => {
  const { focus, first } = setAside();
  assert.equal(focus.valid(first, "ada"), false, "the owner starts nothing under a request that is set aside");
  assert.deepEqual([focus.link(first, "ada", "dee"), focus.link(first, "bo", "dee")], [undefined, undefined], "and nobody is brought in, by the owner or by a member");
  assert.equal(focus.returning(first, "bo", "dee"), undefined, "a result goes back to the owner, not on to someone else");
  assert.equal(focus.returning(first, "dee", "ada"), undefined, "a member the request never asked returns nothing");
  focus.returned(first.id, "dee", "ada"); focus.returned(first.id, "bo", "dee");
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["bo", "cy"], "and clears nothing");
  assert.deepEqual([focus.valid(first, "bo"), focus.member(first, "ada")], [true, true], "the awaited member goes on with what it was asked; the owner is still whose request it is");
  take(focus, first, "bo", "ada");
  assert.equal(focus.valid(first, "bo"), false, "and having returned it, has nothing further to do under it");
  assert.equal(focus.eligible("ada", "main", { ...person("r"), admissionKind: "peer-request", fromId: "bo", work: first }), false, "nothing runs under the request for the result");
});

test("ended, stopped or replaced: a late result is refused, as before", () => {
  const answered = setAside();
  answered.focus.project({ ...answered.focus.byId(answered.first.id)!, status: "answered", wait: undefined }, true, false);
  assert.equal(answered.focus.returning(answered.first, "bo", "ada"), undefined, "answered");
  const stopped = setAside();
  stopped.focus.cancel(stopped.first, "p", "not needed");
  assert.deepEqual([stopped.focus.returning(stopped.first, "bo", "ada"), stopped.focus.valid(stopped.first, "bo")], [undefined, false], "cancelled");
  const replaced = setAside();
  assert.equal(replaced.focus.returning({ ...replaced.first, generation: replaced.first.generation + 1 }, "bo", "ada"), undefined, "another generation of the request");
  let epoch = 0;
  const cleared = new WorkAttention(undefined, () => epoch);
  const old = cleared.begin("ada", "main", [person("m1")])!;
  cleared.link(old, "ada", "bo"); cleared.settle(old, "waiting", "waiting for related work", "dependency"); epoch++;
  assert.equal(cleared.returning(old, "bo", "ada"), undefined, "a conversation started over");
});

test("a hold taken while the request had the focus is let go after it was set aside", () => {
  const focus = new WorkAttention();
  const first = focus.begin("ada", "main", [person("m1")])!;
  focus.hold(first, "job-1"); focus.settle(first, "waiting", "waiting for related work", "dependency");
  focus.begin("ada", "main", [person("m2", { workRelation: "new", steerable: false })]);
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["volatile:job-1"]);
  focus.hold(first, "job-2");
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["volatile:job-1"], "nothing new is started under it");
  focus.release(first, "job-1");
  assert.deepEqual(focus.byId(first.id)?.awaiting, [], "but what had started ends, and the request is no longer held by it");
});

test("with the focus, nothing changes: the result is linked as it always was", () => {
  const focus = new WorkAttention();
  const first = focus.begin("ada", "main", [person("m1")])!;
  focus.link(first, "ada", "bo"); focus.settle(first, "waiting", "waiting for related work", "dependency");
  assert.equal(focus.returning(first, "bo", "ada"), undefined, "not set aside: the ordinary path takes it");
  assert.equal(focus.link(first, "bo", "ada")?.id, first.id);
  assert.deepEqual(focus.byId(first.id)?.awaiting, []);
});

test("after a restart the request set aside is still that request, and still takes the result", () => {
  const path = join(tempDir("agentbox-late-result-"), "work.json");
  const before = setAside(path);
  const focus = new WorkAttention(path);
  assert.deepEqual([focus.get("ada", "main")?.id, focus.byId(before.first.id)?.awaiting], [before.second.id, ["bo", "cy"]]);
  assert.equal(take(focus, before.first, "bo", "ada"), before.first.id);
  assert.deepEqual(new WorkAttention(path).byId(before.first.id)?.awaiting, ["cy"], "and the cleared debt is on disk");
});

test("the result is kept as a notice of its request: whose it is, and with nothing to act with", () => {
  const { first } = setAside();
  const kept = lateResult(first, "n1", "system", "bo", "Bo", "the quotes are in");
  assert.deepEqual([kept.noticeOf, kept.resultFrom, kept.fromId, kept.conversation], [first.id, "bo", "system", "main"]);
  assert.match(kept.text, /^From Bo, for a request of yours that was set aside[\s\S]*\n\nthe quotes are in$/);
  assert.deepEqual([kept.work, kept.toolScope, kept.steerable, kept.relayed, kept.execution], [undefined, [], false, true, { kind: "host", source: "notice" }]);
});

// ── on the bus: a return is told apart from a new delegation, and a debt is cleared only by a result that was kept ───────────
import { AgentBus } from "./bus.ts";
import { Inbox } from "./inbox.ts";

/** A bus over a durable inbox, with no turn ever starting: what is queued stays where it was written. */
function busOver(focus: WorkAttention, inboxPath: string) {
  const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
  const inbox = new Inbox<InboundMessage>(inboxPath);
  const bus = new AgentBus(registry as never, async () => undefined as never, () => {}, inbox, false, undefined, focus);
  bus.holdUntil = new Promise<void>(() => {});
  return { inbox, bus };
}
const paths = () => { const dir = tempDir("agentbox-late-result-"); return { work: join(dir, "work.json"), inbox: join(dir, "inbox.jsonl") }; };

test("the result could not be written down: the debt stands, and the member can still return it", () => {
  const at = paths(), { focus, first } = setAside(at.work), { inbox, bus } = busOver(focus, at.inbox);
  const admit = inbox.admit.bind(inbox);
  inbox.admit = () => { throw new Error("inbox write failed"); };
  assert.throws(() => bus.send({ fromId: "bo", toId: "ada", text: "the quotes are in", work: first }), /inbox write failed/);
  const reread = new WorkAttention(at.work);
  assert.deepEqual([reread.byId(first.id)?.awaiting, new Inbox<InboundMessage>(at.inbox).pending().length, reread.valid(first, "bo")], [["bo", "cy"], 0, true], "nothing kept, nothing cleared");
  inbox.admit = admit;
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "the quotes are in", work: first }), /^Recorded/);
  const kept = new Inbox<InboundMessage>(at.inbox).pending().map(row => [row.message.noticeOf, row.message.resultFrom]);
  assert.deepEqual([new WorkAttention(at.work).byId(first.id)?.awaiting, kept], [["cy"], [[first.id, "bo"]]], "kept, then cleared");
});

test("the process ends after the result was written down and before the debt was cleared: the next start clears it from the result it finds", () => {
  const at = paths(), { first } = setAside(at.work);
  new Inbox<InboundMessage>(at.inbox).admit("ada", lateResult(first, "n1", "system", "bo", "Bo", "the quotes are in"));
  const focus = new WorkAttention(at.work), { bus, inbox } = busOver(focus, at.inbox);
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["bo", "cy"]);
  bus.recover();
  assert.deepEqual([focus.byId(first.id)?.awaiting, inbox.pending().length], [["cy"], 1], "the result is still there to be read, and the request is no longer owed it");
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "the quotes are in", work: first }), /^Not sent/, "so it is not taken a second time");
});

test("a fork's report for a request set aside keeps the identity a restart finds it by, and gets nothing to act with", () => {
  const at = paths(), { focus, first } = setAside(at.work), { bus } = busOver(focus, at.inbox);
  assert.equal(bus.deliverSystem("ada", "report", "main", first, undefined, undefined, undefined, { forkReceipt: "f1" }).how, "queued");
  const next = busOver(new WorkAttention(at.work), at.inbox);
  assert.deepEqual(next.inbox.pending().map(row => [row.message.noticeOf, row.message.forkReceipt, row.message.toolScope, row.message.work, row.message.execution]),
    [[first.id, "f1", [], undefined, { kind: "host", source: "notice" }]]);
  assert.equal(next.bus.hasQueuedFork("ada", "main", { forkReceipt: "f1" }), true, "found as queued: it is not reported a second time");
});

test("the same colleague is asked by the newer request too: its result for the earlier one is a return, not a new wait", () => {
  const at = paths(), { focus, first, second } = setAside(at.work), { bus } = busOver(focus, at.inbox);
  focus.link(second, "ada", "bo");
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "the quotes are in", work: first }), /^Recorded/, "not refused as a wait that would deadlock");
  assert.deepEqual([focus.byId(first.id)?.awaiting, focus.byId(second.id)?.awaiting], [["cy"], ["bo"]], "the earlier request's debt is cleared; the newer one still awaits its own answer");
  // Asking back under no request at all, while the current one awaits it, is still a wait that would deadlock.
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "and what about the rest?" }), /would deadlock/);
});
