// PROTOTYPE (INV-3508). The state table the review of 83b7095b asked for: whose a result is, whether its reader may act,
// what is kept and handed over, and what may go on — at sending, at taking it from the queue, after a restart, and when the request is taken up again.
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

test("row 1 — asked on, and whoever asked still holds its own ask: the result is theirs to go on with, under that ask and no other", () => {
  const h = host(); begun(h); ask(h);
  const bo = take(h, "bo");
  h.bus.send({ fromId: "bo", toId: "cy", text: "the prices", work: bo.work! });
  const cy = take(h, "cy");
  assert.equal(delegations().find(d => d.to === "cy")!.parent, bo.work!.delegation, "written down when the ask was made");
  const back = answer(h, "cy", "bo", cy);
  assert.deepEqual(delegations().map(d => [d.to, d.settled?.why, d.settled?.ref]), [["bo", undefined, undefined], ["cy", "returned", back.message.id]]);
  assert.equal(back.message.work!.delegation, bo.work!.delegation, "the stamp names the reader's own ask");
  for (const at of [h, again(h)]) {                                  // now, and after a restart
    assert.ok(at.inbox.isPending(back.seq));
    const [got] = at.bus.drain("bo", "main");
    assert.equal(got?.id, back.message.id);
    assert.ok(got!.work && at.focus.valid(got!.work, "bo") && !at.focus.valid(got!.work, "cy"));
    assert.equal(at.focus.valid({ ...got!.work!, delegation: cy.work!.delegation }, "bo"), false, "not under the ask it made");
  }
});

test("row 2 — asked on, and whoever asked has already given its own answer: the result is kept and read, and starts nothing", () => {
  const h = host(); begun(h); ask(h);
  const bo = take(h, "bo");
  h.bus.send({ fromId: "bo", toId: "cy", text: "the prices", work: bo.work! });
  const cy = take(h, "cy");
  answer(h, "bo", "ada", bo);
  const back = answer(h, "cy", "bo", cy);
  assert.deepEqual(delegations().map(d => [d.to, d.settled?.why]), [["bo", "returned"], ["cy", "returned"]]);
  for (const at of [h, again(h)]) {
    assert.ok(at.inbox.isPending(back.seq), "kept");
    const [got] = at.bus.drain("bo", "main");
    assert.ok(readOnly(got) && got!.text.includes("the answer"), "read, with nothing to act with");
    assert.equal(at.focus.valid(back.message.work!, "bo"), false);
    assert.equal(at.bus.send({ fromId: "bo", toId: "dee", text: "one more", work: back.message.work! }).startsWith("Not sent"), true, "and nothing new is asked under it");
  }
  assert.deepEqual(delegations().map(d => [d.to, d.settled?.why]), [["bo", "returned"], ["cy", "returned"]], "nothing given back is open again");
});

test("row 3 — answered, then asked again: what still comes from the first ask is read, and the second ask is neither settled nor stood on", () => {
  const h = host(); const s = begun(h); ask(h);
  const first = take(h, "bo");
  answer(h, "bo", "ada", first);
  ask(h, "a second thing");
  const second = h.inbox.pending().find(row => row.agentId === "bo")!.message;
  assert.match(h.bus.send({ fromId: "bo", toId: "ada", text: "more on the first", work: first.work!, answering: [first.id] }), /^Recorded/);
  assert.deepEqual(delegations().map(d => [d.id === second.id, d.settled?.why]), [[false, "returned"], [true, undefined]], "the second is still owed");
  assert.equal(h.focus.valid(first.work!, "bo"), false);
  assert.equal(h.focus.forId("bo", "main", s.id), undefined, "known only by the request: no stamp");
  assert.equal(h.focus.forId("bo", "main", s.id, first.work!.delegation), undefined, "named by the first ask, which is settled: none either");
  assert.equal(again(h).focus.valid(second.work!, "bo"), true, "the second stands on itself");
});

test("row 4 — kept, then the request is answered: still read; taken up again, still read and still nothing to act with", () => {
  const h = host(); const s = begun(h); ask(h);
  const back = answer(h, "bo", "ada", take(h, "bo"));
  h.focus.settle(s, "answered");
  const g = again(h);
  assert.ok(g.inbox.isPending(back.seq));
  assert.ok(readOnly(g.bus["ready"]("ada", "main").map((m: InboundMessage) => g.bus["handed"]("ada", m))[0]));
  const next = g.focus.existing("ada", "main", s.id);
  assert.ok(next.generation > s.generation);
  const [got] = g.bus.drain("ada", "main");
  assert.ok(readOnly(got), "the request as it is now did not ask for it");
  assert.equal(g.focus.byId(s.id)!.awaiting.length, 0);
});

test("row 5 — a note that says which request and not which ask: read by a member who took part, traced and dropped for anyone else", () => {
  const h = host(); const s = begun(h); ask(h);
  const bo = take(h, "bo"), room = peerWorkConversation([bo], "main");
  h.focus.execution(bo.work!, "bo", room);
  assert.equal(h.bus.deliverSystem("bo", "a job finished", room, s.id).how, "queued");
  const note = h.inbox.pending().find(row => row.agentId === "bo" && row.message.fromId === "system")!.message;
  assert.ok(note.work === undefined && note.noticeOf === s.id && note.toolScope?.length === 0);
  assert.deepEqual(delegations().map(d => d.settled?.why), [undefined], "and it settles nothing");
  assert.equal(h.bus.deliverSystem("bo", "a job finished", room, s.id, undefined, undefined, undefined, { delegation: bo.work!.delegation }).how, "queued");
  const named = h.inbox.pending().filter(row => row.agentId === "bo" && row.message.fromId === "system").at(-1)!.message;
  assert.ok(named.work && h.focus.valid(named.work, "bo"), "named, it stands on that ask");
  assert.equal(h.bus.deliverSystem("zed", "a job finished", "main", s.id).how, "superseded");
  assert.equal((controlDb()!.prepare("SELECT state, why FROM inbox_rows WHERE agent = 'zed'").get() as { state: string }).state, "dropped");
});

test("row 6 — kept, then the request is stopped: closed with the stop, and not read back to life by a restart", () => {
  const h = host(); const s = begun(h); ask(h);
  const back = answer(h, "bo", "ada", take(h, "bo"));
  transaction(() => h.bus["closeStopped"](h.focus.cancel(s, "user", "stopped")));
  for (const at of [h, again(h)]) {
    assert.equal(at.inbox.isPending(back.seq), false);
    assert.deepEqual(at.bus.drain("ada", "main"), []);
  }
  assert.equal((controlDb()!.prepare("SELECT state FROM inbox_rows WHERE seq = ?").get(back.seq) as { state: string }).state, "dropped", "the row is still there to be looked at");
});

test("whatever a change is refused for, the request it looked at is let go: nothing done to 128 ended requests leaves them held", () => {
  const h = host(), stamps = [];
  for (let i = 0; i < 128; i += 1) { const c = "c" + i, s = h.focus.begin("ada", c, [{ ...person("p" + i), conversation: c }])!; stamps.push(s); h.focus.settle(s, "answered"); }
  const g = again(h);
  for (const s of stamps) {
    g.focus.settle(s, "answered"); g.focus.link(s, "ada", "bo"); g.focus.execution(s, "ada", s.conversation); g.focus.told(s, "ada", "x"); g.focus.hold(s, "job"); g.focus.release(s, "job");
    g.focus.settled({ request: s.id, delegations: ["nothing"], why: "returned" }, "ref");
  }
  assert.ok(g.focus.resident().requests <= 64, JSON.stringify(g.focus.resident()));
});

test("a hundred admissions for one agent are a hundred looks at the record; a retried one reads the whole queue once", () => {
  const h = host(); let one = 0, all = 0;
  const waiting = h.inbox.waiting.bind(h.inbox), waitingOf = h.inbox.waitingOf.bind(h.inbox);
  h.inbox.waiting = seq => { one += 1; return waiting(seq); }; h.inbox.waitingOf = agent => { all += 1; return waitingOf(agent); };
  for (let i = 0; i < 100; i += 1) h.bus.admit("ada", person("q" + i));
  assert.deepEqual([one, all], [100, 0]);
  assert.deepEqual((h.bus["pending"].get("ada") ?? []).map((row: { id: string }) => row.id), h.inbox.pending().map(row => row.message.id), "in the record's order");
  owed.length = 0;
  const set = h.bus["pending"].set.bind(h.bus["pending"]); let fail = true;
  h.bus["pending"].set = (key: string, value: never) => { if (fail) { fail = false; throw new Error("no room"); } return set(key, value); };
  h.bus.admit("ada", person("late"));
  const row = h.inbox.pending().at(-1)!, { principalId: _gone, ...rest } = row.message;
  h.inbox.revise(row.seq, "ada", rest as InboundMessage, row.at);
  assert.equal(settleOwed(), 0);
  assert.deepEqual([one, all], [101, 1]);
  const last = h.bus["pending"].get("ada")!.at(-1)! as InboundMessage;
  assert.ok(last.id === "late" && !("principalId" in last), "as the record has it now: a field taken out is out");
});
