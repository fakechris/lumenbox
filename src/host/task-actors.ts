/**
 * Single source of truth for internal harness actors that write to task history.
 *
 * Separating "who triggered a change" (`TaskChange.by`) from "whether the note is a person's
 * own words, an agent's update, or system bookkeeping" (`TaskChange.origin`) prevents internal
 * audit/pursuit notes from masquerading as human replies even when triggered by a person.
 */

import type { DeliveryAction } from "./task-delivery.ts";
import type { TaskAgents } from "./task-agents.ts";
import type { Task } from "./tasks.ts";

export const AGING_ACTOR = "aging";
export const GOAL_GATE_ACTOR = "goal-gate";
export const PLAN_ACTOR = "plan";
export const SETTLE_ACTOR = "settle";

/** Explicit semantic origin of a task history entry. */
export type TaskChangeOrigin = "person" | "agent" | "system";

/**
 * Actors that write bookkeeping notes rather than human speech or agent reports.
 * Used when stamping `TaskChange.origin` and as a fallback for legacy history entries
 * written before `origin` existed.
 */
export const BOOKKEEPERS: ReadonlySet<string> = new Set([
  AGING_ACTOR,
  "audit-guard",
  "review-guard",
  "restart",
  "host",
  "channel",
  "outbox",
  PLAN_ACTOR,
  GOAL_GATE_ACTOR,
  SETTLE_ACTOR,
]);

/**
 * Actors permitted to move work through store gates on the assignee's behalf.
 * Includes `"web"` for legacy web-surface transitions; note `"web"` is NOT a bookkeeper.
 */
export const HARNESS_ACTORS: ReadonlySet<string> = new Set([
  "channel",
  "restart",
  "host",
  "web",
  "audit-guard",
  "review-guard",
  PLAN_ACTOR,
  SETTLE_ACTOR,
]);

export const isBookkeeper = (by: string): boolean => BOOKKEEPERS.has(by);

/**
 * Whether a person may close a task that an agent is the requester of and nobody is named to check (INV-2906).
 *
 * Such a task is listed for a person to review — its stage is `person/review`, and the page draws the
 * confirm button — yet none of its requester, assignee or reviewer is a person, so a gate that reads only
 * those three refuses whoever the card was put to, every time. Nobody else is its owner to be protected
 * from a colleague closing it (the reason a task of a person's own answers to that person alone), so the
 * people who can read it answer for it. An agent, and the host's own bookkeeping, still may not. Which
 * people can read it is the box's word, not the board's, so a door that takes a person's id asks the box too.
 */
export function peopleAnswerFor(task: Pick<Task, "requester" | "reviewerId">, by: string, agents: TaskAgents | undefined): boolean {
  return agents !== undefined && task.reviewerId === undefined && agents.has(task.requester) && !agents.has(by) && !isBookkeeper(by) && !HARNESS_ACTORS.has(by);
}

/**
 * Whether `by` may deliver on a task: submit it, ask for a check, hand it back — or accept it, which the
 * task's own people do, the harness may, and a person may for an agent's task nobody else is named to check.
 * The one gate every door reads (web, chat, tools): a card and the button under it cannot disagree with it.
 */
export function mayDeliverOn(task: Pick<Task, "requester" | "assigneeId" | "reviewerId">, by: string, action: DeliveryAction, agents: TaskAgents | undefined): boolean {
  if (action === "accept" && task.reviewerId !== undefined && task.reviewerId !== by && by === task.assigneeId) return false; // a named reviewer's word is not the assignee's own
  return [task.requester, task.assigneeId, task.reviewerId].includes(by) || HARNESS_ACTORS.has(by) || action === "accept" && peopleAnswerFor(task, by, agents);
}

export const resolveOrigin = (by: string, assigneeId: string | undefined, isAgent: boolean): TaskChangeOrigin =>
  isBookkeeper(by) ? "system" : by === assigneeId || isAgent ? "agent" : "person";

export const isChannelFailureBlock = (status: string, last: { by: string; note?: string } | undefined): boolean =>
  status === "blocked" && last?.by === "channel" && (last.note ?? "").startsWith("failed:");
