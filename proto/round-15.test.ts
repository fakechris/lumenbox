// PROTOTYPE (INV-3508). The two rulings after the review of a9c7fb55, and that what may start work again later is written
// down with the delegation it stood on.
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


import { PendingWork } from "../src/host/pending-work.ts";

test("a message that asks for nothing back is a delegation of its own: its reader may act, nobody waits, and it ends with the turn that read it", () => {
  const h = host(); const s = begun(h);
  assert.match(h.bus.send({ fromId: "ada", toId: "bo", text: "for your information", work: h.focus.get("ada", "main")!, expectResult: false }), /^Recorded/);
  const note = h.inbox.pending().find(row => row.agentId === "bo")!.message;
  assert.equal(note.work!.delegation, note.id, "named by the message");
  assert.deepEqual(delegations().map(d => [d.to, (d as { awaited?: boolean }).awaited, d.settled?.why]), [["bo", false, undefined]]);
  assert.deepEqual(h.focus.byId(s.id)!.awaiting, [], "whoever sent it is not kept waiting");
  assert.equal(again(h).focus.valid(note.work!, "bo"), true, "and it stands after a restart");
  const bo = take(h, "bo");
  assert.match(h.bus.send({ fromId: "bo", toId: "ada", text: "noted, and here is something", work: bo.work!, expectResult: false }), /^Recorded/);
  assert.equal(h.focus.valid(bo.work!, "bo"), true, "a reply of its own does not end it");
  h.bus["endNotices"]([bo], "returned");
  assert.equal(h.focus.valid(bo.work!, "bo"), false, "the turn that read it is over");
  assert.deepEqual(delegations().map(d => d.settled?.why), ["returned"]);
});

test("a message that asks for nothing back, not yet read when its request ends or is stopped, is closed with it", () => {
  for (const end of ["answered", "stopped"]) {
    const h = host(); const s = begun(h);
    h.bus.send({ fromId: "ada", toId: "bo", text: "for your information", work: h.focus.get("ada", "main")!, expectResult: false });
    const row = h.inbox.pending().find(item => item.agentId === "bo")!;
    if (end === "answered") h.focus.settle(s, "answered"); else transaction(() => h.bus["closeStopped"](h.focus.cancel(s, "user", "stopped")));
    for (const at of [h, again(h)]) { assert.equal(at.inbox.isPending(row.seq), false, end); assert.equal(at.focus.valid(row.message.work!, "bo"), false, end); assert.deepEqual(at.bus.drain("bo", "main"), [], end); }
  }
});

test("while something a delegation started is running, what its member says is progress; its answer is what it says after that has ended", () => {
  const h = host(); const s = begun(h); ask(h);
  const bo = take(h, "bo");
  h.focus.hold(bo.work!, "job-1");
  const first = answer(h, "bo", "ada", bo, "still building");
  assert.deepEqual([first.message.settles?.delegations, first.message.progress?.delegations], [[], [bo.id]]);
  assert.deepEqual(delegations().map(d => d.settled?.why), [undefined], "nothing is settled by it");
  assert.equal(h.focus.valid(bo.work!, "bo"), true);
  assert.ok(h.focus.byId(s.id)!.awaiting.includes("bo"), "the request still waits for bo");
  h.focus.release(bo.work!, "job-1");
  assert.deepEqual(delegations().map(d => d.settled?.why), [undefined], "the job ending settles nothing either: its member has not said what came of it");
  // Ended is not known: until what came of it has been kept for bo and bo's turn has taken it, bo still only reports.
  assert.match(h.bus.send({ fromId: "bo", toId: "ada", text: "it stopped, I have not seen the outcome", work: bo.work!, answering: [bo.id] }), /^Recorded/);
  assert.deepEqual(delegations().map(d => d.settled?.why), [undefined]);
  h.bus.sendFromUser("bo", "exit 0", { conversation: "main", work: bo.work!, execution: { kind: "derived", source: "job", id: s.id }, steerable: false, lane: "background", synthetic: true, origin: "host:jobs", jobBatch: { work: bo.work!, receipts: [{ jobId: "job-1", note: "exit 0" }] } } as never);
  take(h, "bo");
  // The turn the job's outcome opens read no ask; what it sends back answers the delegation its stamp names.
  assert.match(h.bus.send({ fromId: "bo", toId: "ada", text: "built and verified", work: bo.work!, answering: ["the-job-note"] }), /^Recorded/);
  const last = h.inbox.pending().filter(row => row.agentId === "ada").at(-1)!;
  assert.deepEqual([last.message.settles?.delegations, last.message.progress], [[bo.id], undefined]);
  assert.deepEqual(delegations().map(d => [d.settled?.why, d.settled?.ref]), [["returned", last.message.id]]);
  assert.equal(h.focus.valid(bo.work!, "bo"), false);
});

test("an answer to asks made under two delegations goes back once for each, and each stands on its own", () => {
  const h = host(); begun(h); ask(h); const b1 = take(h, "bo"); ask(h, "second"); const b2 = take(h, "bo");
  const asks = [b1, b2].map((b, i) => { h.bus.send({ fromId: "bo", toId: "cy", work: b.work!, text: "sub " + i }); return take(h, "cy"); });
  h.bus.send({ fromId: "cy", toId: "bo", work: asks[0]!.work!, text: "both", answering: asks.map(a => a.id) });
  const rows = h.inbox.pending().filter(row => row.agentId === "bo" && row.message.fromId === "cy");
  assert.deepEqual(rows.map(row => [row.message.settles!.delegations, row.message.work!.delegation]), [[[asks[0]!.id], b1.work!.delegation], [[asks[1]!.id], b2.work!.delegation]]);
  answer(h, "bo", "ada", b1);                                      // the first is given back: only what answers it is read without standing
  assert.deepEqual(rows.map(row => h.focus.readOnly(row.message, "bo")), [true, false]);
});

test("what may start work again later is written down with the delegation it stood on, and found again by that name only", () => {
  const h = host(); const s = begun(h); ask(h);
  const bo = take(h, "bo"), room = peerWorkConversation([bo], "main");
  h.focus.execution(bo.work!, "bo", room);
  const ledger = new PendingWork(join(h.dir, "pending.jsonl"));
  const scope = { lineage: { id: "x", participants: [], work: bo.work! } };
  ledger.prepare({ kind: "pause", agentId: "bo", workId: s.id, parent: room, child: "by scope", brief: "b", data: { scope } });
  ledger.prepare({ kind: "reminder", agentId: "bo", workId: s.id, parent: room, child: "by stamp", brief: "b", data: { work: bo.work! } });
  ledger.prepare({ kind: "command", agentId: "bo", workId: s.id, delegation: bo.work!.delegation, parent: room, child: "given", brief: "b" });
  ledger.prepare({ kind: "command", agentId: "bo", workId: "another", parent: room, child: "other work", brief: "b", data: { work: bo.work! } });
  const open = new PendingWork(join(h.dir, "pending.jsonl")).open();
  assert.deepEqual(open.map(row => [row.child, row.delegation === bo.work!.delegation]), [["by scope", true], ["by stamp", true], ["given", true], ["other work", false]]);
  const g = again(h);
  assert.ok(g.focus.returnTo("bo", room, s.id, open[0]!.delegation), "with the name: the stamp");
  assert.equal(g.focus.returnTo("bo", room, s.id), undefined, "without it: none");
});
