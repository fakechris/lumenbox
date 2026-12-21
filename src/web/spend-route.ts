/**
 * `GET /api/spend` (moved out of server.ts for INV-3346): spend by day with the tasks it went on, or one task's or one
 * work's spend. The caller has checked the role.
 */

import { costOfTasks, dayOf, spendByDay, summariseSpend, type Rates } from "../host/spend.ts";
import type { TaskStore } from "../host/tasks.ts";
import type { UsageLog } from "../host/usage.ts";
import { apiError } from "./api-error.ts";

const runsOf = (task: { history: { run?: string }[] }) => [...new Set(task.history.map(change => change.run).filter(run => run !== undefined))];

export function spendResponse(url: URL, usage: Pick<UsageLog, "since" | "compacted">, tasks: TaskStore | undefined, rates: Rates): { status: number; body: unknown } {
  const records = usage.since(0, Number.MAX_SAFE_INTEGER);
  const day = url.searchParams.get("day") ?? undefined;
  const work = url.searchParams.get("work") ?? undefined;
  const taskId = url.searchParams.get("task") ?? undefined;

  // Drill-down: one task, through the turns its own board history recorded.
  if (taskId !== undefined) {
    const task = tasks?.get(taskId);
    if (task === undefined) return { status: 404, body: apiError("task-unknown", { task: taskId }) };
    return { status: 200, body: {
      report: summariseSpend(records, { turnIds: runsOf(task), rates, compacted: usage.compacted() }),
      task: { id: task.id, title: task.title, status: task.status, history: task.history },
    } };
  }

  if (work !== undefined) return { status: 200, body: { report: summariseSpend(records, { workId: work, rates, compacted: usage.compacted() }) } };

  const inDay = day === undefined ? records : records.filter(record => dayOf(record) === day);
  const costed = costOfTasks((tasks?.list() ?? []).map(task => ({ id: task.id, title: task.title, status: task.status, runs: runsOf(task) })), inDay, rates);
  return { status: 200, body: {
    days: spendByDay(records, rates),
    day: day ?? null,
    report: summariseSpend(records, { ...(day !== undefined ? { day } : {}), rates, compacted: usage.compacted() }),
    // Costed against the same window the report covers, so the rows and the total
    // are answers to one question rather than two.
    tasks: costed.filter(cost => !cost.unknown || day === undefined),
    // How many were dropped, and why. Filtering them away silently makes a day with
    // nothing costable read as a day with no tasks, which is a different claim.
    tasksHidden: day === undefined ? 0 : costed.filter(cost => cost.unknown).length,
  } };
}
