/**
 * One piece of work on one real time axis (INV-3592): every execution a row, its model calls and tool calls where they
 * began and for as long as they took. Who ran under whom is the usage record's to say (usage-report.ts `executionsOf`);
 * this adds the times the call record holds for each of them and nothing else. It holds no text.
 *
 * Nothing is placed by guessing. A call with no end on record has a start and no length. A tool an engine ran itself has
 * a ceiling and says so. An execution whose starting tool call is not on record says that, and is hung under no call.
 */

import { contextView, type ContextView } from "./context-view.ts";
import type { ModelCalls } from "./model-calls.ts";
import type { Below, RowRecord } from "./usage-report.ts";

type Call = ReturnType<ModelCalls["read"]>["calls"][number];

export interface TimelineSpan {
  /** `wait`: a tool call that mostly stood still for a person, or the time an approval took to be answered. */
  kind: "model" | "tool" | "wait";
  at: number;
  /** Absent when no end is on record: still running, or the host went down under it. */
  ms?: number;
  /** The length is a ceiling nobody measured under (an engine's own tool). */
  atMost?: true;
  /** The model call it is, or that asked for it, and that call's turn: what opens its details. */
  call: string; turn: string;
  name?: string; status?: string;
  /** Of `ms`, the time it stood still for a person. When within the call is not on record. */
  waitedMs?: number;
}

export interface TimelineRow extends Below {
  /** Empty for what this reader may not read, and for an execution with no call details on record. */
  spans: TimelineSpan[];
  /** When the parent's tool call that started it began. Absent at the top, and when that call is not on record. */
  from?: number;
  /** It has a parent and no starting tool call on record: listed apart, under no call. */
  noStart?: true;
  /** Calls of it are missing from the call record. */
  partial?: true;
  /** Where its calls are read: the agent and conversation, and for an engine its job. Absent for what this reader may not read. */
  where?: { agentId: string; conversation: string; job?: string };
}

export interface WorkTimeline {
  rows: TimelineRow[];
  truncated: boolean;
  /** First start and last known end of anything drawn. Absent when nothing has a time. */
  from?: number; to?: number;
  /** Where the time went and the longest single step, by the context view's own reckoning (context-view.ts). */
  time: ContextView["time"];
  slowest?: ContextView["slowest"];
  partial: boolean;
}

const known = (value: number | undefined): value is number => typeof value === "number" && Number.isFinite(value);

function spansOf(call: Call): TimelineSpan[] {
  const spans: TimelineSpan[] = [], base = { call: call.id, turn: call.turnId ?? "" }, ms = call.result?.durationMs;
  spans.push({ kind: "model", at: call.at, ...(known(ms) ? { ms } : {}), ...base, name: call.model, ...(call.result?.status ? { status: call.result.status } : {}) });
  for (const tool of call.tools ?? []) {
    if (tool.status === "not_run" || !known(tool.at)) continue;
    const named = { ...base, ...(tool.name ? { name: tool.name } : {}), ...(tool.status ? { status: tool.status } : {}) };
    const waited = tool.waitedMs ?? 0, ran = known(tool.ms) ? tool.ms + waited : undefined;
    if (ran !== undefined) spans.push({ kind: waited > ran / 2 ? "wait" : "tool", at: tool.at, ms: ran, ...named, ...(waited > 0 ? { waitedMs: waited } : {}) });
    else if (known(tool.atMostMs)) spans.push({ kind: "tool", at: tool.at, ms: tool.atMostMs, atMost: true, ...named });
    else spans.push({ kind: "tool", at: tool.at, ...named });
    // An approval is asked for when the call ends on it; how long the answer took is its own record.
    if (tool.answer && ran !== undefined) spans.push({ kind: "wait", at: tool.at + ran, ms: tool.answer.waitedMs, ...named, status: tool.answer.how });
  }
  return spans;
}

export type WorkCall = Call;
type Tool = NonNullable<Call["tools"]>[number];

/**
 * The calls on record of each execution this reader may read, by the row's id: the one reading of the call record for a
 * piece of work, which the time axis and the exported file both use. One read of a conversation serves every execution in it.
 */
export function callsOfWork(records: ReadonlyMap<string, RowRecord>, calls: Pick<ModelCalls, "read">): { mine: Map<string, Call[]>; every: Call[]; partial: boolean } {
  const read = new Map<string, ReturnType<ModelCalls["read"]>>(), every: Call[] = [], mine = new Map<string, Call[]>();
  let partial = false;
  for (const [id, record] of records) {
    const key = JSON.stringify([record.agentId, record.conversation, record.job ?? null]);
    if (!read.has(key)) read.set(key, calls.read(record.agentId, record.conversation, undefined, undefined, undefined, record.job));
    const got = read.get(key)!, turns = new Set(record.turns);
    const own = record.job !== undefined ? got.calls : got.calls.filter(call => call.turnId !== undefined && turns.has(call.turnId));
    mine.set(id, own);
    every.push(...own);
    partial ||= got.partial;
  }
  return { mine, every, partial };
}

/**
 * The tool calls of its parent that started an execution, earliest first: the one answer to "where was it started", which
 * the time axis and the exported file both use. A start is the parent's turn and the tool call's id, as the usage record
 * names them (usage-source.ts), looked for in the parent's own calls and nowhere else. A provider may hand out the same
 * call id in two turns, so the id alone names nothing. When the record does not single out one tool call (no id, a turn
 * whose calls are not on record, the same id twice in what is named) that start has none: said, never picked.
 */
export function startsOf(started: Below["started"], parent: readonly Call[] | undefined): { call: Call; tool: Tool }[] {
  const found = new Map<Tool, { call: Call; tool: Tool }>();
  for (const start of started) {
    if (start.step === undefined) continue;
    const hits = (parent ?? []).filter(call => start.turn === undefined || call.turnId === start.turn)
      .flatMap(call => (call.tools ?? []).filter(tool => tool.use === start.step).map(tool => ({ call, tool })));
    if (hits.length === 1) found.set(hits[0]!.tool, hits[0]!);
  }
  const when = (one: { tool: Tool }) => (known(one.tool.at) ? one.tool.at : Number.POSITIVE_INFINITY);
  return [...found.values()].sort((a, b) => when(a) - when(b));
}

/**
 * Whether calls of an execution are missing from the call record: the usage record counts more of them than it holds.
 * What the host makes for itself beside a turn (a call with a purpose) is not one of the usage record's.
 */
export const callsMissing = (row: Pick<Below, "calls">, own: readonly Call[]): boolean => row.calls > own.filter(call => call.purpose === undefined).length;

export function workTimeline(executions: { rows: Below[]; truncated: boolean; records: Map<string, RowRecord> }, calls: Pick<ModelCalls, "read">): WorkTimeline {
  const { mine, every, partial } = callsOfWork(executions.records, calls);
  const rows = executions.rows.map((row): TimelineRow => {
    const own = mine.get(row.id), spans = (own ?? []).flatMap(spansOf).sort((a, b) => a.at - b.at);
    const from = row.parent === undefined ? undefined : startsOf(row.started, mine.get(row.parent)).map(one => one.tool.at).find(known);
    const record = executions.records.get(row.id);
    const where = record && { agentId: record.agentId, conversation: record.conversation, ...(record.job !== undefined ? { job: record.job } : {}) };
    return { ...row, spans, ...(where ? { where } : {}), ...(from !== undefined ? { from } : row.parent !== undefined && own !== undefined ? { noStart: true as const } : {}),
      ...(own !== undefined && callsMissing(row, own) ? { partial: true as const } : {}) };
  });
  const starts = rows.flatMap(row => [...row.spans.map(span => span.at), ...(known(row.at) ? [row.at] : []), ...(known(row.from) ? [row.from] : [])]);
  const ends = rows.flatMap(row => [...row.spans.map(span => span.at + (span.ms ?? 0)), ...(known(row.until) ? [row.until] : [])]);
  const view = contextView(every, partial, undefined, Number.MAX_SAFE_INTEGER);
  return {
    rows, truncated: executions.truncated,
    ...(starts.length > 0 ? { from: starts.reduce((a, b) => Math.min(a, b)), to: Math.max(...ends, ...starts) } : {}),
    time: view.time, ...(view.slowest ? { slowest: view.slowest } : {}), partial,
  };
}
