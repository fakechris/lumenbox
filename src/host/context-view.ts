/**
 * A conversation's model requests as one picture (INV-3406): what filled each one, where it was compacted, what failed,
 * and where the time went. Computed from the model-call index alone; it holds no text, and what was not recorded stays
 * undefined rather than becoming a zero.
 */

import { notable, type Notable } from "./context-notable.ts";
import type { ModelCalls } from "./model-calls.ts";
import { cacheReadShare } from "./usage.ts";

type Call = ReturnType<ModelCalls["read"]>["calls"][number];
type Context = NonNullable<Call["context"]>;
/** In the order they are stacked. `history` stands in for the split on rows from before it was recorded. */
export const FILLS = ["instructions", "tools", "summary", "person", "host", "assistant", "results", "images", "history"] as const;
export type Fill = (typeof FILLS)[number];

export interface ToolStep { use: string; name?: string; at?: number; status?: string; ms?: number; waitedMs?: number; chars?: number; answer?: string }
export interface RequestView {
  id: string; turnId: string; at: number; round?: number; attempt?: number; model: string; cause?: Call["cause"];
  status?: string; failure?: string; ms?: number;
  /** Estimated tokens, on the scale the threshold is compared on. Absent when the row carries no context. */
  fills?: Partial<Record<Fill, number>>; total?: number;
  /** Where compaction starts on that same scale: the fixed part, then the history the threshold allows. */
  line?: number; threshold?: number; thresholdSource?: Context["triggerSource"]; thresholdHeld?: true;
  window?: number; windowSource?: Context["windowSource"];
  /** What the provider said it read, cached or not, and the share of it that came from the cache. */
  reported?: number; cacheShare?: number;
  /** Entries a compaction before this request replaced, and whether it was saved. */
  compacted?: { covers: number; how: "summary" | "trim" | "notSaved" | "images" };
  /** The model the request before used, when it was another. */
  changedFrom?: string;
  steps: ToolStep[];
}
export interface ContextView {
  requests: RequestView[];
  /** Requests of this conversation still on record and older than the ones here. */
  earlier: number;
  partial: boolean;
  /**
   * Milliseconds of the turns shown. `other` is time between steps that are all on record. A kind of which nothing was
   * recorded, though something of it happened, is absent. `unknown` is the time records are missing for, whoever's it was.
   */
  time: { model?: number; tools?: number; waiting?: number; other: number; unknown: number; unrecorded: number };
  largest?: { fill: Fill; tokens: number; request: string };
  slowest?: { kind: "model" | "tool"; name?: string; ms: number; request: string };
  /** Empty for an ordinary conversation. */
  notable: Notable[];
}

const known = (value: number | undefined): value is number => typeof value === "number" && Number.isFinite(value);

function fillsOf(context: Context) {
  const { estimates, parts } = context, history = estimates.history;
  // The threshold is compared with the calibrated history; one scale for everything keeps the line and the stack honest.
  const scale = known(context.compared) && history > 0 ? context.compared / history : 1;
  const raw: Partial<Record<Fill, number>> = { instructions: estimates.instructions, tools: estimates.tools, ...(parts ?? { history }) };
  const fills: Partial<Record<Fill, number>> = {};
  let total = 0;
  for (const fill of FILLS) if (known(raw[fill])) { fills[fill] = Math.round(raw[fill] * scale); total += fills[fill]; }
  return { fills, total, line: Math.round((estimates.instructions + estimates.tools) * scale) + context.trigger };
}

function requestOf(call: Call, before: Call | undefined): RequestView {
  const { context, result } = call;
  const reported = result?.input === undefined ? undefined : result.input + (result.cacheRead ?? 0) + (result.cacheWrite ?? 0);
  const reductions = context?.reductions ?? [];
  const main = reductions.find(one => one.outcome !== "images") ?? reductions[0];
  return {
    id: call.id, turnId: call.turnId, at: call.at, round: call.round, attempt: call.attempt, model: call.model, cause: call.cause,
    status: result?.status, failure: result?.failure, ms: result?.durationMs,
    ...(context ? { ...fillsOf(context), threshold: context.trigger, thresholdSource: context.triggerSource, thresholdHeld: context.triggerHeld,
      window: context.window, windowSource: context.windowSource } : {}),
    reported, cacheShare: known(result?.input) && known(result.cacheRead)
      ? cacheReadShare({ inputTokens: result.input, cacheReadTokens: result.cacheRead, cacheWriteTokens: result.cacheWrite ?? 0 }) : undefined,
    ...(main ? { compacted: { covers: main.covers, how: main.outcome } } : {}),
    ...(before && before.model !== call.model ? { changedFrom: before.model } : {}),
    steps: (call.tools ?? []).map(({ use, name, at, status, ms, waitedMs, chars, answer }) => ({ use, name, at, status, ms, chars,
      waitedMs: known(waitedMs) || answer ? (waitedMs ?? 0) + (answer?.waitedMs ?? 0) : undefined, answer: answer?.how })),
  };
}

/** Time covered by at least one of these spans: tools that ran side by side count once. */
function covered(spans: [number, number][]): number {
  let total = 0, end = -Infinity;
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    if (to > end) { total += to - Math.max(from, end); end = to; }
  }
  return total;
}

/** Whether the reply asked for tools: then a call without any tool row is a record that is missing, not a turn without tools. */
const askedForTools = (call: Call): boolean => call.result?.stop === "tool_use";

function timeOf(calls: readonly Call[], partial: boolean): ContextView["time"] {
  const time = { model: 0, tools: 0, waiting: 0, other: 0, unknown: 0, unrecorded: 0 };
  let toolsMissing = false, modelMissing = false;
  // By run of a turn, not by turn: the hours between a host going down and coming back are nobody's.
  const runs = new Map<string, Call[]>();
  for (const call of calls) {
    const key = JSON.stringify([call.turnId, call.executionId]);
    runs.set(key, [...(runs.get(key) ?? []), call]);
  }
  for (const run of runs.values()) {
    let until = 0, model = 0, blocked = 0, missing = partial;
    const spans: [number, number][] = [];
    for (const call of run) {
      const { at, result, tools } = call;
      until = Math.max(until, at);
      if (known(result?.durationMs)) { model += result.durationMs; until = Math.max(until, at + result.durationMs); }
      else { time.unrecorded += 1; missing = modelMissing = true; }
      if (askedForTools(call) && !tools?.length) { time.unrecorded += 1; missing = toolsMissing = true; }
      for (const tool of tools ?? []) {
        if (tool.status === "not_run") continue;
        time.waiting += tool.answer?.waitedMs ?? 0;
        if (!known(tool.at) || !known(tool.ms)) { time.unrecorded += 1; missing = toolsMissing = true; continue; }
        const end = tool.at + tool.ms + (tool.waitedMs ?? 0);
        spans.push([tool.at, end]);
        blocked += tool.waitedMs ?? 0;
        until = Math.max(until, end);
      }
    }
    const busy = covered(spans), waited = Math.min(blocked, busy);
    time.model += model;
    time.tools += busy - waited;
    time.waiting += waited;
    // Time nothing accounts for is the host's own only when every step of the run is on record.
    time[missing ? "unknown" : "other"] += Math.max(0, until - run[0]!.at - model - busy);
  }
  // Nothing recorded of a kind is not none of it.
  return { ...time, model: time.model || !(modelMissing || partial) ? time.model : undefined,
    tools: time.tools || !(toolsMissing || partial) ? time.tools : undefined, waiting: time.waiting || !(toolsMissing || partial) ? time.waiting : undefined };
}

export function contextView(calls: readonly Call[], partial: boolean, setting?: number, limit = 200): ContextView {
  const main = calls.filter(call => call.purpose === undefined).sort((a, b) => a.at - b.at);
  const shown = main.slice(-limit), earlier = main.length - shown.length;
  const requests = shown.map((call, at) => requestOf(call, main[earlier + at - 1]));
  const last = requests.findLast(request => request.fills !== undefined);
  let largest: ContextView["largest"], slowest: ContextView["slowest"];
  for (const fill of FILLS) {
    const tokens = last?.fills?.[fill];
    if (known(tokens) && tokens > (largest?.tokens ?? 0)) largest = { fill, tokens, request: last!.id };
  }
  for (const request of requests) {
    if (known(request.ms) && request.ms > (slowest?.ms ?? 0)) slowest = { kind: "model", name: request.model, ms: request.ms, request: request.id };
    for (const step of request.steps) {
      if (known(step.ms) && step.ms > (slowest?.ms ?? 0)) slowest = { kind: "tool", name: step.name, ms: step.ms, request: request.id };
    }
  }
  return { requests, earlier, partial, time: timeOf(shown, partial), largest, slowest, notable: notable(requests, setting, partial) };
}
