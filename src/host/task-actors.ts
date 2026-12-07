/**
 * Single source of truth for internal harness actors that write to task history.
 *
 * Separating "who triggered a change" (`TaskChange.by`) from "whether the note is a person's
 * own words, an agent's update, or system bookkeeping" (`TaskChange.origin`) prevents internal
 * audit/pursuit notes from masquerading as human replies even when triggered by a person.
 */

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

export const resolveOrigin = (by: string, assigneeId: string | undefined, isAgent: boolean): TaskChangeOrigin =>
  isBookkeeper(by) ? "system" : by === assigneeId || isAgent ? "agent" : "person";

export const isChannelFailureBlock = (status: string, last: { by: string; note?: string } | undefined): boolean =>
  status === "blocked" && last?.by === "channel" && (last.note ?? "").startsWith("failed:");
