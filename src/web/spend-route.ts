/**
 * `GET /api/spend` (moved out of server.ts for INV-3346): spend by day with the tasks it went on, or one task's or one
 * work's spend. The caller has checked the role.
 *
 * A role is not the right to read: a box is the boundary for Admins too (reach.ts, INV-3567). What this reader may not
 * read stays in every total and loses its names; a task that is not theirs answers as one that does not exist.
 */

import type { IncomingMessage } from "node:http";
import type { Orchestrator } from "../host/orchestrator.ts";
import { costOfTasks, dayOf, spendByDay, summariseSpend, type Rates } from "../host/spend.ts";
import type { Task, TaskStore } from "../host/tasks.ts";
import type { UsageLog } from "../host/usage.ts";
import { tr } from "../i18n/messages.ts";
import { apiError } from "./api-error.ts";
import { requestLocaleOf } from "./page-locale.ts";
import { readsAll, type Reach, type Reader } from "./reach.ts";
import { workSources } from "./work-source.ts";

const runsOf = (task: { history: { run?: string }[] }) => [...new Set(task.history.map(change => change.run).filter(run => run !== undefined))];

export interface SpendReader {
  agent: (id: string) => boolean;
  task: (task: Task) => boolean;
  /** Whether a work id is theirs to open, by its own record (work-source.ts). */
  work: (id: string) => boolean;
  /** What stands in the place of a name this reader may not read, in their language. */
  hidden: string;
}

function spendReader(who: Reader | undefined, reach: Pick<Reach, "agent" | "task">, host: Parameters<typeof workSources>[0], req: IncomingMessage): SpendReader {
  const all = readsAll(who), sourceOf = workSources(host, reach);
  return { agent: id => all || reach.agent(id), task: task => all || reach.task(task), work: id => all || sourceOf(id)?.mayRead === true,
    hidden: tr("ui.app.spend-not-yours", requestLocaleOf(req)) };
}

export function spendResponse(url: URL, usage: Pick<UsageLog, "since" | "compacted">, tasks: Pick<TaskStore, "get" | "list"> | undefined, rates: Rates, reader: SpendReader): { status: number; body: unknown } {
  const readable = new Map<string, boolean>();
  const mayRead = (id: string) => { if (!readable.has(id)) readable.set(id, reader.agent(id)); return readable.get(id)!; };
  const records = usage.since(0, Number.MAX_SAFE_INTEGER).map(record =>
    mayRead(record.agentId) ? record : { ...record, agentName: reader.hidden, box: reader.hidden, door: reader.hidden });
  const day = url.searchParams.get("day") ?? undefined;
  const work = url.searchParams.get("work") ?? undefined;
  const taskId = url.searchParams.get("task") ?? undefined;

  // Drill-down: one task, through the turns its own board history recorded.
  if (taskId !== undefined) {
    const task = tasks?.get(taskId);
    if (task === undefined || !reader.task(task)) return { status: 404, body: apiError("task-unknown", { task: taskId }) };
    return { status: 200, body: {
      report: summariseSpend(records, { turnIds: runsOf(task), rates, compacted: usage.compacted() }),
      task: { id: task.id, title: task.title, status: task.status, history: task.history },
    } };
  }

  // Somebody else's work, and work nobody can say whose it is, are not told apart from none: neither an id nor a colleague
  // who helped opens what it cost.
  if (work !== undefined) {
    const from = reader.work(work) ? records : records.filter(record => record.workId !== work);
    return { status: 200, body: { report: summariseSpend(from, { workId: work, rates, compacted: usage.compacted() }) } };
  }

  const inDay = day === undefined ? records : records.filter(record => dayOf(record) === day);
  const all = tasks?.list() ?? [], mine = all.filter(reader.task), others = all.filter(task => !mine.includes(task));
  const costed = costOfTasks(mine.map(task => ({ id: task.id, title: task.title, status: task.status, runs: runsOf(task) })), inDay, rates);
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
    // Not this reader's: how many, and what they used in the same window. The total above has it.
    ...(others.length > 0 ? { tasksRestricted: { n: others.length, totals: summariseSpend(inDay, { turnIds: others.flatMap(runsOf), rates }).totals } } : {}),
  } };
}

export function spendFor(url: URL, host: Pick<Orchestrator, "usage" | "tasks" | "bus">, who: Reader | undefined, reach: Pick<Reach, "agent" | "task">, rates: Rates, req: IncomingMessage): { status: number; body: unknown } {
  return spendResponse(url, host.usage, host.tasks, rates, spendReader(who, reach, host, req));
}
