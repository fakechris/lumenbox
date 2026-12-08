/**
 * Tests for finding work the process abandoned.
 *
 * The failure this repairs is not a crash — it is worse than a crash, because it looks
 * like progress. The turn is recovered from the ledger and finishes; the promise that
 * would have delivered its answer died with the process; and the person watches a card
 * that says "Working" for ever while the money is spent and the answer goes nowhere.
 *
 * So both directions matter. Missing a stuck task leaves the frozen card. Calling a
 * healthy task stuck reopens work somebody is actively doing, which is how two agents end
 * up doing the same thing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rescueMessage, stuckTasks, willBeFinished, type WorkBehind } from "./rescue.ts";
import type { Task } from "./tasks.ts";

const task = (over: Partial<Task>): Task => ({
  id: "t1",
  title: "look something up",
  status: "doing",
  requester: "feishu:ou_chris",
  conversation: "feishu-oc_room",
  createdAt: "2026-08-25T02:00:00.000Z",
  updatedAt: "2026-08-25T02:00:00.000Z",
  history: [],
  ...over,
});

/** Nothing is going to finish anything: no open turn, nothing queued, no reply owed. */
const nothing = () => false;

test("a task nobody is working on is stuck; one somebody is working on is not", () => {
  const doing = task({});

  // After a restart nothing is live, which is the case this exists for.
  assert.equal(stuckTasks([doing], nothing).length, 1);

  // But the same check on a running system must not reopen live work — that is how two
  // agents end up doing the same thing.
  assert.equal(stuckTasks([doing], candidate => candidate.conversation === "feishu-oc_room").length, 0);
});

test("only `doing` claims that work is happening now", () => {
  // `review` is somebody else's turn to act, and `blocked` already says it is going
  // nowhere and why. Neither is a lie the way a frozen "Working" card is.
  for (const status of ["open", "blocked", "review", "done", "dropped"] as const) {
    assert.equal(stuckTasks([task({ status })], nothing).length, 0, status);
  }
});

test("where to say something travels with the task", () => {
  const [stuck] = stuckTasks([task({})], nothing);
  assert.equal(stuck?.conversation, "feishu-oc_room");
  assert.equal(stuck?.requester, "feishu:ou_chris");

  // A task raised from the web has no chat to push to, and that is not an error — the
  // page shows it. It still has to be rescued.
  const [fromWeb] = stuckTasks([task({ conversation: undefined as never })], nothing);
  assert.ok(fromWeb !== undefined);
  assert.equal(fromWeb.conversation, undefined);
});

test("the message does not claim the work failed, because usually it did not", () => {
  const [stuck] = stuckTasks([task({})], nothing);
  const message = rescueMessage(stuck!);

  // The turn is resumed from the ledger and usually finishes; what was lost is the
  // delivery. "It failed" would cost the person work that exists.
  assert.doesNotMatch(message, /failed/i);
  assert.match(message, /may well have finished/);
  assert.match(message, /cannot tell/);
  // Named, so the person can point at it rather than describe it again.
  assert.match(message, /t1/);
  assert.match(message, /look something up/);
});

// ── what "somebody is working on it" is read from (INV-2839) ──────────────────────────

const behind = (over: Partial<WorkBehind> = {}): WorkBehind => ({ openTurns: () => [], working: () => false, owed: () => [], ...over });

test("a restart with nothing left behind a task leaves it stuck", () => {
  assert.equal(willBeFinished(task({ assigneeId: "ada" }), behind()), false);
});

test("an open turn holds the task it is bound to, and no other", () => {
  const mine = task({ id: "t1", assigneeId: "ada" }), other = task({ id: "t2", assigneeId: "ada" });
  const turns = behind({ openTurns: () => [{ agentId: "ada", conversation: "feishu-oc_room", taskBinding: { taskId: "t1" } }] });
  assert.equal(willBeFinished(mine, turns), true);
  // Same agent, same room, but the turn says which task it is for.
  assert.equal(willBeFinished(other, turns), false);
});

test("an open turn that names no task holds its agent's task in its conversation", () => {
  const unbound = behind({ openTurns: () => [{ agentId: "ada", conversation: "feishu-oc_room" }] });
  assert.equal(willBeFinished(task({ assigneeId: "ada" }), unbound), true);
  assert.equal(willBeFinished(task({ assigneeId: "bo" }), unbound), false);
  assert.equal(willBeFinished(task({ assigneeId: "ada", conversation: "feishu-oc_elsewhere" }), unbound), false);
  // The ledger leaves the main conversation out; a task raised on the page has none either.
  assert.equal(willBeFinished(task({ assigneeId: "ada", conversation: undefined as never }), behind({ openTurns: () => [{ agentId: "ada" }] })), true);
});

test("a queued continuation, a turn in flight or a running command holds the task", () => {
  const asked: string[] = [];
  const queued = behind({ working: (agentId, conversation) => { asked.push(`${agentId}/${conversation}`); return true; } });
  assert.equal(willBeFinished(task({ assigneeId: "ada" }), queued), true);
  assert.deepEqual(asked, ["ada/feishu-oc_room"]);
  // Nobody is assigned, so nothing on the bus can be for it.
  assert.equal(willBeFinished(task({}), queued), false);
});

test("a reply still owed for the task holds it", () => {
  const owed = behind({ owed: () => [{ taskId: "t1", agentId: "ada", conversation: "feishu-oc_room" }] });
  assert.equal(willBeFinished(task({ id: "t1" }), owed), true);
  assert.equal(willBeFinished(task({ id: "t2", assigneeId: "ada" }), owed), false);
});
