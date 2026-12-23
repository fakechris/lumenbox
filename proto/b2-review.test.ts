// PROTOTYPE (INV-3508). The review's counter-examples against the B2 store, as tests.
import test from "node:test";
import assert from "node:assert/strict";
import { ControlStore } from "./b2-store.ts";

const open = () => { const s = new ControlStore(":memory:"); s.person("ada", "main", "m1", "p", "Collect the quotes"); return s; };
const status = (s: ControlStore, id = "m1") => (s.db.prepare("SELECT status FROM requests WHERE id = ?").get(id) as { status: string }).status;
const rows = (s: ControlStore) => Number((s.db.prepare("SELECT count(*) AS n FROM inbox").get() as { n: number }).n);

test("a stopped request is not turned into a finished one by a late finish", () => {
  const s = open(); s.ask("m1", "ada", "bo", "d1", "the quotes"); s.stop("m1");
  assert.deepEqual(s.finish("m1"), []);
  assert.equal(status(s), "cancelled");
});
test("a late result is kept once, however often it is sent", () => {
  const s = open(); s.ask("m1", "ada", "bo", "d1", "the quotes"); s.stop("m1");
  const first = s.answer("d1", "bo", "x1", "quotes are in"), before = rows(s), second = s.answer("d1", "bo", "x1", "quotes are in");
  assert.equal(first.how, "notice"); assert.equal(second.how, "duplicate"); assert.equal(second.seq, first.seq); assert.equal(rows(s), before);
});
test("a message replayed after its request was archived starts nothing", () => {
  const s = open(); s.stop("m1");
  assert.equal(s.archive(Date.now() + 1, 10), 1);
  const again = s.person("ada", "main", "m1", "p", "Collect the quotes");
  assert.equal(again.duplicate, true); assert.deepEqual(again.publish, []); assert.equal(status(s), "cancelled");
});
test("a result replayed after its request was archived is not kept again", () => {
  const s = open(); s.ask("m1", "ada", "bo", "d1", "the quotes"); const kept = s.answer("d1", "bo", "x1", "in"); s.start([kept.seq]); s.finish("m1");
  s.archive(Date.now() + 1, 10);
  assert.equal(s.answer("d1", "bo", "x1", "in").how, "duplicate");
});
test("a colleague who has handed the result back can no longer ask others under that request", () => {
  const s = open(); s.ask("m1", "ada", "bo", "d1", "the quotes");
  s.ask("m1", "bo", "cy", "d2", "help me");                                   // while bo's own delegation is open: allowed
  s.answer("d1", "bo", "x1", "quotes are in");
  assert.throws(() => s.ask("m1", "bo", "dee", "d3", "one more"), /not part of this request/);
  assert.throws(() => s.ask("m1", "mia", "dee", "d4", "never asked"), /not part of this request/);
});
test("the last result coming back says the request is working again", () => {
  const s = open(); s.ask("m1", "ada", "bo", "d1", "the quotes");
  assert.deepEqual(s.answer("d1", "bo", "x1", "in").publish.map(item => item.kind === "request" ? item.status : "wake"), ["working", "wake"]);
});
test("two copies of one request: the one that decided on an older version is refused", () => {
  const s = open(), seen = s.live("ada")[0]!.version;
  s.ask("m1", "ada", "bo", "d1", "the quotes", seen);
  assert.throws(() => s.ask("m1", "ada", "cy", "d2", "the totals", seen), /changed since it was read/);
  assert.equal(Number((s.db.prepare("SELECT count(*) AS n FROM delegations").get() as { n: number }).n), 1);
});
test("a commit that fails leaves nothing behind, returns nothing to publish, and the store goes on working", () => {
  const s = open();
  s.db.exec("PRAGMA foreign_keys = ON; CREATE TABLE probe (request TEXT REFERENCES requests(id) DEFERRABLE INITIALLY DEFERRED)");
  let published: unknown;
  assert.throws(() => { published = s.tx(() => { s.db.exec("INSERT INTO probe VALUES ('nobody')"); return s.ask("m1", "ada", "bo", "d1", "the quotes").publish; }); }, /FOREIGN KEY/i);
  assert.equal(published, undefined);
  assert.equal(Number((s.db.prepare("SELECT count(*) AS n FROM delegations").get() as { n: number }).n), 0);
  assert.equal(status(s), "working");
  s.ask("m1", "ada", "bo", "d1", "the quotes");
  assert.equal(status(s), "waiting");
});
test("seeded history holds every rule the live data holds", () => {
  const s = new ControlStore(":memory:"); s.seed(1000);
  assert.deepEqual(s.violations(), []);
});
test("what a restart publishes covers what a process that died after its commit never said", () => {
  const s = open(); const asked = s.ask("m1", "ada", "bo", "d1", "the quotes");
  const again = s.republish();
  assert.ok(again.some(item => item.kind === "request" && item.id === "m1" && item.status === "waiting"));
  assert.ok(again.some(item => item.kind === "wake" && item.agent === "bo" && item.seq === asked.seq));
});
test("a result queued again is still what its delegation was settled by, and sent again it is a duplicate of where it sits now", () => {
  const s = open(); s.ask("m1", "ada", "bo", "d1", "the quotes");
  const kept = s.answer("d1", "bo", "x1", "quotes are in"), again = s.requeue(kept.seq)!;
  assert.deepEqual(s.violations(), []);
  const once = s.answer("d1", "bo", "x1", "quotes are in");
  assert.equal(once.how, "duplicate"); assert.equal(once.seq, again);
  assert.equal(s.pending("ada").filter(row => row.message === "x1").length, 1);
});
test("a request with a result still waiting to be taken is not archived until it is taken, and then all of it is", () => {
  const s = open(); s.ask("m1", "ada", "bo", "d1", "the quotes"); const kept = s.answer("d1", "bo", "x1", "in"); s.finish("m1");
  assert.equal(s.archive(Date.now() + 1, 10), 0, "not while the result waits");
  s.start([kept.seq, ...s.pending("ada").map(row => row.seq)]);
  assert.equal(s.archive(Date.now() + 1, 10), 1);
  assert.equal(rows(s), 0, "no message of the request is left behind");
  assert.deepEqual(s.violations(), []);
  assert.equal(s.answer("d1", "bo", "x1", "in").how, "duplicate");
});
