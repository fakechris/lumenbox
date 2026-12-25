/**
 * `GET /api/usage-report` (INV-3563): the usage page's one read. The same window, filters and reader answer all of it —
 * the overview, or with `work` the runs of a routine, with `root` one piece of work's execution tree, with `node` the
 * calls of one execution in it — so what opens from a row adds up to the row. The caller has checked the role.
 */

import type { Orchestrator } from "../host/orchestrator.ts";
import { readRunLedger } from "../host/routine-runs.ts";
import { scheduleLogPath } from "../host/schedule.ts";
import type { Rates } from "../host/spend.ts";
import type { Task } from "../host/tasks.ts";
import type { UsageLog } from "../host/usage.ts";
import { callsOf, DIMENSIONS, factsOf, goneFilters, HIDDEN, runsOfWork, treeOf, usageReport, type Dimension, type Filters, type Selection, type WorldNames } from "../host/usage-report.ts";

function zoneOf(asked: string | null): string {
  try { return new Intl.DateTimeFormat("en", { timeZone: asked || "UTC" }).resolvedOptions().timeZone; } catch { return "UTC"; }
}
const time = (value: string | null) => { const at = Number(value); return value && Number.isFinite(at) ? at : undefined; };
const dimension = (value: string | null): Dimension => DIMENSIONS.find(one => one === value) ?? "origin";

export function selectionOf(params: URLSearchParams): Selection {
  const filters: Filters = {};
  for (const one of DIMENSIONS) if (params.has(`f.${one}`)) filters[one] = params.getAll(`f.${one}`);
  const from = time(params.get("from")), to = time(params.get("to"));
  return { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}), timeZone: zoneOf(params.get("tz")), by: params.get("by") === "work" ? "work" : "when", filters };
}

export function usageReportOf(params: URLSearchParams, usage: Pick<UsageLog, "everything">, world: WorldNames, rates: Rates): unknown {
  const selection = selectionOf(params), record = usage.everything(), facts = factsOf([...record.sums, ...record.rows], world, selection.by, rates);
  const priced = Object.keys(rates).length > 0, work = params.get("work"), root = params.get("root"), node = params.get("node");
  // `gone`: no longer this reader's to see, or no longer on record, whatever the filters are. The page closes it instead of keeping its name.
  const gone = (of: (fact: (typeof facts)[number]) => boolean) => (facts.some(of) ? {} : { gone: true as const });
  if (root !== null) return { ...gone(fact => fact.root === root && root !== HIDDEN && (node === null || fact.node === node)),
    ...(node !== null ? callsOf(facts, selection, root, node, priced) : treeOf(facts, selection, root, priced)) };
  if (work !== null) return { ...gone(fact => fact.work === work && work !== HIDDEN), ...runsOfWork(facts, selection, work, priced) };
  const starts = facts.map(fact => fact.at).filter(at => !Number.isNaN(at)), detail = Date.parse(record.rows[0]?.at ?? "");
  return {
    ...usageReport(facts, selection, dimension(params.get("group")), world, priced), timeZone: selection.timeZone, goneFilters: goneFilters(facts, selection.filters),
    /** Where the record starts, where single calls start, and whether anything before it is gone for good. */
    record: { ...(starts.length > 0 ? { from: starts.reduce((a, b) => Math.min(a, b)) } : {}), ...(record.sums.length > 0 && !Number.isNaN(detail) ? { detailFrom: detail } : {}),
      cut: record.cut, damaged: record.damaged },
  };
}

/** Names and links for a report, each only of what this reader may see. The scheduler's list is asked once per read. */
export async function usageWorld(host: Pick<Orchestrator, "scheduler" | "tasks" | "bus" | "pendingWork">,
  reader: { agent: (id: string) => boolean; task: (task: Task) => boolean }): Promise<WorldNames> {
  const routines = new Map((await host.scheduler.status({ includeListeners: true }).catch(() => [])).map(row => [host.scheduler.keyOf(row), row.name]));
  let runs: Map<string, { routine: string; event: boolean; agent?: string }> | undefined;
  const runOf = (id: string) => {
    if (runs === undefined) {
      runs = new Map();
      for (const row of readRunLedger(scheduleLogPath())) {
        if (row.run === undefined) continue;
        const held = runs.get(row.run), agent = row.agent ?? held?.agent; // the run's lines name each other; not every one names its agent
        runs.set(row.run, { routine: row.slug, event: held?.event === true || row.trigger === "event", ...(agent !== undefined ? { agent } : {}) });
      }
    }
    return runs.get(id);
  };
  const tasks = new Map((host.tasks?.list() ?? []).flatMap(task => (task.workRoot ? [[task.workRoot.state.id, task] as const] : [])));
  return {
    mayRead: reader.agent,
    find: root => {
      const run = runOf(root);
      if (run) return { origin: run.event ? "event" : "routine", routine: run.routine, ...(run.agent !== undefined ? { mayRead: reader.agent(run.agent) } : {}) };
      const request = host.bus.workAttention?.byId(root), task = tasks.get(root);
      if (!request && !task) return undefined;
      return { origin: "request", mayRead: (!request || reader.agent(request.owner)) && (!task || reader.task(task)) };
    },
    forkParent: (agentId, conversation) => host.pendingWork?.forks?.byChildConversation(agentId, conversation)?.parent,
    workName: ({ root, routine }) => (routine !== undefined ? routines.get(routine) ?? routine : tasks.get(root ?? "")?.title),
  };
}
