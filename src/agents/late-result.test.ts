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
import { lateResult, NOTICE_KEPT, noticeKept } from "./late-result.ts";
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
  const back = focus.returning(stamp, from, to, owed(focus, stamp.id, from));
  if (back) focus.settled(back.settles, "kept");
  return back?.settles.delegations.length ? back.work.id : undefined;
};
/** The messages `member` was asked with and has not answered: what its turn read, and so what its answer names. */
const owed = (focus: WorkAttention, id: string, member: string): string[] => (focus.byId(id)?.delegations ?? []).filter(item => !item.settled && item.to === member).map(item => item.id);
const receipt = (request: string, delegation: string) => ({ request, delegations: [delegation], why: "returned" as const });
const open = (focus: WorkAttention, id: string) => (focus.byId(id)?.delegations ?? []).filter(item => !item.settled).map(item => item.to);

test("set aside: each awaited member's result comes back once and clears its own debt; the focus stays where it is", () => {
  const { focus, first, second } = setAside();
  const back = focus.returning(first, "bo", "ada", owed(focus, first.id, "bo"))!;
  assert.deepEqual([back.work.id, back.aside, back.settles.delegations.length], [first.id, true, 1]);
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["bo", "cy"], "asking whether it is a result clears nothing: the debt stands until the result has been kept");
  assert.equal(take(focus, first, "bo", "ada"), first.id);
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["cy"], "only the one that answered");
  assert.equal(take(focus, first, "bo", "ada"), undefined, "a second return from the same member is not taken again");
  focus.settled(back.settles, "kept again");
  assert.deepEqual([focus.byId(first.id)?.awaiting, focus.byId(first.id)?.delegations?.[0]?.settled?.ref], [["cy"], "kept"], "and a delegation already settled stays as it was settled");
  assert.equal(take(focus, first, "cy", "ada"), first.id);
  assert.deepEqual([focus.byId(first.id)?.awaiting, focus.byId(first.id)?.status], [[], "waiting"], "nothing owed, and still the owner's to take up: a result is not the work being done");
  assert.deepEqual([focus.get("ada", "main")?.id, focus.byId(second.id)?.status, focus.byId(second.id)?.awaiting], [second.id, "running", []], "the current request is untouched");
});

test("set aside: the return gives nobody anything new to act with", () => {
  const { focus, first } = setAside();
  assert.equal(focus.valid(first, "ada"), false, "the owner starts nothing under a request that is set aside");
  assert.deepEqual([focus.link(first, "ada", "dee"), focus.link(first, "bo", "dee")], [undefined, undefined], "and nobody is brought in, by the owner or by a member");
  assert.equal(focus.returning(first, "bo", "dee"), undefined, "a result goes back to whoever asked, not on to someone else");
  assert.equal(focus.returning(first, "dee", "ada"), undefined, "a member the request never asked returns nothing");
  focus.settled(receipt(first.id, "no such delegation"), "x"); focus.settled(receipt("no such request", focus.byId(first.id)!.delegations![0]!.id), "x");
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["bo", "cy"], "and a receipt that names nothing this request asked for settles nothing");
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
  assert.deepEqual(stopped.focus.byId(stopped.first.id)?.delegations?.map(item => item.settled?.why), ["request-cancelled", "request-cancelled"], "what it had out is closed with it");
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

test("with the focus, the same question has the same answer: a return, to the request as it is, not set aside", () => {
  const focus = new WorkAttention();
  const first = focus.begin("ada", "main", [person("m1")])!;
  focus.link(first, "ada", "bo"); focus.settle(first, "waiting", "waiting for related work", "dependency");
  assert.deepEqual([focus.returning(first, "bo", "ada", owed(focus, first.id, "bo"))?.aside, take(focus, first, "bo", "ada")], [false, first.id]);
  assert.deepEqual([focus.byId(first.id)?.awaiting, focus.valid(first, "bo"), focus.member(first, "bo")], [[], false, true], "nothing owed; with what it was asked done a member is still of the request, and may do nothing more under it (INV-3521)");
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
  const kept = lateResult(first, "n1", "system", receipt(first.id, "d1"), "Bo", "the quotes are in");
  assert.deepEqual([kept.noticeOf, kept.settles, kept.fromId, kept.conversation], [first.id, receipt(first.id, "d1"), "system", "main"]);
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
  const answering = owed(focus, first.id, "bo");
  assert.throws(() => bus.send({ fromId: "bo", toId: "ada", text: "the quotes are in", work: first, relayed: true, answering }), /inbox write failed/);
  const reread = new WorkAttention(at.work);
  assert.deepEqual([reread.byId(first.id)?.awaiting, new Inbox<InboundMessage>(at.inbox).pending().length, reread.valid(first, "bo")], [["bo", "cy"], 0, true], "nothing kept, nothing cleared");
  inbox.admit = admit;
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "the quotes are in", work: first, relayed: true, answering }), /^Recorded/);
  const kept = new Inbox<InboundMessage>(at.inbox).pending().map(row => [row.message.noticeOf, row.message.settles?.delegations, row.message.id]), after = new WorkAttention(at.work).byId(first.id)!;
  assert.deepEqual([after.awaiting, kept], [["cy"], [[first.id, [after.delegations![0]!.id], after.delegations![0]!.settled?.ref]]], "kept, then settled: the delegation names the message that carries its result");
});

test("the process ends after the result was written down and before the debt was cleared: the next start clears it from the result it finds", () => {
  const at = paths(), { first } = setAside(at.work);
  const focus = new WorkAttention(at.work), { bus, inbox } = busOver(focus, at.inbox);
  new Inbox<InboundMessage>(at.inbox).admit("ada", lateResult(first, "n1", "system", focus.returning(first, "bo", "ada", owed(focus, first.id, "bo"))!.settles, "Bo", "the quotes are in"));
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["bo", "cy"]);
  bus.recover();
  assert.deepEqual([focus.byId(first.id)?.awaiting, inbox.pending().length], [["cy"], 1], "the result is still there to be read, and the request is no longer owed it");
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "and one more thing", work: first }), /^Recorded/, "what Bo says after that is kept and read");
  assert.deepEqual([focus.byId(first.id)?.awaiting, inbox.pending().at(-1)?.message.settles?.delegations, inbox.pending().at(-1)?.message.toolScope], [["cy"], [], []], "and settles nothing: not Cy's delegation, and not Bo's a second time");
});

test("a fork's report for a request set aside keeps the identity a restart finds it by, and gets nothing to act with", () => {
  const at = paths(), { focus, first } = setAside(at.work), { bus } = busOver(focus, at.inbox);
  assert.equal(bus.deliverSystem("ada", "report", "main", first, undefined, undefined, undefined, { forkReceipt: "f1" }).how, "queued");
  const next = busOver(new WorkAttention(at.work), at.inbox);
  assert.deepEqual(next.inbox.pending().map(row => [row.message.noticeOf, row.message.forkReceipt, row.message.toolScope, row.message.work, row.message.execution]),
    [[first.id, "f1", [], undefined, { kind: "host", source: "notice" }]]);
});

test("the same colleague is asked by the newer request too: its result for the earlier one is a return, not a new wait", () => {
  const at = paths(), { focus, first, second } = setAside(at.work), { bus } = busOver(focus, at.inbox);
  focus.link(second, "ada", "bo");
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "the quotes are in", work: first, relayed: true, answering: owed(focus, first.id, "bo") }), /^Recorded/, "not refused as a wait that would deadlock");
  assert.deepEqual([open(focus, first.id), open(focus, second.id)], [["cy"], ["bo"]], "the earlier request's delegation is settled; the newer one still awaits its own answer");
  // Asking back under no request at all, while the current one awaits it, is still a wait that would deadlock.
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "and what about the rest?" }), /would deadlock/);
});

test("old queued notice cannot clear a second delegation to Bo after resume", () => {
  const at = paths(), { focus, first, second } = setAside(at.work);
  const {bus,inbox}=busOver(focus,at.inbox);
  assert.match(bus.send({fromId:"bo",toId:"ada",text:"old answer",work:first,answering:owed(focus,first.id,"bo")}),/^Recorded/);
  focus.settle(second,"answered","done");
  assert.ok(focus.resumePlan(first));
  const resumed=focus.get("ada","main")!;
  assert.ok(focus.link(resumed,"ada","bo"));
  const restart=new WorkAttention(at.work);
  const before=restart.byId(first.id)!.awaiting.slice();
  assert.ok(before.includes("bo"));
  assert.equal(inbox.pending().length,1);
  busOver(restart,at.inbox).bus.recover();
  assert.deepEqual(restart.byId(first.id)?.awaiting,before,"replay must not clear Bo's second debt");
});

test("a failed outbound admission and successful retry leave only one debt", () => {
  const at=paths(), focus=new WorkAttention(at.work), {bus,inbox}=busOver(focus,at.inbox);
  const work=focus.begin("ada","main",[person("one")])!;
  const ask={fromId:"ada",toId:"bo",text:"get quotes",work};
  const admit=inbox.admit.bind(inbox);
  inbox.admit=()=>{throw Error("inbox write failed")};
  assert.throws(()=>bus.send(ask),/inbox write failed/);
  inbox.admit=admit;
  assert.match(bus.send(ask),/^Recorded/);
  const ids=inbox.pending().map(row=>row.message.id);
  assert.equal(ids.length,1);
  assert.match(bus.send({fromId:"bo",toId:"ada",work,text:"done",relayed:true,answering:ids}),/^Recorded/);
  const restart=new WorkAttention(at.work);
  busOver(restart,at.inbox).bus.recover();
  assert.deepEqual(restart.byId(work.id)?.awaiting,[],"no outstanding delegation after the only delivered request is answered");
});
test("an unbound reply must not guess between two open delegations", () => {
  const at=paths(), focus=new WorkAttention(at.work), {bus,inbox}=busOver(focus,at.inbox);
  const work=focus.begin("ada","main",[person("one")])!;
  for (const text of ["first","second"]) assert.match(bus.send({fromId:"ada",toId:"bo",work,text}),/^Recorded/);
  const ids=inbox.pending().map(row=>row.message.id);
  assert.equal(ids.length,2);
  bus.send({fromId:"bo",toId:"ada",work,text:"progress only",expectResult:false});
  assert.deepEqual(ids.map(id=>focus.asked(work,id,"bo")),[true,true]);
});

test("a host note is its request's as the request is now: set aside, with the focus again a generation later, or no longer that request (INV-3529)", () => {
  const at = paths(), { focus, first, second } = setAside(at.work), { bus, inbox } = busOver(focus, at.inbox);
  assert.deepEqual(focus.noteOf(first, "ada", "main"), { work: first, aside: true });
  assert.equal(focus.noteOf(first, "bo", "main"), undefined, "only its owner's, in its own conversation");
  // The other request is over and the first is taken up again: the same request, a generation on. A note stamped before that is still its own.
  focus.settle(second, "answered");
  assert.ok(focus.resumePlan(first));
  const now = focus.noteOf(first, "ada", "main")!;
  assert.deepEqual([now.aside, now.work.id, now.work.generation > first.generation], [false, first.id, true]);
  assert.equal(bus.deliverSystem("ada", "report", "main", first, undefined, undefined, undefined, { forkReceipt: "f1" }).how, "queued", "not dropped for carrying the stamp it was started with");
  assert.deepEqual(inbox.pending().map(row => [row.message.work?.id, row.message.work?.generation, row.message.noticeOf]), [[first.id, now.work.generation, undefined]], "under the request at its generation now, with what it may act with");
  // Set aside once more, at the later generation: kept under it again, the stamp from before notwithstanding.
  focus.settle(now.work, "waiting", "waiting for related work", "dependency");
  focus.begin("ada", "main", [person("m3", { workRelation: "new", steerable: false })]);
  assert.equal(focus.noteOf(first, "ada", "main")?.aside, true);
  focus.cancel(focus.noteOf(first, "ada", "main")!.work, "p", "not needed");
  assert.equal(focus.noteOf(first, "ada", "main"), undefined, "cancelled, it is nobody's to keep");
  assert.equal(bus.deliverSystem("ada", "late", "main", first, undefined, undefined, undefined, { forkReceipt: "f2" }).how, "superseded");
});

test("a turn opened only by notices of requests set aside ends before anybody is run, and its record says the notice was kept (INV-3529)", () => {
  const { focus, first, second } = setAside(), written: unknown[] = [];
  // A registry that keeps what is appended and has nothing on record: the request's own history is read before it is written to.
  const registry = new Proxy({}, { get: (_target, name) => name === "appendTranscript" ? (_agent: string, entry: unknown) => { written.push(entry); } : () => [] }) as never;
  const notice = { ...person("n1"), admissionKind: "host" as const, fromId: "system", noticeOf: first.id };
  assert.equal(noticeKept(registry, focus, "ada", "main", [notice], { turnId: "t1" }), true);
  const line = written.at(-1) as { role: string; text: string; host?: boolean; turnId?: string };
  assert.deepEqual([line.role, line.text, line.host, line.turnId], ["assistant", NOTICE_KEPT, true, "t1"], "the host's line, marked as the host's");
  const kept = written.length;
  assert.equal(noticeKept(registry, focus, "ada", "main", [notice, person("m4")], {}), false, "a person's word in the same turn is answered");
  assert.equal(noticeKept(registry, focus, "ada", "main", [{ ...notice, noticeOf: second.id }], {}), false, "a notice of the request that has the focus is read by a turn");
  assert.equal(noticeKept(registry, focus, "ada", "main", [], {}), false);
  assert.equal(written.length, kept, "and nothing is written for a turn that goes on");
});

import { turnOpener } from "../host/prompt.ts";
import { selectBatch } from "./turn-batch.ts";

test("one owner turn reads two returns and a failure with three durable receipts (INV-4033)", () => {
  const at = paths(), focus = new WorkAttention(at.work);
  const work = focus.begin("ada", "main", [person("start")])!;
  const { bus, inbox } = busOver(focus, at.inbox);
  for (const id of ["bo", "cy", "dee"]) focus.link(work, "ada", id, true, "ask-" + id);
  for (const fromId of ["bo", "cy"]) bus.send({ fromId, toId: "ada", work, text: "ok-" + fromId, relayed: true, answering: ["ask-" + fromId] });
  bus.notifySenders({ id: "dee", profile: { name: "Dee" } }, [{ id: "ask-dee", work, fromId: "ada" }], "export failed");
  const queued = inbox.pending().map(row => row.message);
  const restored = new WorkAttention(at.work);
  const take = (messages: InboundMessage[], owner = "ada") => selectBatch(messages, Date.now(), { items: 8, bytes: 24000 }, owner, restored);
  const batch = take(queued);
  assert.deepEqual(batch.flatMap(m => m.settles?.delegations), ["ask-bo", "ask-cy", "ask-dee"]);
  const opened = turnOpener(batch).text;
  for (const evidence of ["ok-bo", "ok-cy", "export failed"]) assert.ok(opened.includes(evidence), evidence);
  assert.deepEqual(batch.map(m => m.id), restored.byId(work.id)?.delegations?.map(d => d.settled?.ref));
  assert.deepEqual(take([...queued, person("steer")]).map(m => m.id), ["steer"]);
  assert.equal(take(queued, "other").length, 1);
  for (const change of [{ personId: "other" }, { work: { ...work, epoch: work.epoch + 1 } }, { id: "replay" }, { toolScope: [] }, { steerable: false }]) {
    assert.equal(take([queued[0]!, { ...queued[1]!, ...change }]).length, 1);
  }
});
