import { test } from "node:test";
import assert from "node:assert/strict";
import { resultView, updateRefusal } from "./task-delivery-routes.ts";
import { settleDelivered, type SettleWorld } from "../host/review-settle.ts";
import { taskStage } from "../host/task-stage.ts";
import { TaskStore, type Task } from "../host/tasks.ts";

const agents = new Set(["bob", "ada"]), isAgent = (id: string) => agents.has(id);
const quiet = { undelivered: false, questionPending: false, active: false };
const manual = { running: () => false, checked: () => false, authorized: () => false };

/** One delivered task on a board that knows its agents, a tick after delivery: what the settle rule left of it. */
function delivered(shape: { requester: string; assigneeId: string; signOff?: true; reviewerId?: string; acceptance?: string; blocks?: true }) {
  const board = new TaskStore(null);
  board.agents = { has: isAgent };
  const { acceptance, blocks, ...input } = shape;
  const task = board.create({ title: "retire the stale alert rules", ...input, ...(acceptance !== undefined ? { contract: { acceptance } } : {}) })!;
  if (blocks) board.create({ title: "turn the new rules on", requester: shape.requester, assigneeId: "ada", blockedBy: [task.id] });
  board.update(task.id, { status: "doing" }, shape.assigneeId);
  board.deliveryCommand(task.id, "submit", shape.assigneeId, { evidence: ["3 rules retired"] });
  const world: SettleWorld = { board, isAgent, checking: () => false, checks: manual };
  settleDelivered(board, task.id, world);
  return { board, task: board.get(task.id)! };
}

const stageOf = (task: Task) => taskStage(task, { ...quiet, reviewerIsAgent: task.reviewerId !== undefined && isAgent(task.reviewerId) });
/** Whether the page offers this person Confirm: the stage that draws the box, and the view's word on the press. */
function offered(board: TaskStore, task: Task, by: string, mayReadAgent: (id: string) => boolean): boolean {
  return stageOf(task) === "person/review" && resultView(task, by, { board, isAgent, checks: manual, mayReadAgent }).mayAccept;
}

/** Whether pressing it ends the work: what `POST /api/tasks/update` does with `status: "done"` from this person. */
function accepted(board: TaskStore, task: Task, by: string, mayReadAgent: (id: string) => boolean): boolean {
  if (updateRefusal(board, task.id, "done", undefined, by, mayReadAgent) !== undefined) return false;
  const before = structuredClone(task), result = board.update(task.id, { status: "done" }, by);
  const taken = result?.coerced === undefined && result?.task.status === "done";
  if (taken) board.update(task.id, { status: "review", note: "put back for the next row" }, "host");
  assert.equal(board.get(task.id)!.status, before.status);
  return taken;
}

test("where a result waits for a person, Confirm is offered exactly to those whose press would be taken (INV-2941)", () => {
  const shapes: [string, Parameters<typeof delivered>[0], "review" | "done"][] = [
    ["a person's request they asked to see first", { requester: "chris", assigneeId: "bob", signOff: true }, "review"],
    ["a person's request with acceptance criteria", { requester: "chris", assigneeId: "bob", acceptance: "no rule fires twice" }, "review"],
    // Other work waiting on it is not a reason to ask a person: whoever waits looks at it (INV-3282).
    ["a person's request other work waits on", { requester: "chris", assigneeId: "bob", blocks: true }, "done"],
    ["a person's request with an agent reviewer", { requester: "chris", assigneeId: "bob", signOff: true, reviewerId: "ada" }, "review"],
    ["a person's plain request", { requester: "chris", assigneeId: "bob" }, "done"],
    ["an agent's own task, set up to be accepted", { requester: "bob", assigneeId: "bob", signOff: true }, "review"],
    ["an agent's own task other work waits on", { requester: "bob", assigneeId: "bob", blocks: true }, "done"],
    ["an agent's own task with an agent reviewer", { requester: "bob", assigneeId: "bob", reviewerId: "ada" }, "review"],
    ["a teammate's piece, set up to be accepted", { requester: "ada", assigneeId: "bob", acceptance: "cites the rule ids" }, "review"],
    ["an agent's own task with nothing set up", { requester: "bob", assigneeId: "bob" }, "done"],
    ["a teammate's piece with nothing set up", { requester: "ada", assigneeId: "bob" }, "done"],
  ];
  const viewers: [string, string, (id: string) => boolean][] = [
    ["the person who asked", "chris", () => true],
    ["a colleague who can read it", "lee", () => true],
    ["a colleague who cannot reach its agents", "sam", () => false],
    ["the single-user page", "web", () => true],
  ];
  const table: string[] = [];
  for (const [name, shape, status] of shapes) {
    const { board, task } = delivered(shape);
    assert.equal(task.status, status, name);
    for (const [who, by, reach] of viewers) {
      const button = offered(board, task, by, reach);
      // An agent is named to review it: the team's record settles it and no person is asked, so nobody is offered a button.
      // Ended on delivery: nothing is left to press either.
      if (stageOf(task) !== "person/review") { assert.equal(button, false, `${name} · ${who}`); continue; }
      const press = accepted(board, board.get(task.id)!, by, reach);
      assert.equal(button, press, `${name} · ${who}: the button is ${button ? "offered" : "not offered"}, the press is ${press ? "taken" : "refused"}`);
      if (button) table.push(`${name} · ${who}`);
    }
  }
  // Nothing that ended on delivery offers a button, and what is set up to be accepted offers it to somebody.
  assert.ok(!table.some(row => row.includes("nothing set up") || row.includes("plain request")));
  assert.ok(table.includes("a person's request they asked to see first · the person who asked"));
  assert.ok(!table.includes("a person's request they asked to see first · a colleague who can read it"), "somebody else's result is theirs to accept");
  assert.ok(table.includes("an agent's own task, set up to be accepted · a colleague who can read it"), "nobody in particular: who can read it answers");
  assert.ok(!table.includes("an agent's own task, set up to be accepted · a colleague who cannot reach its agents"));
});

test("only a current choice can answer the original task, once", () => {
  const board = new TaskStore(null);
  board.agents = { has: isAgent };
  const task = board.create({ title: "Report", requester: "alice", assigneeId: "bob" })!;
  board.update(task.id, { status: "blocked", note: "Continue?", options: ["Yes", "Stop"] }, "bob");
  const id = board.get(task.id)!.choice!.id;
  const answer = (choiceId: string, who = "alice") => updateRefusal(board, task.id, "", undefined, who, () => true, { choiceId, note: "Yes" });
  assert.equal(answer("old")?.status, 409);
  assert.equal(answer(id, "elsewhere")?.status, 409);
  board.update(task.id, { note: "I would stop." }, "elsewhere"); // somebody else's line on the work: a remark, not the answer (INV-3422)
  assert.equal(answer(id), undefined, "the choice still stands for the person it was put to");
  board.update(task.id, { note: "Yes" }, "alice");
  assert.equal(answer(id)?.status, 409);
});
