/**
 * One piece of work as an ATIF 2.0 trajectories file (INV-3593): the work a session, every execution a trajectory under
 * whoever asked for it, every model call a step, every tool call an action. A format we did not define says what a
 * complete chain is, so a file that passes its schema is the outside check that ours is one.
 *
 * Who ran under whom, and what this reader may read, is the usage record's to say (usage-report.ts `executionsOf`); the
 * calls are read the way the time axis reads them, and the tool call that started an execution is found the way it finds
 * it (work-timeline.ts `callsOfWork`, `startsOf`). Nothing is derived here a second time.
 *
 * The file holds structure, times and counts. No text, no arguments, no results: each step and action says its content
 * was left out, the way the format asks. What is not on record is absent, never a default, and `left` lists what that was.
 */

import { HIDDEN, type Below, type RowRecord } from "./usage-report.ts";
import { callsMissing, callsOfWork, startsOf, type WorkCall } from "./work-timeline.ts";
import type { ModelCalls } from "./model-calls.ts";

/** Our fields the format has no name for sit under this key, in its `extensions`. */
export const EXPORT_NAMESPACE = "io.lumenbox";

/** What the file could not say, so a reader of it need not find out by its absence. */
export interface ExportLeft {
  executions: number; steps: number; actions: number;
  /** Executions somebody asked for whose starting tool call is not on record: no `parent_action_id`. */
  noStart: string[];
  /** Executions asked for by one this reader may not read: written as a top, and marked. */
  askerHidden: string[];
  /** Model calls with no end on record, and tool calls with no start or no measured end. */
  noEnd: { steps: number; actions: number };
  /** Executions with no end written: something of theirs has none on record and may have outlasted everything that has, or calls of theirs are missing from the call record. */
  open: string[];
  /** Tool calls an engine ran itself: only a ceiling on record, so no end is written. */
  ceilings: number;
  /** Tool calls with no name on record. The format requires one, so they are left out and counted here. */
  unnamed: number;
  /** Executions whose tokens in the file are not the usage record's: calls of theirs are missing from the call record, or have no end on it. */
  short: { id: string; file: number; record: number }[];
  /** What this reader may not read: counted, in no trajectory. */
  hidden?: { calls: number; tokens: number };
  /**
   * Tokens in the file's steps; the usage record's for the executions the file was made from (what this reader may not
   * read included); and the usage record's for the whole piece of work. The last two differ only when `truncated`.
   */
  tokens: { file: number; listed: number; record: number };
  /** The work has more executions than the file was made from; the call record was cut or damaged for some of them. */
  truncated: boolean; partial: boolean;
}
export interface WorkExport { lines: Record<string, unknown>[]; left: ExportLeft }

const known = (value: number | undefined): value is number => typeof value === "number" && Number.isFinite(value);
const iso = (at: number) => new Date(at).toISOString();
const omitted = (...fields: string[]) => Object.fromEntries(fields.map(field => [field, { redactions: [{ strategy: "omitted", reason: "policy" }] }]));
const ext = (data: Record<string, unknown>) => ({ [EXPORT_NAMESPACE]: Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) });

/** How a call ended, in the format's words where it has one; our own word otherwise (its vocabulary is open). */
function stopOf(result: NonNullable<WorkCall["result"]>): string | undefined {
  if (result.status === "failed") return "errored";
  if (result.status === "cancelled") return "cancelled";
  if (result.status === "timeout") return "timed_out";
  const stop = result.stop;
  return stop === "tool_use" ? "tools" : stop === "end_turn" || stop === "stop" || stop === "stop_sequence" ? "completed" : stop === "refusal" ? "refused" : stop || undefined;
}

type Totals = { input?: number; output?: number; read?: number; write?: number };
function add(into: Totals, result: WorkCall["result"]): void {
  if (!result) return;
  // The record keeps input apart from what was read from or written to the cache; the format counts both inside input.
  if (known(result.input)) { into.input = (into.input ?? 0) + result.input + (result.cacheRead ?? 0) + (result.cacheWrite ?? 0);
    if (known(result.cacheRead)) into.read = (into.read ?? 0) + result.cacheRead;
    if (known(result.cacheWrite)) into.write = (into.write ?? 0) + result.cacheWrite; }
  if (known(result.output)) into.output = (into.output ?? 0) + result.output;
}
const sumOf = (totals: Totals) => (totals.input ?? 0) + (totals.output ?? 0);
/** `to`: the end, when one is known. A length is written only with it. */
function final(totals: Totals, steps: number, from?: number, to?: number): Record<string, unknown> {
  return { ...(known(totals.input) ? { total_input_tokens: totals.input } : {}), ...(known(totals.output) ? { total_output_tokens: totals.output } : {}),
    ...(known(totals.read) ? { total_cache_read_tokens: totals.read } : {}), ...(known(totals.write) ? { total_cache_write_tokens: totals.write } : {}),
    total_steps: steps, total_llm_calls: steps, ...(known(from) && known(to) && to >= from ? { total_duration_ms: to - from } : {}) };
}

interface Built {
  row: Below; steps: Record<string, unknown>[]; totals: Totals;
  /** Its first start. Its end, only when nothing of it without an end on record can have outlasted what has one. */
  from?: number; to?: number;
  /** The id each of its tool calls has in the file, and the step it is in, by the model call and the tool call's own id. */
  actions: Map<string, { id: string; step: number }>;
}
const actionKey = (call: string, use: string) => JSON.stringify([call, use]);

function build(row: Below, calls: WorkCall[], left: ExportLeft): Built {
  const actions = new Map<string, { id: string; step: number }>(), used = new Set<string>(), totals: Totals = {};
  // `open`: the latest that anything with no end on record can have ended. Infinity when nothing bounds it.
  let from: number | undefined, to: number | undefined, open: number | undefined;
  const seen = (start: number | undefined, end: number | undefined, atMost = Number.POSITIVE_INFINITY) => {
    if (known(start)) from = from === undefined ? start : Math.min(from, start);
    if (known(end)) to = to === undefined ? end : Math.max(to, end);
    else open = Math.max(open ?? 0, atMost);
  };
  const steps = [...calls].sort((a, b) => a.at - b.at).map((call, index) => {
    const result = call.result, end = result && known(result.durationMs) ? call.at + result.durationMs : undefined, own: Totals = {};
    add(own, result); add(totals, result); seen(call.at, end);
    if (end === undefined) left.noEnd.steps += 1;
    const made = (call.tools ?? []).flatMap(tool => {
      const ran = known(tool.ms) ? tool.ms + (tool.waitedMs ?? 0) : undefined, until = known(tool.at) && ran !== undefined ? tool.at + ran : undefined;
      // Before anything is left out: a tool the file cannot name still ran, and may be what the execution ended on.
      if (tool.status !== "not_run") seen(tool.at, until, known(tool.at) && known(tool.atMostMs) ? tool.at + tool.atMostMs : undefined);
      if (!tool.name) { left.unnamed += 1; return []; }
      // A provider may hand out the same call id twice in one conversation; within a trajectory the format wants each once.
      const id = used.has(tool.use) ? `${call.id}:${tool.use}` : tool.use;
      used.add(id); actions.set(actionKey(call.id, tool.use), { id, step: index + 1 });
      if (tool.status !== "not_run") { if (known(tool.atMostMs) && until === undefined) left.ceilings += 1; else if (until === undefined) left.noEnd.actions += 1; }
      left.actions += 1;
      return [{ action_id: id, type: "tool", name: tool.name, ...(known(tool.at) ? { start_time: iso(tool.at) } : {}), ...(until !== undefined ? { end_time: iso(until) } : {}),
        ...(tool.status === "failed" ? { errored: true } : {}), modified_fields: omitted("arguments", "output"),
        extensions: ext({ status: tool.status, waited_ms: tool.waitedMs, at_most_ms: tool.atMostMs, approval: tool.answer && { how: tool.answer.how, waited_ms: tool.answer.waitedMs } }) }];
    });
    left.steps += 1;
    const stop = result && stopOf(result), metrics = { ...(known(own.input) ? { input_tokens: own.input } : {}), ...(known(own.output) ? { output_tokens: own.output } : {}),
      ...(known(own.read) ? { cache_read_tokens: own.read } : {}), ...(known(own.write) ? { cache_write_tokens: own.write } : {}),
      ...(result && known(result.firstTextMs) ? { time_to_first_token_ms: result.firstTextMs } : {}), ...(result && known(result.durationMs) ? { duration_ms: result.durationMs } : {}) };
    return { step_id: index + 1, source: "agent", start_time: iso(call.at), ...(end !== undefined ? { end_time: iso(end) } : {}),
      ...(call.model ? { model: { name: call.model, ...(call.provider ? { provider: call.provider } : {}) } } : {}),
      ...(made.length > 0 ? { actions: made } : {}), ...(result?.failure ? { error: { code: result.failure } } : {}), ...(stop ? { stop_reason: stop } : {}),
      ...(Object.keys(metrics).length > 0 ? { metrics } : {}), modified_fields: omitted("content"),
      extensions: ext({ call: call.id, turn: call.turnId, purpose: call.purpose, engine: call.engine, job: call.job, round: call.round, attempt: call.attempt, status: result?.status }) };
  });
  // An end is written when everything has one, or what has none is known to have ended by then. Never the last start.
  // Nor when calls of it are missing from the call record: the last one held is then not known to be its last.
  const ended = to !== undefined && (open === undefined || open <= to) && !callsMissing(row, calls);
  if (!ended) left.open.push(row.id);
  return { row, steps, totals, actions, ...(from !== undefined ? { from } : {}), ...(ended ? { to } : {}) };
}

/**
 * The file's lines, in the order the format asks: the header, the session, then each trajectory followed by its steps,
 * parents before children. `at` is when it is written.
 */
export function exportWork(root: string, executions: { rows: Below[]; truncated: boolean; records: Map<string, RowRecord>; whole: { tokens: number } }, calls: Pick<ModelCalls, "read">, at: number): WorkExport {
  const { mine, partial } = callsOfWork(executions.records, calls);
  const left: ExportLeft = { executions: 0, steps: 0, actions: 0, noStart: [], askerHidden: [], noEnd: { steps: 0, actions: 0 }, open: [], ceilings: 0, unnamed: 0, short: [],
    tokens: { file: 0, listed: executions.rows.reduce((all, row) => all + row.tokens, 0), record: executions.whole.tokens }, truncated: executions.truncated, partial };
  const built = new Map<string, Built>();
  for (const row of executions.rows) {
    if (row.id === HIDDEN || !executions.records.has(row.id)) { left.hidden = { calls: (left.hidden?.calls ?? 0) + row.calls, tokens: (left.hidden?.tokens ?? 0) + row.tokens }; continue; }
    built.set(row.id, build(row, mine.get(row.id) ?? [], left));
  }
  const parentOf = (row: Below) => (row.parent !== undefined && built.has(row.parent) ? row.parent : undefined);
  const ancestors = (row: Below): string[] => { const up = parentOf(row); return up === undefined ? [] : [...ancestors(built.get(up)!.row), up]; };
  const session: Totals = {}, trajectories: Record<string, unknown>[] = [], body: Record<string, unknown>[] = [];
  let from: number | undefined, to: number | undefined;
  // The work's end is its last execution's, and is known only when the file holds every execution and each has one.
  const whole = !executions.truncated && !left.hidden && [...built.values()].every(one => known(one.to));
  for (const one of built.values()) {
    const { row, steps, totals } = one, up = parentOf(row), tokens = sumOf(totals);
    // The tool call of the parent that started it, as the time axis finds it; in the file only if that call is (it has a name).
    const spawn = up === undefined ? undefined : startsOf(row.started, mine.get(up)).flatMap(start => built.get(up)!.actions.get(actionKey(start.call.id, start.tool.use)) ?? [])[0];
    if (up !== undefined && spawn === undefined) left.noStart.push(row.id);
    if (row.parent !== undefined && up === undefined) left.askerHidden.push(row.id);
    if (tokens !== row.tokens) left.short.push({ id: row.id, file: tokens, record: row.tokens });
    left.executions += 1; left.tokens.file += tokens;
    for (const key of ["input", "output", "read", "write"] as const) if (known(totals[key])) session[key] = (session[key] ?? 0) + totals[key]!;
    if (known(one.from)) from = from === undefined ? one.from : Math.min(from, one.from);
    if (known(one.to)) to = to === undefined ? one.to : Math.max(to, one.to);
    const line = { ...(up !== undefined ? { parent_trajectory_id: up, parent_reason: "subagent" } : {}), ...(spawn ? { parent_action_id: spawn.id, parent_step_id: spawn.step } : {}),
      ancestor_trajectory_ids: ancestors(row), child_trajectory_ids: [...built.values()].filter(other => parentOf(other.row) === row.id).map(other => other.row.id),
      trajectory_depth: ancestors(row).length, ...(known(one.from) ? { start_time: iso(one.from) } : {}), ...(known(one.to) ? { end_time: iso(one.to) } : {}),
      agent: { name: row.agent, role: row.role }, step_count: steps.length, ...(steps.length > 0 ? { first_step_id: 1 } : {}), final_metrics: final(totals, steps.length, one.from, one.to) };
    trajectories.push({ type: "trajectory", session_id: root, trajectory_id: row.id, trajectory: line });
    body.push({ type: "trajectory", session_id: root, trajectory_id: row.id, trajectory: { ...line,
      extensions: ext({ conversation: row.conversation, engine: row.engine, started: row.started.length > 0 ? row.started : undefined, unplaced: row.unplaced,
        asker_not_readable: row.parent !== undefined && up === undefined ? true : undefined, usage: { calls: row.calls, tokens: row.tokens } }) } });
    for (const step of steps) body.push({ type: "step", session_id: root, trajectory_id: row.id, step });
  }
  const end = whole ? to : undefined;
  const all = { type: "session", session_id: root, session: { ...(known(from) ? { start_time: iso(from) } : {}), ...(known(end) ? { end_time: iso(end) } : {}), final_metrics: final(session, left.steps, from, end) } };
  return { left, lines: [
    { type: "meta", meta: { schema_version: "ATIF-v2.0", document_type: "trajectories", create_time: iso(at), manifest: { sessions: [all], trajectories } } },
    all, ...body,
    // What the file could not say travels with it.
    { type: "extension", session_id: root, extension: { namespace: EXPORT_NAMESPACE, data: { left } } },
  ] };
}

/** The closing list a person reads after an export: what is in the file, and what it could not say. */
export function describeLeft(left: ExportLeft): string[] {
  const lines = [`${left.executions} execution(s), ${left.steps} model call(s), ${left.actions} tool call(s); ${left.tokens.file} of ${left.tokens.record} tokens on the usage record for this piece of work.`];
  if (left.noStart.length > 0) lines.push(`${left.noStart.length} execution(s) with no starting tool call on record: ${left.noStart.join(", ")}`);
  if (left.askerHidden.length > 0) lines.push(`${left.askerHidden.length} execution(s) asked for by one you may not read, written as a top: ${left.askerHidden.join(", ")}`);
  if (left.noEnd.steps + left.noEnd.actions > 0) lines.push(`${left.noEnd.steps} model call(s) and ${left.noEnd.actions} tool call(s) with no start or end on record.`);
  if (left.open.length > 0) lines.push(`${left.open.length} execution(s) with no end written, and so no length: ${left.open.join(", ")}`);
  if (left.ceilings > 0) lines.push(`${left.ceilings} tool call(s) an engine ran itself: no end written, only the most it can have taken.`);
  if (left.unnamed > 0) lines.push(`${left.unnamed} tool call(s) with no name on record: left out.`);
  for (const one of left.short) lines.push(`${one.id}: ${one.file} tokens in the file, ${one.record} on the usage record (calls of it are missing from the call record, or have not ended).`);
  if (left.hidden) lines.push(`${left.hidden.calls} call(s), ${left.hidden.tokens} tokens, of executions you may not read: in no trajectory.`);
  if (left.truncated) lines.push("The work has more executions than one file lists. "
    + `The file was made from the first of them, which hold ${left.tokens.listed} of its ${left.tokens.record} tokens; the rest are left out, and the counts above are of what is listed.`);
  if (left.partial) lines.push("The call record is cut or damaged for part of this work.");
  return lines;
}
