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

/**
 * A board on disk, the requests read from it, the listener the host puts between them, and the host's count of what a request
 * is still owed: `open` is its ledger of related work (the ids of the requests with a fork out), beside what the requests
 * themselves await.
 */
function world(path: string, running = false) {
  const store = new TaskStore(path);
  store.agents = { has: id => id === "ada" };
  const focus = new WorkAttention(undefined, () => 0, store.workRoots);
  const woken: string[] = [], open: string[] = [];
  const bus = { workAttention: focus, isActive: () => running, wake: async (id: string) => { woken.push(id); }, pauseOf: () => undefined } as unknown as AgentBus;
  const host = { bus, pendingWork: { open: () => open.map(workId => ({ id: "f-" + workId, kind: "fork" as const, workId })) } };
  store.owes = owesOf(host);
  /** What looks at a request again when something it was owed ends. */
  const drained = () => ({ attention: focus, active: () => running, tasks: store, wake: () => {}, log: () => {}, ...owedWorldOf(host) });
  return { store, focus, bus, woken, open, drained, listen: () => store.onChange(task => taskAttentionChanged(bus, task)) };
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
import { owedWorldOf, owesOf, reconsider } from "./work-owed.ts";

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
    if (owed) w.open.push("w1");
    stopWithdrawn(w.store, w.bus);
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
    w.open.push("w1");
    const work = w.focus.byId("w1")!;
    const decision = requestOutcome({ work, how, confirmation: false, owed: true, unfinished: false, requested: false, now: Date.now() }, () => w.store.get(made.id));
    assert.deepEqual([decision.status, decision.wait, decision.status === "waiting" && decision.onDrain], ["waiting", "dependency", "answered"], "not parked on the turn's own failure, which nothing would ever lift");
    w.focus.settle(work, decision.status, decision.reason, decision.wait, decision.status === "waiting" ? decision.onDrain : undefined);
    assert.equal(reconsider(w.drained(), "w1"), "owed");
    w.open.length = 0;
    assert.equal(reconsider(w.drained(), "w1"), "ended");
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
  w.focus.project(waiting, false); w.store.workRoots.save([waiting], []); w.open.push("w1");
  w.store.update(made.id, { status: "done" }, "p-mia");
  assert.deepEqual([w.focus.byId("w1")?.status, w.focus.byId("w1")?.wait, w.focus.byId("w1")?.onDrain], ["waiting", "dependency", "answered"], "the done card says what the drain does: end it, not hand it back");
  assert.equal(reconsider(w.drained(), "w1"), "owed");
  w.open.length = 0;
  assert.equal(reconsider(w.drained(), "w1"), "ended");
  assert.equal(blocked(w), undefined);
});

test("the listener decides nothing: a done card still owed work keeps waiting, however often the card is heard of again", () => {
  for (const onDrain of ["answered", "reassess"] as const) {
    const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
    const w = world(path); w.listen(); // no turn is running: the old listener settled such a request as answered
    const made = w.store.create({ title: "Collect the quotes", requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: state("w1", "") } })!;
    const waiting = state("w1", made.id, { status: "waiting", wait: "dependency", reason: "waiting for related work", onDrain });
    w.focus.project(waiting, false); w.store.workRoots.save([waiting], []); w.open.push("w1");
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
  w.focus.project(waiting, false); w.store.workRoots.save([waiting], []); w.open.push("w1");
  w.store.update(made.id, { status: "done" }, "p-mia");
  taskAttentionChanged(w.bus, { ...w.store.get(made.id)!, mandate: { ...(w.store.get(made.id)!.mandate ?? {}), withdrawn: { at: new Date().toISOString(), by: "p-mia", reason: "stop it" } } as never });
  assert.equal(w.focus.byId("w1")?.status, "cancelled");
});

// ── what is owed is counted, never read off the wait; and a request is found by its id ────────────────────────────────

/** A request whose turn asked a colleague and then ended as `wait`, the colleague's answer still to come. */
function askedThenEnded(w: ReturnType<typeof world>, wait: "failed" | "interrupted" | "dependency"): Task {
  const made = w.store.create({ title: "Collect the quotes", requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: state("w1", "") } })!;
  w.focus.project(state("w1", made.id), false); w.store.workRoots.save([state("w1", made.id)], []);
  const stamp = w.focus.get("ada", "main")!;
  assert.notEqual(w.focus.link(stamp, "ada", "bo"), undefined);
  w.focus.settle(stamp, "waiting", wait === "dependency" ? "waiting for related work" : wait, wait, wait === "dependency" ? "reassess" : undefined);
  assert.deepEqual([w.focus.byId("w1")?.wait, w.focus.byId("w1")?.awaiting], [wait, ["bo"]]);
  return w.store.get(made.id)!;
}

for (const wait of ["dependency", "failed", "interrupted"] as const) {
  test(`a colleague's answer is still owed, the turn ended as ${wait}, the person counts the card done: the request waits for the answer, whatever the turn's end was`, () => {
    const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
    const w = world(path); w.listen();
    const card = askedThenEnded(w, wait);
    w.store.update(card.id, { status: "done" }, "p-mia");
    for (const read of [w, world(path)]) {
      const root = read.focus.byId("w1")!, kept = read.store.get(card.id)!.workRoot!.state;
      assert.deepEqual([root.status, root.wait, root.onDrain, root.awaiting], ["waiting", "dependency", "answered", ["bo"]]);
      assert.deepEqual([kept.status, kept.awaiting], ["waiting", ["bo"]], "never answered with an answer still awaited");
    }
    assert.notEqual(blocked(w), undefined);
    // The colleague answers: nothing is owed any more, and the request ends.
    w.focus.settled(w.focus.returning(w.focus.get("ada", "main")!, "bo", "ada", w.focus.byId("w1")!.delegations!.map(item => item.id))!.settles, "the answer, kept");
    assert.equal(reconsider(w.drained(), "w1"), "ended");
    assert.equal(w.focus.byId("w1")?.status, "answered");
    assert.equal(blocked(w), undefined);
    assert.equal(world(path).focus.byId("w1")?.status, "answered");
  });
}

test("a done card's request is owed work, another request becomes the current one, the work ends: the earlier request ends by its id", () => {
  for (const setAside of [false, true]) {
    const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
    const w = world(path); w.listen();
    const made = w.store.create({ title: "Collect the quotes", requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: state("w1", "") } })!;
    // Set aside before the card was done, as a newer request's first turn leaves the one before it; or after.
    const waiting = state("w1", made.id, setAside ? { status: "waiting", wait: "focus", reason: "Focus moved to another request" } : { status: "waiting", wait: "dependency", reason: "waiting for related work", onDrain: "reassess" });
    w.focus.project(waiting, false); w.store.workRoots.save([waiting], []); w.open.push("w1");
    if (setAside) handedBack(w, "w2", 2);
    w.store.update(made.id, { status: "done" }, "p-mia");
    if (!setAside) handedBack(w, "w2", 2);
    assert.equal(w.focus.get("ada", "main")?.id, "w2");
    assert.deepEqual([w.focus.byId("w1")?.status, w.focus.byId("w1")?.wait], ["waiting", setAside ? "focus" : "dependency"], "owed work: still waiting, and a request set aside stays set aside");
    assert.equal(reconsider(w.drained(), "w1"), "owed");
    w.open.length = 0;
    assert.equal(reconsider(w.drained(), "w1"), "ended", "not the current request, and found all the same");
    assert.equal(w.focus.byId("w1")?.status, "answered");
    assert.deepEqual([w.focus.get("ada", "main")?.id, w.focus.byId("w2")?.status], ["w2", "waiting"], "the current request is untouched");
    assert.equal(world(path).focus.byId("w1")?.status, "answered");
  }
});

test("a done card a person stopped, and the process ended before the request was cancelled: at start it is cancelled, and never written as answered on the way", () => {
  const path = join(tempDir("agentbox-card-end-"), "tasks.jsonl");
  const before = world(path); // nobody listens: the stop is on disk, the cancellation is not
  const card = handedBack(before, "w1", 1);
  before.store.owes = undefined; // the card was counted done by a process that left the request as it was
  before.store.update(card.id, { status: "done" }, "p-mia");
  before.store.withdraw(card.id, "p-mia", "stop it");
  const w = world(path); w.listen();
  assert.equal(w.focus.byId("w1")?.status, "waiting");
  const written: (string | undefined)[] = [];
  w.store.onChange(task => { written.push(task.workRoot?.state.status); });
  stopWithdrawn(w.store, w.bus);
  assert.equal(w.focus.byId("w1")?.status, "cancelled");
  assert.equal(written.includes("answered"), false, "a stop is not a completion, at any moment");
  assert.equal(w.store.endDoneRequest(card.id), false);
});
