import { envNumber } from "../config.ts";
import { dueOf } from "./task-fields.ts";
import { putOffLast } from "./task-meaning.ts";
import type { Task } from "./tasks.ts";

export const TASK_IDLE_MS = envNumber("AGENTBOX_TASKS_IDLE_DAYS", 7) * 24 * 3_600_000;
export const TASK_NUDGE_GAP_MS = envNumber("AGENTBOX_TASKS_NUDGE_HOURS", 48) * 3_600_000;
export const TASK_NUDGES_BEFORE_ARCHIVE = 2;
// A goal never ages out, but after the cap it is asked about less often (INV-768).
export const GOAL_QUIET_FACTOR = envNumber("AGENTBOX_TASKS_GOAL_QUIET_FACTOR", 4);

export function snoozesNudge(task: Task, changes: { snoozeUntil?: string | null }): boolean {
  // Who pressed (`operator`) is about the write, not a change to the task: a put-off that carries it is still only a put-off.
  return !!task.aging?.nudges && changes.snoozeUntil != null &&
    Object.keys(changes).filter(key => key !== "operator").length === 1 && dueOf(changes.snoozeUntil) !== undefined;
}

export function ageingClockAt(task: Task): number {
  if (!task.aging) return -Infinity;
  const last = Date.parse(task.aging.lastNudgedAt);
  // A postponed reminder gets its full answer window after it is visible again.
  return task.aging.nudges > 0 && task.snoozeUntil ? Math.max(last, Date.parse(task.snoozeUntil)) : last;
}

export function idleAfterSnooze(task: Task): boolean {
  if (task.snoozeUntil === undefined || task.aging?.reason !== "idle" || task.aging.nudges === 0) return false;
  // A snooze is a recent edit, not new work. Anything its agent or a person does later gets a fresh idle window; the host's own
  // lines do not (`putOffAt` against `actedAt`, task-meaning.ts).
  return putOffLast(task);
}

export const ageingArchivable = (task: Task, t: number): boolean =>
  task.goal === undefined && (task.status === "open" || task.status === "doing") &&
  task.waitingOn === undefined && (task.due === undefined || Date.parse(task.due) < t);
