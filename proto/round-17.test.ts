// PROTOTYPE (INV-3508). After the review of bb825efa: a turn taking a message is one commit — the row, the job outcome it
// carries and the delegation it is are the turn's together or not at all; one turn runs under one delegation; a fact about a
// job is believed only under the delegation that started it; a restart asks what became of the turn that had taken a notice.import test from "node:test";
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

import { TurnCustody } from "../src/agents/turn-custody.ts";

const notice = (h: ReturnType<typeof host>, text = "note") => h.bus.send({ fromId: "ada", toId: "bo", work: h.focus.get("ada", "main")!, expectResult: false, text });
const record = () => JSON.parse((controlDb()!.prepare("SELECT record FROM work_rows WHERE id = 'm1'").get() as { record: string }).record) as { delegations: { id: string; to: string; reading?: true; turn?: string; awaited?: false; settled?: { why: string } }[]; jobs?: { id: string; delegation: string; receipt?: string; taken?: string; turn?: string }[]; strays?: { job: string; why: string; delegation?: string }[] };
const row = (id: string) => ({ ...controlDb()!.prepare("SELECT state, turn FROM inbox_rows WHERE message_id = ? ORDER BY seq DESC").get(id) as { state: string; turn: string | null } });
const settle = (h: ReturnType<typeof host>, rows: InboundMessage[], custody: TurnCustody, outcome: object) => (h.bus as unknown as { settle(...args: unknown[]): void }).settle({ id: "bo", profile: { name: "bo" } }, rows, custody, outcome);
/** bo has taken ada's ask and started job `j` under it; the job has ended and what came of it is kept for bo. */
function withOutcome(h: ReturnType<typeof host>) {
  begun(h); ask(h); const bo = take(h, "bo");
  h.focus.hold(bo.work!, "j"); h.focus.release(bo.work!, "j"); receipt(h, bo.work!, "j");
  return bo;
}

test("choosing a message for a turn writes nothing; the start is one commit that makes the row, the job outcome and the notice the turn's", () => {
  const h = host(), bo = withOutcome(h);
  // Chosen, and nothing about it has changed in the store.
  const rows = h.bus.drain("bo", "main");
  assert.equal(rows.length, 1); assert.ok(rows[0]!.jobBatch);
  assert.equal(row(rows[0]!.id).state, "pending"); assert.equal(jobs()[0]!.taken, undefined);
  // The commit that would start it fails: the three are as they were, in the store and in memory.
  assert.throws(() => failingCommit(() => new TurnCustody(h.inbox, rows, () => "t1").consume()));
  assert.equal(row(rows[0]!.id).state, "pending"); assert.equal(jobs()[0]!.taken, undefined);
  assert.equal(says(h, bo, "still running it"), true, "what bo says meanwhile is how far it has got");
  // It goes through: one commit, three facts, all naming the turn.
  const commits = stats.commits; new TurnCustody(h.inbox, rows, () => "t1").consume();
  assert.equal(stats.commits - commits, 1);
  assert.deepEqual(row(rows[0]!.id), { state: "started", turn: "t1" });
  assert.deepEqual([jobs()[0]!.taken, (jobs()[0] as { turn?: string }).turn], [rows[0]!.id, "t1"]);
  assert.deepEqual(h.inbox.takenBy("t1"), [rows[0]!.id], "what a turn took is found by the turn");
  assert.equal(says(h, bo, "done"), false, "bo's answer, after it took the outcome, settles its delegation");
  // A notice is read the same way.
  notice(h); const next = h.bus.drain("bo", "main");
  assert.equal(next.length, 1); assert.equal(next[0]!.work?.delegation, next[0]!.id);
  assert.equal(record().delegations.find(d => d.id === next[0]!.id)!.reading, undefined);
  new TurnCustody(h.inbox, next, () => "t2").consume();
  assert.deepEqual([record().delegations.find(d => d.id === next[0]!.id)!.reading, record().delegations.find(d => d.id === next[0]!.id)!.turn], [true, "t2"]);
});

test("a turn that did not start, or is put back to start again, leaves the outcome untaken and the notice unread", () => {
  for (const how of ["not_started", "preempted", "restart"] as const) {
    let h = host(); const bo = withOutcome(h);
    const rows = h.bus.drain("bo", "main"), custody = new TurnCustody(h.inbox, rows, () => "t1");
    if (how === "preempted") custody.consume();                         // taken, then interrupted for a person and queued again
    if (how === "restart") h = again(h); else settle(h, rows, custody, how === "not_started" ? { how, code: "no box" } : { how });
    assert.equal(jobs()[0]!.taken, undefined, `${how}: nothing has taken the outcome`);
    assert.equal(says(h, bo, "still running it"), true, `${how}: bo's delegation stands`);
    if (how === "not_started") continue;                                // dropped: there is nothing left to read
    const [once] = h.bus.drain("bo", "main"); assert.ok(once?.jobBatch, `${how}: the outcome is still there to be read`);
    h.inbox.start([once!.admission], "t2");
    assert.equal(says(h, bo, "done"), false, `${how}: read by a turn that started, bo's answer settles`);
  }
  for (const how of ["not_started", "preempted", "restart"] as const) {
    let h = host(); begun(h); notice(h);
    const rows = h.bus.drain("bo", "main"), custody = new TurnCustody(h.inbox, rows, () => "t1"), stamp = rows[0]!.work!;
    if (how === "preempted") { h.focus.turnOpen("t1"); custody.consume(); assert.equal(h.focus.valid(stamp, "bo"), true); }
    if (how === "restart") h = again(h); else { settle(h, rows, custody, how === "not_started" ? { how, code: "no box" } : { how }); h.focus.turnOver("t1", undefined, "m1", how === "preempted" ? "again" : "interrupted"); }
    const d = record().delegations.find(item => item.id === rows[0]!.id)!;
    if (how === "not_started") { assert.equal(d.settled?.why, "interrupted", "its message was dropped unread: it ends, and says so"); continue; }
    assert.deepEqual([d.settled, d.reading, d.turn], [undefined, undefined, undefined], `${how}: open and unread`);
    assert.equal(h.focus.valid(stamp, "bo"), true, `${how}: still bo's to act on when a turn does read it`);
  }
});

test("messages of two delegations to one member are two turns, each under its own", () => {
  for (const order of [["notice", "notice"], ["ask", "notice"], ["notice", "ask"], ["ask", "ask"]] as const) {
    const h = host(); begun(h);
    for (const [i, kind] of order.entries()) if (kind === "ask") ask(h, `ask ${i}`); else notice(h, `note ${i}`);
    const kept = h.inbox.pending().filter(item => item.agentId === "bo").map(item => item.message);
    assert.equal(new Set(kept.map(m => m.work!.delegation)).size, 2);
    for (const [i, original] of kept.entries()) {
      const rows = h.bus.drain("bo", "main");
      assert.deepEqual(rows.map(m => [m.id, m.work?.delegation]), [[original.id, original.id]], `${order}: turn ${i + 1} is handed one message under its own delegation`);
      h.focus.turnOpen(`t${i}`); new TurnCustody(h.inbox, rows, () => `t${i}`).consume();
      assert.equal(h.focus.valid(rows[0]!.work!, "bo"), true);
      settle(h, rows, new TurnCustody(undefined, rows), { how: "completed" }); h.focus.turnOver(`t${i}`, undefined, "m1", "returned");
      // What the turn's end means is each delegation's own: a notice ends with it, an ask stands until it is answered.
      assert.equal(h.focus.valid(original.work!, "bo"), order[i] === "ask", `${order}: after turn ${i + 1}`);
      for (const later of kept.slice(i + 1)) assert.equal(record().delegations.find(d => d.id === later.id)!.settled, undefined, `${order}: the one not read yet is untouched`);
    }
    assert.deepEqual(h.bus.drain("bo", "main"), []);
  }
});

test("a fact about a job counts only under the delegation that started it and for the message kept as its outcome; anything else is kept as a stray", () => {
  const h = host(); begun(h); ask(h); const first = take(h, "bo");
  h.focus.hold(first.work!, "j"); h.focus.release(first.work!, "j");
  ask(h, "another thing"); const second = take(h, "bo");
  assert.notEqual(second.work!.delegation, first.work!.delegation);
  // The outcome arrives under the other delegation, and its turn takes it: the job's own record does not move.
  receipt(h, second.work!, "j"); take(h, "bo");
  assert.deepEqual([jobs()[0]!.receipt, jobs()[0]!.taken], [undefined, undefined]);
  assert.deepEqual(record().strays!.map(s => [s.job, s.why, s.delegation]), [["j", "delegation", second.work!.delegation], ["j", "delegation", second.work!.delegation]], "kept to be read: the receipt and the taking that did not match");
  assert.equal(says(h, first, "still running it"), true, "the first delegation is not fulfilled by it");
  assert.equal(says(h, second, "the other thing is done"), false, "and the second, which started nothing, is answered as usual");
  // Under its own delegation, a taking of some other message is not a taking of its outcome either.
  receipt(h, first.work!, "j"); const kept = jobs()[0]!.receipt!;
  h.focus.job(first.work!, "j", "taken", "some-other-message");
  assert.equal(jobs()[0]!.taken, undefined); assert.equal(record().strays!.at(-1)!.why, "receipt");
  const [m] = h.bus.drain("bo", "main"); assert.equal(m!.id, kept); h.inbox.start([m!.admission], "t9");
  assert.equal(jobs()[0]!.taken, kept);
  assert.equal(says(h, first, "done"), false);
});

test("after a restart a notice follows the turn that had taken it: none between, standing again if that turn goes on, interrupted if it does not", () => {
  const taken = (named: boolean) => { const h = host(); begun(h); notice(h); const [m] = h.bus.drain("bo", "main"); h.focus.turnOpen("t1"); h.inbox.start([m!.admission], named ? "t1" : undefined); assert.equal(h.focus.valid(m!.work!, "bo"), true); return { h, m: m! }; };
  const fate = (id: string) => record().delegations.find(d => d.id === id)!;
  { // Taken by a turn nobody named: it cannot be found again, so it ended with the process.
    const { h, m } = taken(false), g = again(h);
    assert.equal(fate(m.id).settled?.why, "interrupted"); assert.equal(g.focus.valid(m.work!, "bo"), false);
  }
  { // Its turn is not resumed.
    const { h, m } = taken(true), g = again(h);
    assert.equal(fate(m.id).settled, undefined, "not decided by the restart itself");
    assert.equal(g.focus.valid(m.work!, "bo"), false, "and nobody stands on it meanwhile");
    assert.equal(g.focus.unresumed(() => false), 1);
    assert.equal(fate(m.id).settled?.why, "interrupted"); assert.equal(g.focus.unresumed(() => false), 0);
  }
  for (const continues of [true, false]) { // Its turn goes on — in place under the same id, or as a new turn that resumes it.
    const { h, m } = taken(true), g = again(h), id = continues ? "t1" : "t2";
    assert.equal(g.focus.unresumed(turn => turn === "t1"), 0, "a turn the host is about to resume is alive");
    const seq = g.inbox.admit("bo", { id: "resume-1", admissionKind: "host", fromId: "user", fromName: "user", text: "go on", priority: false, receivedAt: new Date().toISOString(), conversation: "main", synthetic: true, steerable: false,
      resumeOf: { id: "t1", attempt: 2, workId: "m1", delegation: m.id, ...(continues ? { continues: true as const } : {}) } } as never);
    g.focus.turnOpen(id, "t1"); g.inbox.start([seq], id);
    assert.equal(fate(m.id).turn, id, "what the interrupted turn had taken is the resuming turn's, written with its start");
    assert.ok(g.focus.forId("bo", peerWorkConversation([{ fromId: "ada", work: m.work } as InboundMessage], "main"), "m1", m.id) ?? g.focus.valid(m.work!, "bo"), "the resumed turn stands on the delegation written on it");
    assert.equal(g.focus.valid(m.work!, "bo"), true);
    g.focus.turnOver(id, "t1", "m1", "returned");
    assert.equal(fate(m.id).settled?.why, "returned", "and it ends when that turn does");
    assert.equal(g.focus.valid(m.work!, "bo"), false);
  }
});
