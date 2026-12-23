// PROTOTYPE (INV-3508). The real bus and work attention on rows: what is left in the store, in memory, in the queue and in
// the events when an operation fails at each of four places — a write, the COMMIT, after the COMMIT, part way through saying so.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentBus } from "../src/agents/bus.ts";
import { WorkAttention } from "../src/agents/work-attention.ts";
import type { InboundMessage } from "../src/agents/admitted-message.ts";
import { afterCommit, closeControlStore, controlDb, failAfterWrites, openControlStore, stats, transaction } from "../src/host/control-store.ts";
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

test("an ask whose COMMIT fails: no event, nothing owed, memory as before, and it can be sent again", () => {
  const h = host(); begun(h);
  assert.throws(() => failingCommit(() => ask(h)), /FOREIGN KEY/i);
  unchanged(h, "after the failed commit");
  h.focus.settle(h.focus.get("ada", "main")!, "running", "still working");            // a later, ordinary save writes nothing of the failed ask back
  unchanged(h, "after the next save");
  retried(h, "after the failed commit");
});
for (const n of [1, 2, 3]) test(`an ask that fails at its write ${n}: the same`, () => {
  const h = host(); begun(h);
  failAfterWrites(stats.appends() + n);
  assert.throws(() => ask(h));
  failAfterWrites(0);
  unchanged(h, `after write ${n} failed`);
  retried(h, `after write ${n} failed`);
});
test("saying so fails part way after the COMMIT: the ask stands, the rest is still said, and a restart agrees", () => {
  const h = host(); begun(h);
  const said: string[] = [];
  const out = transaction(() => { afterCommit(() => { throw new Error("a listener broke"); }); const sent = ask(h); afterCommit(() => said.push("after the bus")); return sent; });
  assert.match(out, /^Recorded/);
  assert.deepEqual(said, ["after the bus"]);
  assert.deepEqual(h.events.filter(type => type === "message_sent"), ["message_sent"]);
  assert.equal(stats.publishErrors, 1);
  assert.deepEqual(stored().delegations, ["bo:open"]);
});
test("a stop that is rolled back and tried again is recorded", () => {
  const h = host(), stamp = begun(h);
  assert.throws(() => transaction(() => { h.focus.cancel(h.focus.get("ada", "main")!, "user", "the person stopped it"); throw new Error("something after the stop failed"); }));
  assert.equal(h.focus.cancelled(stamp.id), undefined, "the stop did not happen");
  assert.equal(shape(h.focus).status, "running");
  h.focus.cancel(h.focus.get("ada", "main")!, "user", "the person stopped it");
  const again = h.build().focus;
  assert.ok(again.cancelled(stamp.id), "a restart finds the stop");
  assert.equal(again.byId("m1")!.status, "cancelled");
});
test("a result that is queued again is still the result its delegation was settled by", () => {
  const h = host(); begun(h); ask(h);
  const asked = h.inbox.pending().find(row => row.agentId === "bo")!;
  h.bus.send({ fromId: "bo", toId: "ada", text: "quotes are in", work: asked.message.work!, answering: [asked.message.id] });
  const result = h.inbox.pending().find(row => row.agentId === "ada" && row.message.fromId === "bo")!;
  const again = h.inbox.admit("ada", result.message)!; h.inbox.drop(result.seq, "requeued", again);
  const settled = h.build().focus.byId("m1")!.delegations![0]!.settled!;
  assert.equal(settled.ref, result.message.id);
  assert.equal(h.inbox.pending().filter(row => row.message.id === settled.ref).length, 1);
});
