/**
 * The work as the page's store holds it (INV-2853): by task id, each row with the stream position it was true at. A
 * stand-in host changes work, numbers the events it sends, and can be read whole or by id at any moment; each case
 * feeds a page the events and the reads in an order a real page meets them, and ends by comparing with the host.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageStore, type PageStore, type StoreEvent, type TasksSnapshot } from "./page-store.ts";

const { storeNew, storeApply, storeCheckpoint, storeInstallTasks, storeInstallTaskRows, storeTaskRows, storeTasksDirty } = pageStore;

interface Frame { id: string; event: StoreEvent }
/** A host: its work in order, the events it has sent, and its two reads, each answered with the position it is true at. */
function host(epoch = "e1", limit = 100) {
  const work: { id: string; title: string }[] = [], sent: Frame[] = [];
  let seq = 0;
  const changed = (taskId: string): Frame => { const frame = { id: `${epoch}:${++seq}`, event: { type: "task_changed", taskId, revision: String(seq) } }; sent.push(frame); return frame; };
  const listed = () => work.slice(0, limit).map(row => ({ ...row }));
  return {
    sent,
    /** Work is added at the top, or its title changes. */
    set(id: string, title: string): Frame { const row = work.find(row => row.id === id); if (row) row.title = title; else work.unshift({ id, title }); return changed(id); },
    drop(id: string): Frame { work.splice(work.findIndex(row => row.id === id), 1); return changed(id); },
    /** Something the page is told that is not about work: the stream moves on. */
    other(): Frame { const frame = { id: `${epoch}:${++seq}`, event: { type: "text", agentId: "ada", conversation: "main", turnId: "t" } }; sent.push(frame); return frame; },
    list: (): TasksSnapshot => ({ position: `${epoch}:${seq}`, tasks: listed() }),
    rows: (ids: string[]): TasksSnapshot => ({ position: `${epoch}:${seq}`, tasks: listed().filter(row => ids.includes(row.id)), head: listed().map(row => row.id) }),
    shown: () => listed().map(row => `${row.id} ${row.title}`),
  };
}
const shown = (store: PageStore) => storeTaskRows(store).map(row => `${row.id} ${String(row.title)}`);
const apply = (store: PageStore, frame: Frame) => storeApply(store, frame.event, frame.id);
/** The page reads the rows it holds to be read, as many times as it takes, each read answered at once. */
function settle(store: PageStore, from: ReturnType<typeof host>): number {
  let reads = 0;
  while (storeTasksDirty(store).length > 0) { const ids = storeTasksDirty(store); storeInstallTaskRows(store, from.rows(ids), ids); assert.ok(++reads < 10, "the reads end"); }
  return reads;
}

test("an event names a piece of work and its row is read by id: one row changes, the others are the objects they were", () => {
  const h = host(), store = storeNew();
  h.set("t1", "one"); h.set("t2", "two");
  assert.equal(storeInstallTasks(store, h.list()), "installed");
  const before = storeTaskRows(store), kept = before.find(row => row.id === "t1");
  assert.equal(storeTaskRows(store), before, "the same list until something changes");
  const change = apply(store, h.set("t2", "two, again"));
  assert.equal(change.tasks, true);
  assert.deepEqual(storeTasksDirty(store), ["t2"], "what is to be read is that row and no other");
  assert.equal(settle(store, h), 1);
  assert.deepEqual(shown(store), h.shown());
  assert.equal(storeTaskRows(store).find(row => row.id === "t1"), kept);
});

test("the same event twice asks for the row once; two events of one piece of work in either order ask for one read", () => {
  const h = host(), store = storeNew();
  h.set("t1", "one");
  storeInstallTasks(store, h.list());
  const first = h.set("t1", "b"), second = h.set("t1", "c");
  assert.equal(apply(store, first).tasks, true);
  assert.equal(apply(store, first).duplicate, true);
  assert.equal(apply(store, second).tasks, false, "already to be read");
  assert.equal(settle(store, h), 1);
  // Without positions to tell a repeat by, the slice's own rule ends in the same place whichever comes first.
  const forward = storeNew(), backward = storeNew();
  pageStore.storeTaskEvent(forward.tasks, "t1", 5); pageStore.storeTaskEvent(forward.tasks, "t1", 7); pageStore.storeTaskEvent(forward.tasks, "t1", 7);
  pageStore.storeTaskEvent(backward.tasks, "t1", 7); pageStore.storeTaskEvent(backward.tasks, "t1", 5);
  assert.deepEqual(forward.tasks.dirty, backward.tasks.dirty);
});

test("work that is new, and work that is gone, reach the list from the event's own read, in the host's order", () => {
  const h = host(), store = storeNew();
  h.set("t1", "one"); h.set("t2", "two");
  storeInstallTasks(store, h.list());
  apply(store, h.set("t3", "three")); apply(store, h.drop("t1"));
  assert.deepEqual(storeTasksDirty(store).sort(), ["t1", "t3"]);
  settle(store, h);
  assert.deepEqual(shown(store), ["t3 three", "t2 two"]);
  assert.deepEqual(shown(store), h.shown());
});

test("an event while the list is being read: the list is installed, and what the event named is still to be read", () => {
  const h = host(), store = storeNew();
  h.set("t1", "one");
  storeInstallTasks(store, h.list());
  const slow = h.list();                      // read at this position, answered late
  apply(store, h.set("t1", "changed meanwhile"));
  assert.equal(storeInstallTasks(store, slow), "installed");
  assert.deepEqual(shown(store), ["t1 one"], "the read is from before the change");
  assert.deepEqual(storeTasksDirty(store), ["t1"], "and the change is not forgotten with it");
  settle(store, h);
  assert.deepEqual(shown(store), h.shown());
});

test("a read answered before the stream has caught up with it: the events it already holds, arriving after, ask for nothing", () => {
  const h = host(), store = storeNew();
  const first = h.set("t1", "one"), second = h.set("t2", "two"), third = h.drop("t1");
  storeInstallTasks(store, h.list());
  for (const frame of [first, second, third]) assert.equal(apply(store, frame).tasks, false);
  assert.deepEqual(storeTasksDirty(store), [], "work the list does not hold was dropped before the list was read, not after");
  assert.deepEqual(shown(store), h.shown());
});

test("two reads of the list answered out of order: the older one, arriving last, is dropped", () => {
  const h = host(), store = storeNew();
  h.set("t1", "one");
  const older = h.list();
  h.set("t1", "newer");
  assert.equal(storeInstallTasks(store, h.list()), "installed");
  assert.equal(storeInstallTasks(store, older), "stale");
  assert.deepEqual(shown(store), ["t1 newer"]);
});

test("a row read by id later than the list was true is not replaced by that list; a row read by id earlier than what is held is dropped", () => {
  const h = host(), store = storeNew();
  h.set("t1", "one"); h.set("t2", "two");
  storeInstallTasks(store, h.list());
  const slowList = h.list(), slowRow = h.rows(["t1"]);
  apply(store, h.set("t1", "newer"));
  settle(store, h);
  // The list asked before the change lands after the row that holds it: same order position as what is held, so it is taken, but not over the newer row.
  assert.equal(storeInstallTasks(store, slowList), "stale", "the order held was read later");
  assert.equal(storeInstallTaskRows(store, slowRow, ["t1"]), "installed");
  assert.deepEqual(shown(store), ["t2 two", "t1 newer"], "the older row changed nothing");
  // A list as late as the order held, with a row the page read later still.
  const list = h.list();
  apply(store, h.set("t2", "two, later"));
  settle(store, h);
  const rev = store.tasks.rev;
  assert.equal(storeInstallTasks(store, list), "stale");
  assert.equal(store.tasks.rev, rev);
  assert.deepEqual(shown(store), h.shown());
});

test("a list as late as the order held keeps a row the page read later, and still takes the rest", () => {
  const h = host(), store = storeNew();
  h.set("t1", "one"); h.set("t2", "two");
  storeInstallTasks(store, h.list());
  // The row's change is read by a read with no order (as when the order held is already newer); then the list of before the change lands.
  const before = h.list();
  apply(store, h.set("t1", "newer"));
  const row = h.rows(["t1"]); delete row.head;
  storeInstallTaskRows(store, row, ["t1"]);
  assert.equal(storeInstallTasks(store, before), "installed");
  assert.deepEqual(shown(store), ["t2 two", "t1 newer"]);
});

test("the stream lost events (a reset): what is shown stays; a read from before the gap asks to be read again; the next read is the truth", () => {
  const h = host(), store = storeNew();
  h.set("t1", "one");
  storeInstallTasks(store, h.list());
  const before = h.list();
  h.set("t1", "changed, unseen"); h.set("t2", "new, unseen");
  const at = h.other();
  assert.equal(storeApply(store, { type: "reset" }, at.id).reset, true);
  assert.deepEqual(shown(store), ["t1 one"], "nothing is cleared by the gap itself");
  assert.equal(storeInstallTasks(store, before), "again");
  assert.equal(storeInstallTaskRows(store, { ...before, head: ["t1"] }, ["t1"]), "stale");
  assert.equal(storeInstallTasks(store, h.list()), "installed");
  assert.deepEqual(shown(store), h.shown());
});

test("a connection that begins ahead of the page's read: a gap; one that begins where the read was true: nothing was missed", () => {
  const h = host(), store = storeNew();
  h.set("t1", "one");
  storeInstallTasks(store, h.list());
  assert.equal(storeCheckpoint(store, h.list().position), "first");
  const late = storeNew();
  storeInstallTasks(late, h.list());
  h.set("t2", "two");
  assert.equal(storeCheckpoint(late, h.list().position), "gap", "work changed between the read and the stream's first position");
});

test("the host restarted: positions of its old life cover nothing in the new one, and a late read from the old life is dropped", () => {
  const old = host("e1"), store = storeNew();
  old.set("t1", "one"); old.set("t2", "two"); old.set("t3", "three");
  storeInstallTasks(store, old.list());
  for (const frame of old.sent) apply(store, frame);
  const lateList = old.list(), lateRows = old.rows(["t1"]);
  const now = host("e2");
  const first = now.set("t1", "after the restart");   // position 1 of the new life: far below the old life's positions
  assert.equal(apply(store, first).reset, true);
  assert.deepEqual(storeTasksDirty(store), ["t1"], "an old position does not hide a new event");
  assert.equal(storeInstallTasks(store, lateList), "stale");
  assert.equal(storeInstallTaskRows(store, lateRows, ["t1"]), "stale");
  assert.equal(storeInstallTasks(store, now.list()), "installed");
  assert.deepEqual(shown(store), now.shown());
  assert.deepEqual(storeTasksDirty(store), []);
});

test("two pages on one stream, each reading at its own moment and one of them late, end up showing the same", () => {
  const h = host(), a = storeNew(), b = storeNew();
  h.set("t1", "one");
  storeInstallTasks(a, h.list());
  const frames = [h.set("t2", "two"), h.set("t1", "one, changed"), h.drop("t2"), h.set("t3", "three")];
  // The first page reads after every event; the second opens midway, hears the rest, and reads once at the end.
  for (const frame of frames) { apply(a, frame); settle(a, h); }
  const midway = h.list();
  for (const frame of frames.slice(2)) apply(b, frame);
  storeInstallTasks(b, midway);
  settle(b, h);
  assert.deepEqual(shown(a), h.shown());
  assert.deepEqual(shown(b), h.shown());
});

test("the list is the host's first hundred: work pushed off its end leaves, and work that moves up into it is read", () => {
  const h = host("e1", 2), store = storeNew();
  h.set("t1", "one"); h.set("t2", "two");
  storeInstallTasks(store, h.list());
  apply(store, h.set("t3", "three"));           // t1 falls off the end
  settle(store, h);
  assert.deepEqual(shown(store), ["t3 three", "t2 two"]);
  apply(store, h.drop("t3"));                   // t1 is back on, and nothing but the order says so
  assert.equal(settle(store, h), 2, "one read for the row named, one for the row the order brought back");
  assert.deepEqual(shown(store), h.shown());
});
