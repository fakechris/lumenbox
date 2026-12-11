/**
 * A word of acceptance said in a chat ("可以"), decided by the rule the page's Confirm is drawn from (INV-2931).
 *
 * The chat door used to ask the board alone whether the sender may accept, which is half of the page's rule: a person
 * who may close an agent's task only because nobody is named to check it must also reach the agents it belongs to
 * (`mayAcceptResult`, task-delivery-routes.ts). A sender outside that box could end such a task from a chat while the
 * page drew them no button. Both doors now ask the one function, with the reach the page gives the same person
 * (reach.ts), and the acceptance itself is the delivery command the page sends.
 */

import type { Principals } from "../host/principals.ts";
import type { TaskStore } from "../host/tasks.ts";
import { type ReachWorld, reachOf, readerOf } from "./reach.ts";
import { mayAcceptResult } from "./task-delivery-routes.ts";

export interface ChatAcceptWorld {
  board: TaskStore | undefined;
  principals: Pick<Principals, "resolve" | "isKnown" | "installation">;
  registry: Pick<ReachWorld, "boxById"> & { has(agentId: string): boolean; boxOf(agentId: string): { id: string } };
  unavailable: ReachWorld["unavailable"];
}

/** "done" when it closed; "not_review" when the task does not wait on this sender, and the word was ordinary chat. */
export function acceptFromChat(world: ChatAcceptWorld, taskId: string, identity: string): "done" | "not_review" | "unknown" {
  const { board, principals, registry } = world, task = board?.get(taskId);
  if (board === undefined || task === undefined) return "unknown";
  const by = principals.resolve(identity).id;
  const reach = reachOf(() => readerOf(principals, identity), { boxById: id => registry.boxById(id), unavailable: world.unavailable, boxIdOf: id => (registry.has(id) ? registry.boxOf(id).id : undefined) });
  if (!mayAcceptResult(task, by, { board, mayReadAgent: reach.agent })) return "not_review";
  return board.deliveryCommand(taskId, "accept", by, { note: "验收通过" })?.task.status === "done" ? "done" : "not_review";
}
