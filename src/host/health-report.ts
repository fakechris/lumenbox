/**
 * How the work went over time, from the facts on record (docs/136): one selection of them, added up differently.
 *
 * As on the usage page, who may see what is settled first: a fact whose agent the reader may not read keeps its counts and
 * loses its names. What has no known end is counted apart, and is in no rate. Nothing here says the work was good: a turn
 * that finished may have been wrong, and a tool that failed may have been the right thing to try.
 */

import type { CallSum, ToolSum } from "./call-history.ts";
import type { RunFact, TurnEnding, TurnFact, WaitEnd, WaitFact, WaitKind } from "./health-records.ts";
import { addTime, addTimings, spreadOf, type Spread, type Timings } from "./timings.ts";
import { calendar, HIDDEN } from "./usage-report.ts";

export interface HealthFacts { turns: TurnFact[]; calls: CallSum[]; tools: ToolSum[]; waits: WaitFact[]; runs: RunFact[] }
export interface HealthSelection { from: number; to?: number; timeZone: string; agent?: string }
export interface HealthNames {
  /** This reader reads everything, also what no record says the owner of. */
  all: boolean;
  mayRead: (agentId: string) => boolean;
  /** A tool of LumenBox's own. Its name says nothing about whoever used it; a connector's can. */
  ownTool: (name: string) => boolean;
  routineName: (key: string) => string | undefined;
}

/** What a tool the model made up is listed as: its name was the model's text. */
export const NOT_OFFERED = "(not offered)";
const RANKED = 50;

/** Takes away, before anything is added up, the names this reader may not read. */
export function visibleTo(facts: HealthFacts, names: HealthNames): HealthFacts {
  const known = new Map<string, boolean>();
  const seen = (id: string | undefined) => {
    if (names.all) return true;
    if (id === undefined) return false;
    if (!known.has(id)) known.set(id, names.mayRead(id));
    return known.get(id)!;
  };
  const cover = <T extends { agentId?: string }>(fact: T): T => (seen(fact.agentId) ? fact : { ...fact, agentId: HIDDEN });
  return {
    turns: facts.turns.map(cover), calls: facts.calls.map(cover), waits: facts.waits.map(cover),
    tools: facts.tools.map(fact => (seen(fact.agentId) ? fact : { ...fact, agentId: HIDDEN, ...(fact.tool !== undefined && !names.ownTool(fact.tool) ? { tool: HIDDEN } : {}) })),
    runs: facts.runs.map(fact => (seen(fact.agentId) ? fact : { ...fact, agentId: HIDDEN, routine: HIDDEN })),
  };
}

const sumOf = (counts: Record<string, number>) => Object.values(counts).reduce((all, n) => all + n, 0);
/** Failed over everything whose result is known to be one or the other. Absent when there is none. */
const rate = (failed: number, known: number): { rate?: number } => (known > 0 ? { rate: failed / known } : {});

function grouped<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) { const key = keyOf(item), held = groups.get(key); if (held) held.push(item); else groups.set(key, [item]); }
  return groups;
}
/** The first rows of a list, and how many more there are with what they count: the two together are the total. */
function firstOf<T>(rows: T[], countOf: (row: T) => number): { rows: T[]; rest: { n: number; count: number } } {
  const rest = rows.slice(RANKED);
  return { rows: rows.slice(0, RANKED), rest: { n: rest.length, count: rest.reduce((all, row) => all + countOf(row), 0) } };
}

export interface TurnFigures { total: number; finished: number; stopped: number; failed: number; unknown: number; running: number; time: Spread }
function turnFigures(turns: readonly TurnFact[]): TurnFigures {
  const ends: Record<TurnEnding, number> = { finished: 0, stopped: 0, failed: 0, unknown: 0, running: 0 }, times: Timings = {};
  for (const turn of turns) { ends[turn.end]++; if (turn.ms !== undefined) addTime(times, turn.ms); }
  return { total: turns.length, ...ends, time: spreadOf(times) };
}

export interface CallFigures { calls: number; failed: number; cancelled: number; unknown: number; rate?: number; firstText: Spread; took: Spread }
function callFigures(sums: readonly CallSum[]): CallFigures {
  const ended: Record<string, number> = {}, firstText: Timings = {}, took: Timings = {};
  let calls = 0;
  for (const sum of sums) {
    calls += sum.calls;
    for (const [how, n] of Object.entries(sum.ended)) ended[how] = (ended[how] ?? 0) + n;
    addTimings(firstText, sum.firstText); addTimings(took, sum.took);
  }
  // Running out of time is the call failing. A call somebody cut short is neither one thing nor the other.
  const failed = (ended.failed ?? 0) + (ended.timeout ?? 0);
  return { calls, failed, cancelled: ended.cancelled ?? 0, unknown: calls - sumOf(ended), ...rate(failed, failed + (ended.completed ?? 0)), firstText: spreadOf(firstText), took: spreadOf(took) };
}

export interface ToolFigures { calls: number; failed: number; refused: number; asked: number; notRun: number; unknown: number; rate?: number; took: Spread }
function toolFigures(sums: readonly ToolSum[]): ToolFigures {
  const ended: Record<string, number> = {}, took: Timings = {};
  let calls = 0;
  for (const sum of sums) {
    calls += sum.calls;
    for (const [how, n] of Object.entries(sum.ended)) ended[how] = (ended[how] ?? 0) + n;
    addTimings(took, sum.took);
  }
  const { ok = 0, failed = 0, refused = 0, waiting = 0, not_run: notRun = 0 } = ended;
  return { calls, failed, refused, asked: waiting, notRun, unknown: calls - ok - failed - refused - waiting - notRun, ...rate(failed, ok + failed), took: spreadOf(took) };
}

export type WaitFigures = Record<WaitEnd, number> & { total: number; time: Spread };
function waitFigures(waits: readonly WaitFact[]): WaitFigures {
  const ends: Record<WaitEnd, number> = { answered: 0, refused: 0, expired: 0, withdrawn: 0, waiting: 0 }, times: Timings = {};
  for (const wait of waits) { ends[wait.end]++; if (wait.ms !== undefined && (wait.end === "answered" || wait.end === "refused")) addTime(times, wait.ms); }
  return { total: waits.length, ...ends, time: spreadOf(times) };
}

export interface RunFigures { runs: number; done: number; partial: number; failed: number; blocked: number; unknown: number; running: number; skipped: number; time: Spread }
function runFigures(facts: readonly RunFact[]): RunFigures {
  const sum = { done: 0, partial: 0, failed: 0, blocked: 0, unknown: 0, running: 0, skipped: 0 }, times: Timings = {};
  for (const { outcome, ms } of facts) {
    switch (outcome) {
      case "done": case "noop": sum.done++; break;
      case "partial": case "failed": case "blocked": case "running": case "skipped": sum[outcome]++; break;
      case "unreported": case "interrupted": sum.unknown++; break;
      case "observed": case "unchanged": case "ended": continue; // no run was due, or it was only watched
    }
    if (outcome !== "skipped" && ms !== undefined) addTime(times, ms);
  }
  return { runs: sum.done + sum.partial + sum.failed + sum.blocked + sum.unknown + sum.running, ...sum, time: spreadOf(times) };
}

export function healthReport(every: HealthFacts, selection: HealthSelection, names: HealthNames) {
  const { from, to = Infinity, agent } = selection, seen = visibleTo(every, names);
  const inTime = <T extends { at: number | string }>(facts: readonly T[]) => facts.filter(({ at }) => { const time = typeof at === "number" ? at : Date.parse(at); return time >= from && time < to; });
  const timed = { turns: inTime(seen.turns), calls: inTime(seen.calls), tools: inTime(seen.tools), waits: inTime(seen.waits), runs: inTime(seen.runs) };
  const mine = <T extends { agentId?: string }>(facts: readonly T[]) => (agent === undefined ? facts : facts.filter(fact => fact.agentId === agent));
  const turns = mine(timed.turns), own = mine(timed.calls).filter(sum => !sum.aside), tools = mine(timed.tools), waits = mine(timed.waits), runs = mine(timed.runs);

  const { step, names: steps, nameOf } = calendar(from, Math.max(from, Math.min(to, Date.now()) - 1), selection.timeZone);
  const turnsAt = grouped(turns, turn => nameOf(turn.at)), callsAt = grouped(own, sum => nameOf(Date.parse(sum.at)));
  const why = [...grouped(turns.filter(turn => turn.why !== undefined), turn => `${turn.end} ${turn.why}`).values()]
    .map(of => ({ end: of[0]!.end, why: of[0]!.why!, n: of.length })).sort((a, b) => b.n - a.n);
  const agents = [...grouped(timed.turns, turn => turn.agentId)].map(([value, of]) => ({ value, turns: of.length })).sort((a, b) => b.turns - a.turns);
  const everybody = new Set([...seen.turns, ...seen.calls, ...seen.waits, ...seen.runs].map(fact => fact.agentId));

  return {
    turns: turnFigures(turns), why,
    calls: callFigures(own),
    trend: { step, points: steps.map(at => {
      const { finished, stopped, failed, unknown, running, time } = turnFigures(turnsAt.get(at) ?? []);
      return { at, finished, stopped, failed, unknown: unknown + running, turn: time, firstText: callFigures(callsAt.get(at) ?? []).firstText };
    }) },
    models: firstOf([...grouped(own, sum => JSON.stringify([sum.provider, sum.model])).values()]
      .map(of => ({ provider: of[0]!.provider, model: of[0]!.model, ...callFigures(of) })).sort((a, b) => b.calls - a.calls), row => row.calls),
    tools: { all: toolFigures(tools), ...firstOf([...grouped(tools, sum => sum.tool ?? NOT_OFFERED)]
      .map(([tool, of]) => ({ tool, ...toolFigures(of) })).sort((a, b) => b.calls - a.calls), row => row.calls) },
    waits: { all: waitFigures(waits), rows: (["approval", "question", "secret", "desktop"] satisfies WaitKind[])
      .map(kind => ({ kind, ...waitFigures(waits.filter(wait => wait.kind === kind)) })).filter(row => row.total > 0) },
    routines: { all: runFigures(runs), ...firstOf([...grouped(runs, run => run.routine)].map(([routine, of]) => {
      const name = routine === HIDDEN ? undefined : names.routineName(routine);
      return { routine, ...(name !== undefined ? { name } : {}), ...runFigures(of) };
    }).filter(row => row.runs + row.skipped > 0).sort((a, b) => b.failed - a.failed || b.runs - a.runs), row => row.runs) },
    agents,
    /** The agent asked for is no longer this reader's to see, or on record nowhere: the page drops it instead of keeping its name. */
    ...(agent !== undefined && !everybody.has(agent) ? { gone: true as const } : {}),
  };
}
