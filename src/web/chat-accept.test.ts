/**
 * A chat's word of acceptance is decided by the page's rule, not by a copy of half of it (INV-2931).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { settleDelivered, type SettleWorld } from "../host/review-settle.ts";
import { TaskStore } from "../host/tasks.ts";
import { acceptFromChat, type ChatAcceptWorld } from "./chat-accept.ts";
import { resultView } from "./task-delivery-routes.ts";

const agents = new Set(["bob"]), isAgent = (id: string) => agents.has(id);
const manual = { running: () => false, checked: () => false, authorized: () => false };
/** Chat accounts and the roster people who hold them. `feishu:guest` is on nobody's roster entry. */
const roster = new Map([["feishu:ou_lee", "lee"], ["feishu:ou_sam", "sam"], ["feishu:ou_chris", "chris"]]);

/** One delivered task waiting for a person, on a board whose agent Bob lives in a box only Lee and Chris are in. */
function world(shape: { requester: string }): { at: ChatAcceptWorld & { board: TaskStore }; taskId: string } {
  const board = new TaskStore(null);
  board.agents = { has: isAgent };
  const task = board.create({ title: "retire the stale alert rules", requester: shape.requester, assigneeId: "bob", signOff: true })!;
  board.update(task.id, { status: "doing" }, "bob");
  board.deliveryCommand(task.id, "submit", "bob", { evidence: ["3 rules retired"] });
  const settle: SettleWorld = { board, isAgent, checking: () => false, checks: manual };
  settleDelivered(board, task.id, settle);
  assert.equal(board.get(task.id)!.status, "review");
  return {
    taskId: task.id,
    at: {
      board,
      principals: {
        resolve: identity => ({ id: roster.get(identity) ?? identity }) as ReturnType<ChatAcceptWorld["principals"]["resolve"]>,
        isKnown: identity => roster.has(identity),
        installation: () => ({ mode: "organisation" }),
      },
      registry: { boxById: id => (id === "box-1" ? { members: ["lee", "chris"] } : undefined), has: isAgent, boxOf: () => ({ id: "box-1" }) },
      unavailable: () => new Set<string>(),
    },
  };
}

test("an agent's own result is not ended from a chat by someone who cannot reach its agents, though the board alone would take it", () => {
  const { at, taskId } = world({ requester: "bob" });
  // What the chat door asked before: the board, which names nobody in particular for an agent's own task.
  assert.equal(at.board.mayDeliver(at.board.get(taskId)!, "sam", "accept"), true, "the board's half of the rule says yes to anyone");
  assert.equal(acceptFromChat(at, taskId, "feishu:ou_sam"), "not_review", "the word is ordinary chat: Sam is not in the box");
  assert.equal(acceptFromChat(at, taskId, "feishu:guest"), "not_review", "nor is an account nobody on the roster holds");
  assert.equal(at.board.get(taskId)!.status, "review", "and nothing was ended");
  assert.equal(acceptFromChat(at, taskId, "feishu:ou_lee"), "done", "a member of the box may");
  assert.equal(at.board.get(taskId)!.status, "done");
});

test("for every sender, the chat takes the word exactly when the page would draw them Confirm", () => {
  for (const requester of ["bob", "chris"]) {
    for (const identity of ["feishu:ou_lee", "feishu:ou_sam", "feishu:ou_chris", "feishu:guest"]) {
      const { at, taskId } = world({ requester });
      const by = roster.get(identity) ?? identity;
      const inBox = (agentId: string) => isAgent(agentId) && ["lee", "chris"].includes(by);
      const offered = resultView(at.board.get(taskId)!, by, { board: at.board, isAgent, checks: manual, mayReadAgent: inBox }).mayAccept;
      assert.equal(acceptFromChat(at, taskId, identity) === "done", offered, `${requester}'s task · ${identity}`);
    }
  }
});

test("a task that is not waiting to be accepted, or does not exist, is said so and left alone", () => {
  const { at, taskId } = world({ requester: "chris" });
  assert.equal(acceptFromChat(at, "T-nope", "feishu:ou_chris"), "unknown");
  assert.equal(acceptFromChat({ ...at, board: undefined }, taskId, "feishu:ou_chris"), "unknown");
  assert.equal(acceptFromChat(at, taskId, "feishu:ou_chris"), "done");
  assert.equal(acceptFromChat(at, taskId, "feishu:ou_chris"), "not_review", "already accepted: the word is chat");
});
