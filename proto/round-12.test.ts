// PROTOTYPE (INV-3508). What the round after the independent review of 8fcd874f adds to its eleven cases: the same rules, tried
// from the sides the review did not: what happens after memory has let go, and what a failed publication still owes.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentBus } from "../src/agents/bus.ts";
import { WorkAttention } from "../src/agents/work-attention.ts";
import type { InboundMessage } from "../src/agents/admitted-message.ts";
import { afterCommit, closeControlStore, controlDb, openControlStore, owed, settleOwed, stats, transaction } from "../src/host/control-store.ts";
import { WorkControl } from "../src/host/work-control.ts";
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

import { ControlStore } from './b2-store.ts';

test("a must-complete action that fails after the commit is owed and tried again; an observer that fails is counted and not owed", () => {
  host(); owed.length = 0;
  let tries = 0, seen = 0; const before = stats.publishErrors;
  transaction(() => {
    controlDb()!.exec("CREATE TABLE IF NOT EXISTS t (n INTEGER)");
    afterCommit(() => { throw new Error("an observer"); });
    afterCommit(() => { tries += 1; if (tries === 1) throw new Error("not yet"); }, true);
    afterCommit(() => { seen += 1; });
  });
  assert.deepEqual([tries, seen, owed.length, stats.publishErrors - before], [1, 1, 1, 2], "each ran once; only the one that has to happen is owed");
  assert.equal(settleOwed(), 0); assert.equal(tries, 2);
});
test("a queue that could not be told of a committed message is told on the retry, and a restart finds the message anyway", () => {
  const h = host(); owed.length = 0;
  const real = h.bus["pending"].set.bind(h.bus["pending"]); let fail = true;
  h.bus["pending"].set = (key: string, value: never) => { if (fail) { fail = false; throw new Error("no room"); } return real(key, value); };
  h.bus.admit("ada", person("m7"));
  assert.equal(h.inbox.pending().filter(row => row.message.id === "m7").length, 1, "the message is kept");
  assert.equal(owed.length, 1, "and the queue is owed it");
  const g = h.build();
  assert.equal(g.inbox.pending().filter(row => row.message.id === "m7").length, 1, "a restart reads it from the row");
  assert.equal(settleOwed(), 0);
  assert.equal((h.bus["pending"].get("ada") ?? []).filter((row: { id: string }) => row.id === "m7").length, 1, "the retry tells the queue once");
});
test("a conversation whose finished request left memory: a failed unit of work on it leaves store, focus and generation as they were", () => {
  const h = host(), s = begun(h);
  h.focus.settle(s, "answered");
  assert.equal(h.focus.resident().requests, 0, "nothing of it is held");
  assert.throws(() => transaction(() => { h.focus.begin("ada", "main", [{ ...person("m2"), workRelation: "new", steerable: false }]); throw new Error("after the begin"); }), /after the begin/);
  assert.deepEqual(h.focus.resident(), { requests: 1, conversations: 0, stops: 0, stoppedInputs: 0 }, "no working copy is left of what the failed unit touched; one read copy of the finished request is, in the cache");
  assert.equal(controlDb()!.prepare("SELECT count(*) AS n FROM work_rows").get()!.n, 1);
  assert.deepEqual({ ...controlDb()!.prepare("SELECT focus, generation FROM conversation_rows WHERE owner = 'ada'").get() }, { focus: "m1", generation: 1 });
  const next = h.focus.begin("ada", "main", [{ ...person("m2"), workRelation: "new", steerable: false }])!;
  assert.equal(next.generation, 2, "tried again, it is the conversation's next generation");
  assert.equal(h.focus.valid(next, "ada"), true);
});
test("a stopped message that comes again after a restart is still stopped, found by its id among many", () => {
  const h = host(), s = begun(h);
  h.focus.cancel(s, "user", "the person stopped it");
  const db = controlDb()!, put = db.prepare("INSERT INTO work_stops (id, record) VALUES (?, ?)"), input = db.prepare("INSERT INTO stop_inputs (message, stop) VALUES (?, ?)");
  db.exec("BEGIN"); for (let i = 0; i < 5000; i += 1) { put.run(`s${i}`, JSON.stringify({ id: `s${i}`, owner: "cy", conversation: "main", generation: 1, epoch: 0, by: "user", reason: "x", at: "2026-12-22T00:00:00.000Z", participants: ["cy"], sourceMessages: [`s${i}`], resources: [] })); input.run(`s${i}`, `s${i}`); } db.exec("COMMIT");
  const g = h.build();
  assert.equal(g.focus.resident().stops, 0, "no stop is loaded at start");
  assert.equal(g.focus.eligible("ada", "main", person("m1")), false, "the stopped message starts nothing");
  assert.equal(g.focus.cancelled("m1")?.by, "user");
  assert.equal(g.focus.cancelled("s4999")?.id, "s4999");
  assert.equal(g.focus.cancelled("never"), undefined);
  assert.equal(g.focus.valid(s, "ada"), false);
  assert.ok(g.focus.resident().stops <= 2, "only the ones asked for are held");
});
test("a store from before conversations were kept: nothing is in focus until somebody takes it up", () => {
  const h = host(), s = begun(h);
  h.focus.settle(s, "waiting", "waiting for related work", "dependency");
  controlDb()!.exec("DELETE FROM conversation_rows"); openControlRows();
  const g = h.build();
  assert.equal(g.focus.get("ada", "main"), undefined, "no focus is made up from what is open");
  assert.equal(g.focus.valid(s, "ada"), false);
  const again = g.focus.existing("ada", "main", "m1");
  assert.equal(g.focus.valid(again, "ada"), true, "taken up by its id, it runs");
  assert.ok(again.generation > s.generation);
});

test("a stop closes what waits for the request in the same unit: both when it commits, neither when it does not", () => {
  const h = host(), s = begun(h);
  h.bus.send({ fromId: "ada", toId: "bo", text: "the quotes", work: s });
  const queued = () => [h.inbox.pending().length, (h.bus["pending"].get("bo") ?? []).length];
  assert.deepEqual(queued(), [1, 1]);
  assert.throws(() => failingCommit(() => h.bus.closeStopped(h.focus.cancel(s, "user", "stop"))), /FOREIGN KEY/i);
  assert.deepEqual([...queued(), h.focus.cancelled("m1"), h.focus.valid(s, "ada")], [1, 1, undefined, true], "not committed: the request stands, its ask still waits, the queue still has it");
  transaction(() => h.bus.closeStopped(h.focus.cancel(s, "user", "stop")));
  assert.deepEqual([...queued(), h.focus.cancelled("m1")?.by, h.focus.valid(s, "ada")], [0, 0, "user", false]);
  const g = h.build(), writes = stats.appends();
  g.bus.recover();
  assert.equal(stats.appends(), writes, "a restart finds nothing left to close");
});
test("recovery works through more unfinished stops than one page, with none in memory, and finishes each once", async () => {
  const h = host();
  for (let i = 0; i < 120; i += 1) h.focus.cancel(h.focus.begin("ada", "c" + i, [{ ...person("x" + i), conversation: "c" + i }])!, "user", "stop", [{ kind: "message", id: "r" + i, state: "unconfirmed" }] as never);
  const g = host(h.dir); let calls = 0;
  assert.equal(g.focus.resident().stops, 0);
  const control = new WorkControl({ host: { bus: g.bus }, native: { cancel: () => calls++ }, questions: { cancelWork: () => {} } } as never);
  await control.recover(); assert.equal(calls, 120);
  await control.recover(); assert.equal(calls, 120, "nothing is unfinished the second time");
  assert.ok(g.focus.resident().stops <= 64, "and the stops it read are not all held");
});
test("reading history, hits and misses alike, holds no more than the limit, and a request read long ago reads the same again", () => {
  const h = host();
  for (let i = 0; i < 400; i += 1) h.focus.settle(h.focus.begin("ada", "c" + i, [{ ...person("m" + i), conversation: "c" + i }])!, "answered");
  const f = host(h.dir).focus;
  for (let round = 0; round < 3; round += 1) for (let i = 0; i < 400; i += 1) { assert.equal(f.byId("m" + i)?.status, "answered"); f.get("ada", "c" + i); f.byId("never" + i); f.cancelled("never" + i); f.get("ada", "none" + i); }
  const held = f.resident();
  assert.ok(held.requests <= 65 && held.conversations <= 65 && held.stops <= 64, JSON.stringify(held));
  assert.equal(f.byId("m0")?.generation, 1);
});
test("a set-aside request taken up again, and an answered one taken up again: the work is the same, what the old generation could do is over", () => {
  const h = host(), a = begun(h);
  h.focus.settle(a, "waiting", "set aside", "focus");
  const b = h.focus.begin("ada", "main", [{ ...person("m2"), workRelation: "new", steerable: false }])!;
  h.focus.settle(b, "answered");
  const again = h.focus.existing("ada", "main", "m1");
  assert.deepEqual([again.id, again.generation > b.generation, h.focus.valid(again, "ada"), h.focus.valid(a, "ada"), h.focus.valid(b, "ada")], ["m1", true, true, false, false]);
  h.focus.settle(again, "answered");
  const third = host(h.dir).focus.existing("ada", "main", "m1");
  assert.ok(third.generation > again.generation);
  const cold = host(h.dir).focus;
  assert.deepEqual([cold.valid(third, "ada"), cold.valid(again, "ada")], [true, false], "and a restart keeps it so");
});
test("a member asked before the request was answered keeps the standing of that ask only while it is open", () => {
  const h = host(), s = begun(h);
  h.bus.send({ fromId: "ada", toId: "bo", text: "the quotes", work: s });
  const asked = h.inbox.pending().find(row => row.agentId === "bo")!.message.work!;
  assert.deepEqual([h.focus.valid(asked, "bo"), h.focus.valid(s, "bo")], [true, false], "Bo stands on the ask, by the stamp that names it, and not on the owner's");
  h.focus.settle(h.focus.get("ada", "main")!, "answered");
  const again = h.focus.existing("ada", "main", "m1");
  assert.equal(h.focus.valid(asked, "bo"), false, "the request ended, and the ask with it");
  assert.equal(h.focus.valid({ ...again, delegation: asked.delegation }, "bo"), false, "taking the request up again does not bring the ask back");
  h.bus.send({ fromId: "ada", toId: "bo", text: "something else", work: again });
  const second = h.inbox.pending().find(row => row.agentId === "bo")!.message.work!;
  assert.deepEqual([h.focus.valid(second, "bo"), h.focus.valid(asked, "bo")], [true, false], "asked again, Bo stands on the new ask; the old stamp is still an old stamp");
});
