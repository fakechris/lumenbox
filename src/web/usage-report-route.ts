/**
 * `GET /api/usage-report` (INV-3563): the usage page's one read. The same window, filters and reader answer all of it —
 * the overview, or with `work` the runs of a routine, with `root` one piece of work's execution tree, with `node` the
 * calls of one execution in it — so what opens from a row adds up to the row. The caller has checked the role.
 */

import type { Orchestrator } from "../host/orchestrator.ts";
import type { Rates } from "../host/spend.ts";
import type { Access } from "../host/model-links.ts";
import { exportWork } from "../host/work-export.ts";
import { workTimeline } from "../host/work-timeline.ts";
import type { UsageLog } from "../host/usage.ts";
import { belowTurn, callsOf, executionsOf, rootOfTurn, DIMENSIONS, factsOf, goneFilters, HIDDEN, runsOfWork, treeOf, usageReport, type Dimension, type Filters, type Selection, type WorldNames } from "../host/usage-report.ts";
import { readsAll, type Reach, type Reader } from "./reach.ts";
import { workSources } from "./work-source.ts";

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

export function usageReportOf(params: URLSearchParams, usage: Pick<UsageLog, "everything"> & Partial<Pick<UsageLog, "calls">>, world: WorldNames, rates: Rates): unknown {
  const selection = selectionOf(params), record = usage.everything(selection.from), facts = factsOf([...record.sums, ...record.rows], world, selection.by, rates);
  const priced = Object.keys(rates).length > 0, work = params.get("work"), root = params.get("root"), node = params.get("node");
  // `gone`: no longer this reader's to see, or no longer on record, whatever the filters are. The page closes it instead of keeping its name.
  const gone = (of: (fact: (typeof facts)[number]) => boolean) => (facts.some(of) ? {} : { gone: true as const });
  if (root !== null && usage.calls && params.get("timeline") === "1") return workTimeline(executionsOf(facts, root), usage.calls);
  // The same executions as a trajectories file (INV-3593). Nothing of the work this reader may read: no file, and no word on whether it exists.
  if (root !== null && usage.calls && params.get("export") === "atif") {
    const made = exportWork(root, executionsOf(facts, root), usage.calls, Date.now());
    return made.left.executions === 0 ? { gone: true } : { file: made.lines.map(line => JSON.stringify(line)).join("\n") + "\n", left: made.left };
  }
  if (root !== null) return { ...gone(fact => root !== HIDDEN && ((fact.root === root && (node === null || fact.node === node)) || (node === null && fact.serves?.roots.includes(root) === true))),
    ...(node !== null ? callsOf(facts, selection, root, node, priced) : treeOf(facts, selection, root, priced)) };
  if (work !== null) return { ...gone(fact => fact.work === work && work !== HIDDEN), ...runsOfWork(facts, selection, work, priced) };
  const starts = facts.map(fact => fact.at).filter(at => !Number.isNaN(at)), detail = Date.parse(record.detailFrom ?? "");
  return {
    ...usageReport(facts, selection, dimension(params.get("group")), world, priced), timeZone: selection.timeZone, goneFilters: goneFilters(facts, selection.filters),
    /** Where the record starts, where single calls start, and whether anything before it is gone for good. */
    record: { ...(starts.length > 0 ? { from: starts.reduce((a, b) => Math.min(a, b)) } : {}), ...(!Number.isNaN(detail) ? { detailFrom: detail } : {}),
      cut: record.cut, damaged: record.damaged },
  };
}

/** Names and links for a report, each only of what this reader may see. The scheduler's list is asked once per read. */
export async function usageWorld(host: Pick<Orchestrator, "scheduler" | "tasks" | "bus" | "pendingWork">, who: Reader | undefined, reach: Pick<Reach, "agent" | "task">): Promise<WorldNames> {
  const routines = new Map((await host.scheduler.status({ includeListeners: true }).catch(() => [])).map(row => [host.scheduler.keyOf(row), row.name]));
  const all = readsAll(who), mayRead = (id: string) => all || reach.agent(id);
  const find = workSources(host, { agent: mayRead, task: task => all || reach.task(task) });
  return {
    all, mayRead, find,
    forkParent: (agentId, conversation) => host.pendingWork?.forks?.byChildConversation(agentId, conversation)?.parent,
    workName: ({ root, routine }) => (routine !== undefined ? routines.get(routine) ?? routine : root === undefined ? undefined : find(root)?.title),
  };
}

export async function usageReportFor(url: URL, host: Pick<Orchestrator, "usage"> & Parameters<typeof usageWorld>[0], who: Reader | undefined, reach: Parameters<typeof usageWorld>[2], rates: Rates): Promise<unknown> {
  return usageReportOf(url.searchParams, host.usage, await usageWorld(host, who, reach), rates);
}

/**
 * The calls of one turn, and what ran under it (INV-3591). The list of what ran is read off the usage record with the
 * same facts and the same reader as the usage page's tree, so the two name the same executions under the same parents.
 */
export function turnCallsOf(usage: Pick<UsageLog, "everything" | "calls">, world: WorldNames, turn: { agentId: string; conversation: string; turnId: string },
  reader: { principal?: string } | undefined, access: Access, timeline = false, job?: string) {
  const record = usage.everything(), facts = factsOf([...record.sums, ...record.rows], world, "when");
  // The whole piece of work this turn belongs to, on one time axis (INV-3592). A turn in no work this reader may see has none.
  if (timeline) return workTimeline(executionsOf(facts, rootOfTurn(facts, turn) ?? HIDDEN), usage.calls);
  // With `job`: the calls an engine made in that job, which the turn's own list leaves out.
  const { receipts, ...calls } = usage.calls.read(turn.agentId, turn.conversation, turn.turnId, reader, access, job);
  return { ...calls, ...belowTurn(facts, turn, receipts) };
}
