// PROTOTYPE (INV-3508). After the review of 4fe73fd6: a job a delegation started is a record with four facts; a notice
// has a fate whatever becomes of its message; a card's wake stands on the delegation written on the card.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentBus } from "../src/agents/bus.ts";
import { peerWorkConversation, WorkAttention } from "../src/agents/work-attention.ts";
import type { InboundMessage } from "../src/agents/admitted-message.ts";
import { afterCommit, closeControlStore, controlDb, failAfterWrites, openControlStore, owed, settleOwed, stats, transaction } from "../src/host/control-store.ts";
import { WorkRecords } from "../src/agents/work-records.ts";
import { openControlRows, RowInbox, RowRoots } from "../src/host/control-rows.ts";

const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
function host(dir = mkdtempSync(join(tmpdir(), "real-"))) {
  closeControlStore(); openControlStore(join(dir, "control.db"), []); openControlRows();
  const build = () => {
    const events: string[] = [], roots = new RowRoots(), focus = new WorkAttention(undefined, undefined, roots), inbox = new RowInbox<InboundMessage>();
    const bus = new AgentBus(registry as never, async () => undefined as never, event => events.push(event.type), inbox, false, undefined, focus);
    bus.holdUntil = new Promise<void>(() => {});
    return { events, roots, focus, inbox, bus };
  };
  return { dir, build, ...build() };
}
const person = (id: string): InboundMessage => ({ id, admissionKind: "person", fromId: "user", fromName: "Mia", principalId: "p", text: "Collect the quotes", priority: false, receivedAt: new Date().toISOString(), conversation: "main" });
const begun = (h: ReturnType<typeof host>) => h.focus.begin("ada", "main", [person("m1")])!;
const shape = (focus: WorkAttention) => { const w = focus.byId("m1")!; return { status: w.status, peers: w.peers, awaiting: w.awaiting, delegations: (w.delegations ?? []).map(d => `${d.to}:${d.settled?.why ?? "open"}`) }; };
/** The request as the store has it, read without starting anything on it. */
const stored = () => { const row = controlDb()!.prepare("SELECT record FROM work_rows WHERE id = 'm1'").get() as { record: string }; const w = JSON.parse(row.record); return { status: w.status, peers: w.peers, awaiting: w.awaiting, delegations: (w.delegations ?? []).map((d: { to: string; settled?: { why: string } }) => `${d.to}:${d.settled?.why ?? "open"}`) }; };
const ask = (h: ReturnType<typeof host>, text = "the quotes") => h.bus.send({ fromId: "ada", toId: "bo", text, work: h.focus.get("ada", "main")! });
/** A COMMIT that really fails: a deferred reference that nothing satisfies, inside the same transaction. */
function failingCommit<T>(run: () => T): T {
  controlDb()!.exec("PRAGMA foreign_keys = ON; CREATE TABLE IF NOT EXISTS probe (id TEXT REFERENCES work_rows(id) DEFERRABLE INITIALLY DEFERRED)");
  try { return transaction(() => { controlDb()!.exec("INSERT INTO probe VALUES ('nobody')"); return run(); }); }
  finally { controlDb()!.exec("PRAGMA foreign_keys = OFF"); }
}
function unchanged(h: ReturnType<typeof host>, what: string) {
  assert.deepEqual(h.events.filter(type => type === "message_sent"), [], `${what}: nothing was said to have been sent`);
  assert.equal(h.inbox.pending().filter(row => row.agentId === "bo").length, 0, `${what}: nothing is queued for bo`);
  assert.deepEqual(shape(h.focus), { status: "running", peers: [], awaiting: [], delegations: [] }, `${what}: the request in memory is as it was`);
  assert.deepEqual(stored(), shape(h.focus), `${what}: the store holds what memory holds`);
}
function retried(h: ReturnType<typeof host>, what: string) {
  assert.match(ask(h), /^Recorded/, `${what}: the same ask goes through when tried again`);
  h.focus.settle(h.focus.get("ada", "main")!, "waiting", "waiting for related work", "dependency");
  assert.deepEqual(shape(h.focus), { status: "waiting", peers: ["bo"], awaiting: ["bo"], delegations: ["bo:open"] });
  assert.equal(h.inbox.pending().filter(row => row.agentId === "bo").length, 1);
  assert.deepEqual(stored(), shape(h.focus), `${what}: and the store agrees`);
}


const take = (h: { bus: AgentBus; inbox: RowInbox<InboundMessage> }, agent: string) => { const [m] = h.bus.drain(agent, "main"); assert.ok(m, `${agent} has something to read`); h.inbox.start([(m as { admission?: number }).admission]); return m!; };
const answer = (h: ReturnType<typeof host>, from: string, to: string, m: InboundMessage, text = "the answer") => {
  assert.match(h.bus.send({ fromId: from, toId: to, text, work: m.work!, answering: [m.id] }), /^Recorded/);
  return h.inbox.pending().filter(row => row.agentId === to && row.message.fromId === from).at(-1)!;
};
const delegations = () => (JSON.parse((controlDb()!.prepare("SELECT record FROM work_rows WHERE id = 'm1'").get() as { record: string }).record).delegations as { id: string; to: string; parent?: string; settled?: { why: string; ref?: string } }[]);
/** The same store in a new process: nothing in memory, the queue rebuilt from what is still waiting. */
const again = (h: ReturnType<typeof host>) => { const g = host(h.dir); g.bus.recover(); return g; };
/** Handed over to be read and no more: nothing to run under, no tools, kept under its request. */
const readOnly = (m: InboundMessage | undefined) => !!m && m.work === undefined && m.informational === true && m.noticeOf === "m1" && Array.isArray(m.toolScope) && m.toolScope.length === 0;


import { JobWatch } from "../src/host/job-watch.ts";
import { delegationOfCard, liveWorkOf } from "../src/host/task-wakes.ts";

const jobs = () => (JSON.parse((controlDb()!.prepare("SELECT record FROM work_rows WHERE id = 'm1'").get() as { record: string }).record).jobs ?? []) as { id: string; delegation: string; ended?: string; receipt?: string; taken?: string }[];
const receipt = (h: ReturnType<typeof host>, work: NonNullable<InboundMessage["work"]>, jobId: string, note = "exit 0") =>
  h.bus.sendFromUser("bo", note, { conversation: "main", work, execution: { kind: "derived", source: "job", id: work.id }, steerable: false, lane: "background", synthetic: true, origin: "host:jobs", jobBatch: { work, receipts: [{ jobId, note }] } } as never);
const says = (h: ReturnType<typeof host>, bo: InboundMessage, text: string) => { assert.match(h.bus.send({ fromId: "bo", toId: "ada", text, work: bo.work!, answering: [bo.id] }), /^Recorded/); return h.focus.valid(bo.work!, "bo"); };

test("a job a delegation started: started, ended, kept for its member, taken by its turn — each written when it happens, and only the last lets the member answer", () => {
  let h = host(); begun(h); ask(h);
  const bo = take(h, "bo"), d = bo.work!.delegation!;
  h.focus.hold(bo.work!, "j");
  assert.deepEqual(jobs(), [{ id: "j", delegation: d }]);
  assert.equal(says(h, bo, "started it"), true);
  h = again(h);                                                        // the record is the request's: a restart keeps it
  assert.deepEqual(jobs(), [{ id: "j", delegation: d }]);
  assert.equal(says(h, bo, "still going, after a restart"), true);
  h.focus.release(bo.work!, "j");
  assert.ok(jobs()[0]!.ended && !jobs()[0]!.receipt);
  assert.equal(says(h, bo, "it ended, I have not seen what came of it"), true);
  receipt(h, bo.work!, "j");
  const kept = h.inbox.pending().find(row => row.agentId === "bo" && row.message.jobBatch)!;
  assert.equal(jobs()[0]!.receipt, kept.message.id);
  assert.equal(says(h, bo, "it is in my inbox, unread"), true);
  h = again(h);
  assert.equal(says(h, bo, "unread, after another restart"), true);
  assert.equal(take(h, "bo").id, kept.message.id);
  assert.equal(jobs()[0]!.taken, kept.message.id, "which message, taken by a turn");
  assert.equal(says(h, bo, "built and verified"), false, "this one is its answer");
  assert.deepEqual(delegations().map(item => item.settled?.why), ["returned"]);
});

test("two jobs under one delegation are followed apart; a job that failed is read like any other; one nothing will be said about stops counting", () => {
  const h = host(); begun(h); ask(h);
  const bo = take(h, "bo");
  h.focus.hold(bo.work!, "a"); h.focus.hold(bo.work!, "b"); h.focus.hold(bo.work!, "c");
  for (const id of ["a", "b", "c"]) h.focus.release(bo.work!, id);
  receipt(h, bo.work!, "a", "exit 1: the build failed"); take(h, "bo");
  assert.deepEqual(jobs().map(job => !!job.taken), [true, false, false]);
  assert.equal(says(h, bo, "one failed, two to go"), true);
  h.focus.job(bo.work!, "b", "taken", "gone");                         // what the job watch says when no outcome can ever be delivered
  assert.equal(says(h, bo, "one to go"), true);
  receipt(h, bo.work!, "c"); take(h, "bo");
  assert.equal(says(h, bo, "done: one failed, and here is why"), false);
});

test("a job watch whose member's model cannot answer delivers nothing, and the delegation is not settled by what the member says next", async () => {
  const h = host(); begun(h); ask(h);
  const bo = take(h, "bo");
  h.focus.hold(bo.work!, "j");
  const watch = new JobWatch({ mergeMs: 1, box: () => undefined, log: () => {}, ready: async () => false, released: job => h.focus.release(job.work!, job.jobId), wake: async () => { throw new Error("not reached"); } } as never);
  const alive = setTimeout(() => {}, 2000);
  try { await (watch as unknown as { hold(job: unknown, note: string): Promise<void> }).hold({ jobId: "j", agentId: "bo", conversation: "main", work: bo.work }, "exit 0"); } finally { clearTimeout(alive); }
  assert.ok(jobs()[0]!.ended && !jobs()[0]!.receipt);
  assert.equal(says(h, bo, "nothing new"), true);
  assert.ok(h.focus.byId("m1")!.awaiting.includes("bo"));
});

test("a notice has a fate whatever becomes of its message: read and the process ends, never started, closed unread", () => {
  const notice = (h: ReturnType<typeof host>) => { h.bus.send({ fromId: "ada", toId: "bo", text: "for your information", work: h.focus.get("ada", "main")!, expectResult: false }); return h.inbox.pending().find(row => row.agentId === "bo")!; };
  const ends = () => delegations().map(item => item.settled?.why);
  { const h = host(); begun(h); const row = notice(h);                 // unread across a restart: it stands
    assert.equal(again(h).focus.valid(row.message.work!, "bo"), true); assert.deepEqual(ends(), [undefined]); }
  { const h = host(); begun(h); const row = notice(h); take(h, "bo");  // taken by a turn, then the process ends: that turn ended
    assert.equal(h.focus.valid(row.message.work!, "bo"), true);
    assert.equal(again(h).focus.valid(row.message.work!, "bo"), false); assert.deepEqual(ends(), ["interrupted"]); }
  { const h = host(); begun(h); const row = notice(h); const bo = take(h, "bo"); // its turn never started
    h.bus["settle"]({ id: "bo", profile: { name: "bo" } }, [bo], { drop: () => {}, consume: () => {} }, { how: "not_started", code: "no box" });
    assert.equal(h.focus.valid(row.message.work!, "bo"), false); assert.deepEqual(ends(), ["interrupted"]); }
  { const h = host(); begun(h); const row = notice(h);                 // closed unread, by whatever closes a waiting message as stale
    h.bus["resourceAllowed"] = () => false; h.bus.discardRevoked();
    assert.equal(h.inbox.isPending(row.seq), false); assert.equal(h.focus.valid(row.message.work!, "bo"), false); assert.deepEqual(ends(), ["interrupted"]); }
});

test("known only by its request: what is said is kept to be read; no standing comes of it, even when its member holds exactly one open delegation", () => {
  const h = host(); const s = begun(h); ask(h);
  const bo = take(h, "bo"), room = peerWorkConversation([bo], "main");
  h.focus.execution(bo.work!, "bo", room);
  assert.equal(delegations().filter(item => !item.settled).length, 1, "exactly one open, and it is bo's");
  assert.equal(h.focus.forId("bo", room, s.id), undefined);
  assert.equal(h.focus.returnTo("bo", room, s.id), undefined);
  assert.equal(h.bus.deliverSystem("bo", "something finished", room, s.id).how, "queued");
  const note = h.inbox.pending().find(row => row.agentId === "bo" && row.message.fromId === "system")!.message;
  assert.ok(note.work === undefined && note.noticeOf === s.id && note.toolScope?.length === 0, "kept under the request, nothing to act with");
  assert.equal(delegations().filter(item => !item.settled).length, 1, "and nothing was settled or claimed");
});

test("a card a member works under somebody's request keeps the delegation its turn was admitted on; a wake for the card stands on that one or on nothing", () => {
  const h = host(); const s = begun(h); ask(h);
  const bo = take(h, "bo"), room = peerWorkConversation([bo], "main");
  h.focus.execution(bo.work!, "bo", room);
  const card = (delegation?: string) => ({ id: "t1", assigneeId: "bo", conversation: room, progress: { active: { workId: s.id, ordinal: 1, admissionId: "a", ...(delegation ? { delegation } : {}) } } }) as never;
  assert.equal(delegationOfCard(card(bo.work!.delegation), s.id), bo.work!.delegation);
  assert.equal(delegationOfCard(card(bo.work!.delegation), "another request"), undefined);
  const stamp = liveWorkOf(h.focus, card(bo.work!.delegation), { get: () => undefined });
  assert.ok(stamp && h.focus.valid(stamp, "bo"));
  assert.equal(liveWorkOf(h.focus, card(), { get: () => undefined }), undefined, "no delegation on the card: none is looked for");
  answer(h, "bo", "ada", bo);
  assert.equal(liveWorkOf(h.focus, card(bo.work!.delegation), { get: () => undefined }), undefined, "given back: the card's wake stands on nothing");
});
