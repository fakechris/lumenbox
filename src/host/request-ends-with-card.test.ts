/**
 * A card counted done ends its own request in the same write (INV-3423).
 *
 * The request's end used to be written afterwards by a listener, which returned early when a turn was still running or
 * another request was the conversation's current one — and the process could end between the two writes. A done card
 * then kept its conversation: messages and routines held behind work that was over, on a card with no Stop.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { TaskStore, type Task } from "./tasks.ts";
import { WorkAttention, type CurrentWork } from "../agents/work-attention.ts";
import { holdsConversation, taskAttentionChanged } from "./task-attention.ts";
import { requestOutcome } from "./request-settlement.ts";
import { routineBlocked } from "./routine-start.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import type { AgentBus } from "../agents/bus.ts";

useTempDirCleanup();

const state = (id: string, taskId: string, over: Partial<CurrentWork> = {}): CurrentWork =>
  ({ id, taskId, owner: "ada", conversation: "main", generation: 1, epoch: 0, principal: "p-mia", status: "running", messages: ["m-" + id], peers: [], awaiting: [], ...over } as CurrentWork);

/** A board on disk, the requests read from it, and the listener the host puts between them. */
function world(path: string, running = false) {
  const store = new TaskStore(path);
  store.agents = { has: id => id === "ada" };
  const focus = new WorkAttention(undefined, () => 0, store.workRoots);
  const woken: string[] = [];
  const bus = { workAttention: focus, isActive: () => running, wake: async (id: string) => { woken.push(id); }, pauseOf: () => undefined } as unknown as AgentBus;
  return { store, focus, bus, woken, listen: () => store.onChange(task => taskAttentionChanged(bus, task)) };
}
/** A person's request on a card of its own, handed back and waiting with nothing scheduled. */
function handedBack(w: ReturnType<typeof world>, id: string, generation: number): Task {
  const made = w.store.create({ title: "Reconcile " + id, requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: state(id, "", { generation }) } })!;
  w.focus.project(state(id, made.id, { generation, status: "waiting", wait: "handoff", reason: "no registered continuation" }), false);
  w.store.workRoots.save([state(id, made.id, { generation, status: "waiting", wait: "handoff", reason: "no registered continuation" })], []);
  return w.store.get(made.id)!;
}
const blocked = (w: ReturnType<typeof world>) => routineBlocked(w.bus, "ada", "main", "Ada");

test("a card counted done takes its waiting request with it: one write, the conversation is free, and a restart reads the same", () => {
  const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
  const w = world(path); w.listen();
  const card = handedBack(w, "w1", 1);
  assert.equal(holdsConversation(card), true);
  assert.notEqual(blocked(w), undefined, "a routine here is held behind the waiting request");
  w.store.update(card.id, { status: "done" }, "p-mia");
  const done = w.store.get(card.id)!;
  assert.deepEqual([done.status, done.workRoot?.state.status, done.workRoot?.state.wait], ["done", "answered", undefined]);
  assert.equal(w.focus.byId("w1")?.status, "answered", "the bus reads the same record");
  assert.equal(blocked(w), undefined);
  assert.deepEqual(w.woken, ["ada"], "and what was queued behind it is looked at");
  const again = world(path);
  assert.deepEqual([again.focus.byId("w1")?.status, holdsConversation(again.store.get(card.id)!)], ["answered", false]);
});

test("the process ends before anything hears of the change: the record is already whole", () => {
  const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
  const w = world(path); // nobody listens
  const card = handedBack(w, "w1", 1);
  w.store.update(card.id, { status: "done" }, "p-mia");
  const again = world(path);
  assert.equal(again.focus.byId("w1")?.status, "answered");
  assert.equal(blocked(again), undefined);
});

test("counted done while another request is the conversation's current one: the earlier request still ends, and the current one is untouched", () => {
  const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
  const w = world(path); w.listen();
  const earlier = handedBack(w, "w1", 1), current = handedBack(w, "w2", 2);
  assert.equal(w.focus.get("ada", "main")?.id, "w2");
  w.store.update(earlier.id, { status: "done" }, "p-mia");
  assert.equal(w.focus.byId("w1")?.status, "answered");
  assert.equal(holdsConversation(w.store.get(earlier.id)!), false);
  assert.deepEqual([w.focus.get("ada", "main")?.id, w.focus.byId("w2")?.status, w.store.get(current.id)!.status], ["w2", "waiting", current.status]);
});

test("counted done while its turn still runs: the request is left to the turn, which ends it from the card whatever it was doing", () => {
  const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
  const w = world(path, true); w.listen();
  const made = w.store.create({ title: "Draft the notice", requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: state("w1", "") } })!;
  w.focus.project(state("w1", made.id), false); w.store.workRoots.save([state("w1", made.id)], []);
  w.store.update(made.id, { status: "done" }, "p-mia");
  assert.equal(w.store.get(made.id)!.workRoot?.state.status, "running", "a running request is its turn's to settle");
  const work = w.focus.byId("w1")!, read = () => w.store.get(made.id);
  const facts = { work, confirmation: false, owed: false, requested: false, now: Date.now() };
  // A todo still open, a failure, a stop: each used to leave a waiting request behind the done card.
  assert.deepEqual(requestOutcome({ ...facts, how: "done", unfinished: true }, read), { status: "answered" });
  assert.deepEqual(requestOutcome({ ...facts, how: "failed", unfinished: false }, read), { status: "answered" });
  assert.deepEqual(requestOutcome({ ...facts, how: "aborted", unfinished: false }, read), { status: "answered" });
  assert.equal(requestOutcome({ ...facts, how: "done", unfinished: true, owed: true }, read).status, "waiting", "work still owed to it is waited for");
});

test("what this does not touch: a card that is not done, and a stop, which keeps its own record", () => {
  const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
  const w = world(path); w.listen();
  const card = handedBack(w, "w1", 1);
  w.store.update(card.id, { note: "any news?" }, "p-mia");
  assert.equal(w.store.get(card.id)!.workRoot?.state.status, "waiting");
  w.store.update(card.id, { status: "dropped" }, "p-mia");
  assert.equal(w.focus.byId("w1")?.status, "cancelled", "a stop is a cancellation, as before");
});

// ── the same reading at the other entrances: a restart, and work still owed ─────────────────────────────────────────
import { stopWithdrawn } from "./task-attention.ts";
import { reconsider } from "./work-owed.ts";

/** What is still owed to a request, as the host's ledger of related work has it. */
const owing = (ids: string[]) => ({ pendingWork: { open: () => ids.map(workId => ({ id: "f-" + workId, kind: "fork" as const, workId })) } });

test("counted done while its turn ran, and the process ended before the turn did: at start the request is read from the done card, not left interrupted", () => {
  for (const owed of [false, true]) {
    const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
    const before = world(path, true); before.listen();
    const made = before.store.create({ title: "Draft the notice", requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: state("w1", "") } })!;
    before.focus.project(state("w1", made.id), false); before.store.workRoots.save([state("w1", made.id)], []);
    before.store.update(made.id, { status: "done" }, "p-mia");
    // The next process: the request it stopped under comes back as interrupted, whatever its card says.
    const w = world(path); w.listen();
    assert.deepEqual([w.focus.byId("w1")?.status, w.focus.byId("w1")?.wait], ["waiting", "interrupted"]);
    assert.notEqual(blocked(w), undefined);
    stopWithdrawn(w.store, w.bus, owing(owed ? ["w1"] : []));
    const root = w.focus.byId("w1")!;
    if (!owed) {
      assert.equal(root.status, "answered");
      assert.equal(blocked(w), undefined, "nothing is held behind a done card");
    } else {
      assert.deepEqual([root.status, root.wait, root.onDrain], ["waiting", "dependency", "answered"], "it waits for the work still owed, and for nothing else");
    }
    assert.deepEqual(world(path).focus.byId("w1")?.status, root.status, "and that is what is on disk");
  }
});

for (const how of ["failed", "aborted", "done"]) {
  test(`counted done with work still owed, the turn ends as ${how}, then that work ends: the request ends with it and the conversation is free`, () => {
    const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
    const w = world(path, true); w.listen();
    const made = w.store.create({ title: "Draft the notice", requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: state("w1", "") } })!;
    w.focus.project(state("w1", made.id), false); w.store.workRoots.save([state("w1", made.id)], []);
    w.store.update(made.id, { status: "done" }, "p-mia");
    let open = ["w1"];
    const work = w.focus.byId("w1")!;
    const decision = requestOutcome({ work, how, confirmation: false, owed: true, unfinished: false, requested: false, now: Date.now() }, () => w.store.get(made.id));
    assert.deepEqual([decision.status, decision.wait, decision.status === "waiting" && decision.onDrain], ["waiting", "dependency", "answered"], "not parked on the turn's own failure, which nothing would ever lift");
    w.focus.settle(work, decision.status, decision.reason, decision.wait, decision.status === "waiting" ? decision.onDrain : undefined);
    const drained = { attention: w.focus, active: () => false, tasks: w.store, wake: () => {}, log: () => {}, approvals: () => [], queued: () => 0, ledger: () => open.map(workId => ({ id: "f", kind: "fork" as const, workId })) };
    assert.equal(reconsider(drained, "w1"), "owed");
    open = [];
    assert.equal(reconsider(drained, "w1"), "ended");
    assert.equal(w.focus.byId("w1")?.status, "answered");
    assert.equal(blocked(w), undefined);
    assert.equal(w.store.get(made.id)!.status, "done");
  });
}

test("counted done while its request waits on related work: it goes on waiting for that work, and ends when it has drained", () => {
  const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
  const w = world(path); w.listen();
  const made = w.store.create({ title: "Collect the quotes", requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: state("w1", "") } })!;
  const waiting = state("w1", made.id, { status: "waiting", wait: "dependency", reason: "waiting for related work", onDrain: "reassess" });
  w.focus.project(waiting, false); w.store.workRoots.save([waiting], []);
  w.store.update(made.id, { status: "done" }, "p-mia");
  assert.deepEqual([w.focus.byId("w1")?.status, w.focus.byId("w1")?.wait, w.focus.byId("w1")?.onDrain], ["waiting", "dependency", "answered"], "the done card says what the drain does: end it, not hand it back");
  const drained = { attention: w.focus, active: () => false, tasks: w.store, wake: () => {}, log: () => {}, approvals: () => [], queued: () => 0, ledger: () => [] };
  assert.equal(reconsider(drained, "w1"), "ended");
  assert.equal(blocked(w), undefined);
});

test("the listener decides nothing: a done card still owed work keeps waiting, however often the card is heard of again", () => {
  for (const onDrain of ["answered", "reassess"] as const) {
    const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
    const w = world(path); w.listen(); // no turn is running: the old listener settled such a request as answered
    const made = w.store.create({ title: "Collect the quotes", requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: state("w1", "") } })!;
    const waiting = state("w1", made.id, { status: "waiting", wait: "dependency", reason: "waiting for related work", onDrain });
    w.focus.project(waiting, false); w.store.workRoots.save([waiting], []);
    const read = () => [w.focus.byId("w1")?.status, w.focus.byId("w1")?.wait, w.focus.byId("w1")?.onDrain, w.store.get(made.id)!.workRoot?.state.status];
    w.store.update(made.id, { status: "done" }, "p-mia");
    assert.deepEqual(read(), ["waiting", "dependency", "answered", "waiting"], onDrain);
    // The same card, told of again: a remark, and a second remark.
    w.store.update(made.id, { note: "thanks" }, "p-mia");
    w.store.update(made.id, { note: "filed" }, "p-mia");
    taskAttentionChanged(w.bus, w.store.get(made.id)!);
    assert.deepEqual(read(), ["waiting", "dependency", "answered", "waiting"], onDrain + ", heard again");
    assert.notEqual(blocked(w), undefined, "work is still owed: the request is not let go early");
  }
});

test("a person's stop on a done card is still a cancellation", () => {
  const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
  const w = world(path); w.listen();
  const made = w.store.create({ title: "Collect the quotes", requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: state("w1", "") } })!;
  const waiting = state("w1", made.id, { status: "waiting", wait: "dependency", reason: "waiting for related work", onDrain: "reassess" });
  w.focus.project(waiting, false); w.store.workRoots.save([waiting], []);
  w.store.update(made.id, { status: "done" }, "p-mia");
  taskAttentionChanged(w.bus, { ...w.store.get(made.id)!, mandate: { ...(w.store.get(made.id)!.mandate ?? {}), withdrawn: { at: new Date().toISOString(), by: "p-mia", reason: "stop it" } } as never });
  assert.equal(w.focus.byId("w1")?.status, "cancelled");
});
