// What every door to a task's status may not do (INV-2851): each test is a way the board's status was moved by a
// writer that did not know the rule another writer kept. They go through the board's own methods, as callers do.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CurrentWork } from "../agents/work-attention.ts";
import { newPursuit } from "./goal-mode.ts";
import { GOAL_GATE_ACTOR } from "./task-actors.ts";
import { watchDependencies } from "./task-deps.ts";
import { type Task, TaskStore } from "./tasks.ts";

const T0 = new Date("2026-12-01T09:00:00Z");
const later = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const PERSON = "principal-chris";

function goal(tasks: TaskStore, completion?: "answer"): Task {
  const pursuit = newPursuit({ objective: "Ship the importer", workId: "goal-1", now: T0, ...(completion !== undefined ? { completion } : {}) });
  return tasks.create({ title: "Ship the importer", requester: PERSON, assigneeId: "mia", conversation: "main", pursuit, now: T0 })!;
}

/** The board with everything its change listeners were told, in order. */
function board() {
  const tasks = new TaskStore(null), heard: { id: string; status: string }[] = [];
  tasks.onChange(task => { heard.push({ id: task.id, status: task.status }); });
  return { tasks, heard };
}

test("a late cost line does not move an accepted goal from done back to review (02-F6)", () => {
  const { tasks } = board(), task = goal(tasks);
  tasks.setPursuit(task.id, p => ({ ...p, status: "complete" }), "verified", GOAL_GATE_ACTOR, later(1));
  assert.equal(tasks.get(task.id)!.status, "review");
  assert.equal(tasks.update(task.id, { status: "done" }, PERSON, undefined, later(2))!.task.status, "done", "the person accepts it");
  // The executor's own turn was still running when the verifier passed; it ends now and its cost is written.
  const written = tasks.setPursuit(task.id, p => ({ ...p, spent: { ...p.spent, cost: 12 } }), "executor ended after Goal ownership moved; cost only", GOAL_GATE_ACTOR, later(3));
  assert.equal(written?.task.pursuit?.spent.cost, 12, "the cost is recorded");
  assert.equal(tasks.get(task.id)!.status, "done", "and the card stays accepted");
  assert.equal(tasks.get(task.id)!.history.at(-1)!.status, undefined, "the line moves nothing");
});

test("a goal the person cleared or paused is not set going again by a background write (02-F6)", () => {
  const { tasks } = board(), cleared = goal(tasks), paused = goal(tasks);
  // The gate read "active", then waited on the box. Meanwhile the person spoke.
  tasks.setPursuit(cleared.id, p => ({ ...p, status: "cleared", pausedReason: "person" }), "cleared by the person (/goal clear)", PERSON, later(1));
  tasks.setPursuit(paused.id, p => ({ ...p, status: "paused", pausedReason: "person" }), "paused by the person (/goal pause)", PERSON, later(1));
  for (const status of ["verifying", "active", "paused", "complete"] as const) {
    assert.equal(tasks.setPursuit(cleared.id, p => ({ ...p, status }), `the gate writes ${status}`, GOAL_GATE_ACTOR, later(2)), undefined, `${status} over a cleared goal is refused`);
  }
  assert.equal(tasks.get(cleared.id)!.status, "dropped");
  assert.equal(tasks.get(cleared.id)!.pursuit!.status, "cleared");
  for (const status of ["verifying", "active"] as const) {
    assert.equal(tasks.setPursuit(paused.id, p => ({ ...p, status, pausedReason: undefined }), `the gate writes ${status}`, GOAL_GATE_ACTOR, later(2)), undefined, `${status} over the person's pause is refused`);
    assert.equal(tasks.setPursuit(paused.id, p => ({ ...p, status, pausedReason: undefined }), `an agent writes ${status}`, "mia", later(2)), undefined, "the assignee is not the person either");
  }
  assert.equal(tasks.get(paused.id)!.status, "blocked");
  assert.equal(tasks.get(paused.id)!.pursuit!.pausedReason, "person");
  assert.equal(tasks.setPursuit(paused.id, p => ({ ...p, spent: { ...p.spent, cost: 3 } }), "cost only", GOAL_GATE_ACTOR, later(3))?.task.status, "blocked", "bookkeeping is still written");
  assert.equal(tasks.setPursuit(paused.id, p => ({ ...p, status: "active", pausedReason: undefined }), "resumed by the person (/goal resume)", PERSON, later(4))?.task.status, "doing", "the person ends their own pause");
});

test("a pause pressed on a goal that has since been accepted or cleared does not reopen its card (02-F6)", () => {
  const { tasks } = board(), task = goal(tasks);
  tasks.setPursuit(task.id, p => ({ ...p, status: "complete" }), "verified", GOAL_GATE_ACTOR, later(1));
  tasks.update(task.id, { status: "done" }, PERSON, undefined, later(2));
  assert.equal(tasks.setPursuit(task.id, p => ({ ...p, status: "paused", pausedReason: "person" }), "paused from a row listed while it ran", PERSON, later(3)), undefined);
  assert.equal(tasks.get(task.id)!.status, "done");
  assert.equal(tasks.get(task.id)!.pursuit!.status, "complete");
});

test("a person's stop ends a goal: the card is dropped, the pursuit cleared, and the listeners hear it once (02-F7)", () => {
  const { tasks, heard } = board(), task = goal(tasks);
  heard.length = 0;
  const stopped = tasks.withdraw(task.id, PERSON, "stopped from the chat", later(1))!;
  assert.equal(stopped.status, "dropped", "the card is dropped, not left for the loop to hold");
  assert.equal(stopped.pursuit!.status, "cleared", "and the goal is over, so nothing looks at it again");
  assert.equal(stopped.mandate!.withdrawn!.by, PERSON);
  assert.deepEqual(stopped.history.at(-1), { ...stopped.history.at(-1)!, by: "host", origin: "system", status: "dropped", note: `stopped by ${PERSON}: stopped from the chat` });
  assert.deepEqual(heard, [{ id: task.id, status: "dropped" }], "one saved change, told once");
  assert.equal(tasks.pursuitIn("main"), undefined, "the conversation has no goal left");
  // A second stop is not a second ending.
  const history = tasks.get(task.id)!.history.length;
  tasks.withdraw(task.id, PERSON, "again", later(2));
  assert.equal(tasks.get(task.id)!.history.length, history);
});

test("a card stopped or started through its work root is told to the board's listeners, and what waited on it is released (02-F8)", async () => {
  const { tasks, heard } = board();
  const woken: string[] = [];
  watchDependencies(tasks, (task, text) => { woken.push(`${task.id}: ${text}`); });
  const first = tasks.create({ title: "Collect the figures", requester: PERSON, assigneeId: "mia", conversation: "main", origin: { kind: "user" }, now: T0 })!;
  const second = tasks.create({ title: "Write the report", requester: PERSON, assigneeId: "zed", conversation: "report", blockedBy: [first.id], now: T0 })!;
  const root = { id: "w1", owner: "mia", conversation: "main", generation: 1, epoch: 0, messages: ["m1"], peers: [], awaiting: [], taskId: first.id };
  heard.length = 0;

  tasks.workRoots.save([{ ...root, status: "running" } as unknown as CurrentWork], []);
  assert.equal(tasks.get(first.id)!.status, "doing", "the card followed its root");
  assert.equal(heard.length, 0, "nobody is told while the root is still being written");
  await Promise.resolve();
  assert.deepEqual(heard, [{ id: first.id, status: "doing" }], "the start reaches the change listeners");

  // The person stops the request: the root is cancelled and the card follows it to dropped.
  tasks.workRoots.save([{ ...root, status: "cancelled" } as unknown as CurrentWork], []);
  assert.equal(tasks.get(first.id)!.status, "dropped");
  await Promise.resolve();
  assert.deepEqual(heard.filter(entry => entry.id === first.id).map(entry => entry.status), ["doing", "dropped"]);
  assert.equal(woken.length, 1, "the task that waited on it is released and its assignee woken");
  assert.match(woken[0]!, new RegExp(`^${second.id}: `));
  assert.match(tasks.get(second.id)!.history.at(-1)!.note ?? "", /ready/);
});

test("a root change the board tells of in the same step is told once, with the card as it then stands (02-F8)", async () => {
  const { tasks, heard } = board();
  const task = tasks.create({ title: "Collect the figures", requester: PERSON, assigneeId: "mia", conversation: "main", origin: { kind: "user" }, now: T0 })!;
  heard.length = 0;
  const state = { id: "w1", owner: "mia", conversation: "main", generation: 1, epoch: 0, messages: ["m1"], peers: [], awaiting: [], taskId: task.id, status: "cancelled" };
  tasks.workRoots.save([state as unknown as CurrentWork], []);
  tasks.update(task.id, { note: "stopped while the figures were half collected" }, "mia", undefined, later(1));
  await Promise.resolve();
  assert.deepEqual(heard, [{ id: task.id, status: "dropped" }]);
});

test("a recovery that starts running does not reopen work that ended, un-deliver a result, or move a goal's card (02-F13)", () => {
  const { tasks } = board();
  const start = (task: Task, operation: string): Task => {
    assert.ok(tasks.prepareRecovery(task.id, operation, 1, PERSON, later(10)));
    assert.equal(tasks.setRecoveryStatus(task.id, operation, "running", "channel", later(11))?.status, "running", "the attempt itself is recorded as running");
    return tasks.get(task.id)!;
  };
  const make = (title: string): Task => tasks.create({ title, requester: PERSON, assigneeId: "mia", conversation: "main", now: T0 })!;

  const done = make("Answered and accepted");
  tasks.update(done.id, { status: "done" }, PERSON, undefined, later(1));
  assert.equal(start(done, "op-done").status, "done", "an accepted answer redone is still an accepted card");

  const dropped = make("Let go");
  tasks.update(dropped.id, { status: "dropped" }, PERSON, undefined, later(1));
  assert.equal(start(dropped, "op-dropped").status, "dropped");

  const delivered = make("Delivered for a look");
  tasks.update(delivered.id, { signOff: true }, PERSON, undefined, later(0));
  tasks.deliveryCommand(delivered.id, "submit", "mia", { note: "here it is" }, undefined, later(1));
  assert.equal(start(delivered, "op-review").status, "review");

  const pursued = goal(tasks);
  tasks.setPursuit(pursued.id, p => ({ ...p, status: "paused", pausedReason: "person" }), "paused by the person", PERSON, later(1));
  const after = start(pursued, "op-goal");
  assert.equal(after.status, "blocked", "a goal's card says what its pursuit says");
  assert.equal(after.pursuit!.status, "paused");

  const open = make("Not started");
  const started = start(open, "op-open");
  assert.equal(started.status, "doing", "work that had not started is started");
  assert.equal(started.history.at(-1)!.status, "doing");
  assert.equal(tasks.setRecoveryStatus(open.id, "op-open", "completed", "channel", later(12))?.status, "completed");
  assert.equal(tasks.get(open.id)!.status, "doing", "how the attempt ended is the turn's to say, not the recovery's");
});
