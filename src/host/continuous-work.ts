/**
 * What "runs continuously" changes for an organisation agent (INV-3001): an ordinary budget is a
 * line the admins are told about, not a place the work stops. The decision whether the agent runs
 * this way is SpendLimits.alertsOnly (organisation server, not put back on stopping lines by an
 * Admin); this module only says what each line does under it, so turn.ts and goal-loop.ts ask one
 * question in one place.
 *
 * What still stops a continuous agent is elsewhere and unchanged: a person's stop or pause, the
 * policy gates and grants, the emergency token ceiling (policy-limits.ts), and the stuck checks
 * (the repeat replay in turn-budget.ts, the loop detector in turn-loop.ts, the stall and anti-spin
 * counters in goal-loop.ts).
 */

import type { SpendLimits } from "./spend-limits.ts";

type Lines = Pick<SpendLimits, "alertsOnly" | "alertOnce">;

/** One alert per Goal per day while it stays over its budget. */
const GOAL_ALERT_HOURS = 24;

/**
 * A Goal has reached the budget a person set on it. Under continuous running the admins are told
 * once a day and the Goal goes on (true); otherwise false, and the caller stops as it always did.
 */
export function goalBudgetOnlyAlerts(lines: Lines | undefined, agentId: string | undefined, taskId: string, budget: number): boolean {
  if (agentId === undefined || lines?.alertsOnly(agentId) !== true) return false;
  lines.alertOnce(`goal ${taskId}`, GOAL_ALERT_HOURS, `Goal ${taskId} has reached its budget (${budget}). On this organisation the work continues; /goal pause stops it, /goal budget raises the line.`);
  return true;
}

/** goalBudgetOnlyAlerts as the Goal loop asks it, for the lines the server sets later (GoalLoopDeps.budgetOnlyAlerts). */
export function goalBudgetAlerts(lines: () => Lines | undefined): (task: { id: string; assigneeId?: string }, budget: number) => boolean {
  return (task, budget) => goalBudgetOnlyAlerts(lines(), task.assigneeId, task.id, budget);
}
