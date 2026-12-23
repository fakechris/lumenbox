// PROTOTYPE (INV-3508). The three rules the review of f31332b0 asked for, tried from other sides: a member stands on one
// delegation, named; the queue is rebuilt from the record; reading and changing a request are two things.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentBus } from "../src/agents/bus.ts";
import { WorkAttention } from "../src/agents/work-attention.ts";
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

const askOf = (h: ReturnType<typeof host>, agent: string) => h.inbox.pending().filter(row => row.agentId === agent).at(-1)!;

test("a member asks someone on while its own ask is open; each stands on its own, and neither on the other's", () => {
  const h = host(); begun(h); ask(h);
  const bo = askOf(h, "bo"); h.inbox.start([bo.seq]);
  assert.match(h.bus.send({ fromId: "bo", toId: "cy", text: "the prices", work: bo.message.work! }), /^Recorded/);
  const cy = askOf(h, "cy").message.work!;
  assert.notEqual(cy.delegation, bo.message.work!.delegation);
  assert.deepEqual([h.focus.valid(cy, "cy"), h.focus.valid(cy, "bo"), h.focus.valid(bo.message.work!, "cy"), h.focus.valid({ ...cy, delegation: bo.message.work!.delegation }, "cy")], [true, false, false, false]);
  h.bus.send({ fromId: "bo", toId: "ada", text: "done", work: bo.message.work!, answering: [bo.message.id] });
  assert.deepEqual([h.focus.valid(bo.message.work!, "bo"), h.focus.valid(cy, "cy")], [false, true], "Bo gave its result back; what Bo asked of Cy is a delegation of its own and still stands");
  assert.doesNotMatch(h.bus.send({ fromId: "bo", toId: "dee", text: "more", work: bo.message.work! }), /^Recorded/);
  assert.equal(h.inbox.pending().filter(row => row.agentId === "dee").length, 0);
});
test("a request answered while an ask is unstarted: the ask closes in the same unit, or neither happens", () => {
  const h = host(), s = begun(h); ask(h);
  const bo = askOf(h, "bo");
  assert.throws(() => failingCommit(() => h.focus.settle(h.focus.get("ada", "main")!, "answered")), /FOREIGN KEY/i);
  assert.deepEqual([h.inbox.isPending(bo.seq), h.focus.byId("m1")?.status, h.focus.valid(bo.message.work!, "bo"), (h.bus["pending"].get("bo") ?? []).length], [true, "running", true, 1], "not committed: the request stands, and so does its ask, in the record and in the queue");
  h.focus.settle(h.focus.get("ada", "main")!, "answered");
  assert.deepEqual([h.inbox.isPending(bo.seq), h.focus.byId("m1")?.status, h.focus.valid(bo.message.work!, "bo"), (h.bus["pending"].get("bo") ?? []).length], [false, "answered", false, 0]);
  const g = h.build(), writes = stats.appends(); g.bus.recover();
  assert.equal(stats.appends(), writes, "a restart finds nothing left to close");
  assert.equal(s.id, "m1");
});
test("a result already kept stays when its request is answered; only asks nobody started on are closed", () => {
  const h = host(); begun(h); ask(h); ask(h, "the prices too");
  const [first, second] = h.inbox.pending().filter(row => row.agentId === "bo");
  h.inbox.start([first!.seq]);
  h.bus.send({ fromId: "bo", toId: "ada", text: "done", work: first!.message.work!, answering: [first!.message.id] });
  h.focus.settle(h.focus.get("ada", "main")!, "answered");
  const left = h.inbox.pending().map(row => [row.agentId, row.message.fromId]);
  assert.deepEqual(left, [["ada", "bo"]], "Bo's result is still there for Ada; the ask Bo never started is not");
  assert.equal(h.inbox.isPending(second!.seq), false);
});
test("the queue after any mix of failed publication, withdrawal and revision is the record: what waits, as it reads now, in its order", () => {
  const h = host(); owed.length = 0;
  const real = h.bus["pending"].set.bind(h.bus["pending"]); let fail = 2;
  h.bus["pending"].set = (key: string, value: never) => { if (fail-- > 0) throw new Error("no room"); return real(key, value); };
  for (const id of ["m1", "m2", "m3", "m4"]) h.bus.admit("ada", person(id));
  const rows = h.inbox.pending();
  h.inbox.drop(rows[1]!.seq, "withdrawn");
  h.inbox.revise(rows[2]!.seq, "ada", { ...rows[2]!.message, text: "revised" }, rows[2]!.at);
  assert.equal(settleOwed(), 0); settleOwed();
  const queue = (h.bus["pending"].get("ada") ?? []).map((row: { id: string; text: string }) => [row.id, row.text]);
  assert.deepEqual(queue, h.inbox.pending().map(row => [row.message.id, row.message.text]));
  assert.deepEqual(queue.map((row: string[]) => row[0]), ["m1", "m3", "m4"]);
  assert.equal(queue[1]![1], "revised");
});
test("a request read is frozen: writing to it throws; taken to be changed, the change is saved however much is read meanwhile", () => {
  const store = new Map(Array.from({ length: 300 }, (_, i) => ["r" + i, { id: "r" + i, status: "answered", note: "" }]));
  const rows = new WorkRecords<{ id: string; status: string; note: string }>(id => structuredClone(store.get(id)));
  const read = rows.read("r0")!;
  assert.throws(() => { read.note = "x"; }, TypeError);
  const mine = rows.get("r0")!;
  assert.notEqual(mine, read, "a working copy, not the read copy");
  for (let i = 1; i < 300; i += 1) { rows.read("r" + i); rows.read("missing" + i); }
  mine.note = "changed";
  assert.deepEqual(rows.changed().map(row => [row.id, row.note]), [["r0", "changed"]]);
  assert.ok(rows.cached <= 64 && rows.size === 1, `${rows.cached} read copies, ${rows.size} working`);
  assert.equal(rows.read("r0"), mine, "and a reader sees the working copy while there is one");
  rows.committed(() => false);
  assert.deepEqual([rows.size, rows.read("r0")?.note], [0, ""], "committed and let go; read again, it is what the store has");
});
test("on the real attention: a finished request changed after 200 other reads is saved, and memory stays bounded", () => {
  const h = host();
  for (let i = 0; i < 200; i += 1) h.focus.settle(h.focus.begin("ada", "c" + i, [{ ...person("x" + i), conversation: "c" + i }])!, "answered");
  const f = host(h.dir).focus;
  const again = f.existing("ada", "c0", "x0");
  for (let i = 1; i < 200; i += 1) { f.byId("x" + i); f.get("ada", "c" + i); f.valid(again, "ada"); }
  f.settle(again, "waiting", "still at it", "plan");
  const stored = JSON.parse((controlDb()!.prepare("SELECT record FROM work_rows WHERE id = 'x0'").get() as { record: string }).record);
  assert.deepEqual([stored.status, stored.generation], ["waiting", again.generation]);
  assert.ok(f.resident().requests <= 66, JSON.stringify(f.resident()));
});
