/**
 * What in a conversation's requests is worth a person's look, by five fixed rules (INV-3407). Each states what was
 * recorded, how often, between when, and which requests show it. None says why, none asks a model, and a rule whose
 * figures are missing does not fire: an unknown is not evidence.
 */

import type { RequestView } from "./context-view.ts";

interface Seen { count: number; from: number; to: number; /** Ids of requests that show it, oldest first. */ requests: string[] }
export type Notable = Seen & (
  /**
   * One source set off turn after turn, and every one of them failed. `failure` only when they all failed alike.
   * With `partial`, records are missing and a retry that went through may be among them: only the failures seen are claimed.
   */
  | { rule: "repeatedFailure"; source: NonNullable<RequestView["cause"]>["kind"]; id: string; failure?: string; partial?: true }
  /** The shares of the input read from the cache, before and after the latest of these compactions. */
  | { rule: "cacheAfterCompaction"; before: number; after: number }
  /** Instructions and tool definitions, which no compaction makes smaller, against the threshold. */
  | { rule: "fixedPart"; fixed: number; threshold: number }
  | { rule: "slowStep"; kind: "model" | "tool"; name?: string; ms: number }
  | { rule: "failingTool"; name?: string; calls: number }
  /** `configured` is absent when only the cut is on record: the number it was cut from belongs to the endpoint. */
  | { rule: "threshold"; used: number; configured?: number; held: boolean }
);

const REPEATS = 3, REPEAT_GAP_MS = 10 * 60_000;
const FIXED_SHARE = 0.8;
const SLOW_MS = 60_000;
const TOOL_FAILURES = 3, TOOL_FAILURE_SHARE = 0.2;

const failed = (status: string | undefined): boolean => status === "failed" || status === "timeout";
const seen = (requests: readonly RequestView[]): Seen =>
  ({ count: requests.length, from: requests[0]!.at, to: requests.at(-1)!.at, requests: requests.map(request => request.id) });

/** The last request of each turn: a turn whose retry went through did not fail. */
function turnEnds(requests: readonly RequestView[]): RequestView[] {
  const last = new Map<string, RequestView>();
  for (const request of requests) { last.delete(request.turnId); last.set(request.turnId, request); }
  return [...last.values()];
}

/** Per source, its longest unbroken run of failed turns that came close together. */
function repeatedFailures(requests: readonly RequestView[], partial: boolean): Notable[] {
  const sources = new Map<string, { run: RequestView[]; longest: RequestView[] }>();
  for (const end of turnEnds(requests)) {
    if (!end.cause) continue;
    const key = JSON.stringify([end.cause.kind, end.cause.id]), source = sources.get(key) ?? { run: [], longest: [] };
    sources.set(key, source);
    const before = source.run.at(-1);
    if (!failed(end.status)) source.run = [];
    else source.run = before && end.at - before.at <= REPEAT_GAP_MS ? [...source.run, end] : [end];
    if (source.run.length >= source.longest.length) source.longest = source.run;
  }
  return [...sources.values()].filter(({ longest }) => longest.length >= REPEATS).map(({ longest }) => {
    const { cause, failure } = longest[0]!;
    return { rule: "repeatedFailure", source: cause!.kind, id: cause!.id,
      ...(failure !== undefined && longest.every(end => end.failure === failure) ? { failure } : {}), ...(partial ? { partial } : {}), ...seen(longest) };
  });
}

/**
 * A compaction replaces the history, so some loss is ordinary: the instructions and tools in front of it are still read
 * from the cache. Less than half of the share before means those went too. Another model never had the cache.
 */
function cacheDrops(requests: readonly RequestView[]): Notable[] {
  const drops = requests.flatMap((after, n) => {
    const before = requests[n - 1];
    if (!before || !after.compacted || after.compacted.how === "images" || after.compacted.how === "notSaved" || after.changedFrom) return [];
    if (before.cacheShare === undefined || after.cacheShare === undefined) return [];
    return before.cacheShare >= 0.5 && after.cacheShare < before.cacheShare / 2 ? [{ before: before.cacheShare, after }] : [];
  });
  const last = drops.at(-1);
  return last ? [{ rule: "cacheAfterCompaction", before: last.before, after: last.after.cacheShare!, ...seen(drops.map(drop => drop.after)) }] : [];
}

function fixedPart(requests: readonly RequestView[]): Notable[] {
  const over = requests.filter(({ line, threshold }) =>
    line !== undefined && threshold !== undefined && threshold > 0 && line - threshold >= threshold * FIXED_SHARE);
  const last = over.at(-1);
  // Judged on the latest request that says: a tool list that has since been cut is no longer worth a look.
  if (!last || last !== requests.findLast(request => request.line !== undefined)) return [];
  return [{ rule: "fixedPart", fixed: last.line! - last.threshold!, threshold: last.threshold!, ...seen(over) }];
}

function slowStep(requests: readonly RequestView[]): Notable[] {
  const steps = requests.flatMap(request => [
    { request, kind: "model" as const, name: request.model as string | undefined, ms: request.ms },
    ...request.steps.map(step => ({ request, kind: "tool" as const, name: step.name, ms: step.ms })),
  ]).flatMap(step => step.ms !== undefined && step.ms >= SLOW_MS ? [{ ...step, ms: step.ms }] : []);
  if (!steps.length) return [];
  const { request, kind, name, ms } = steps.reduce((most, step) => step.ms > most.ms ? step : most);
  return [{ rule: "slowStep", kind, name, ms, ...seen([request]) }];
}

function failingTool(requests: readonly RequestView[]): Notable[] {
  const tools = new Map<string | undefined, { calls: number; failures: number; requests: Set<RequestView> }>();
  for (const request of requests) for (const step of request.steps) {
    // Only calls that ran and came back: a refusal is an answer, and an unknown outcome is neither.
    if (step.status !== "ok" && !failed(step.status)) continue;
    const tool = tools.get(step.name) ?? { calls: 0, failures: 0, requests: new Set() };
    tools.set(step.name, tool);
    tool.calls += 1;
    if (failed(step.status)) { tool.failures += 1; tool.requests.add(request); }
  }
  const worst = [...tools].filter(([, tool]) => tool.failures >= TOOL_FAILURES && tool.failures >= tool.calls * TOOL_FAILURE_SHARE)
    .sort(([, a], [, b]) => b.failures - a.failures)[0];
  return worst ? [{ rule: "failingTool", name: worst[0], calls: worst[1].calls, ...seen([...worst[1].requests]), count: worst[1].failures }] : [];
}

/** An endpoint's own number outranks the installation's setting, so there only the cut is a difference. */
function threshold(requests: readonly RequestView[], setting: number | undefined): Notable[] {
  const last = requests.findLast(request => request.threshold !== undefined);
  if (!last || last.thresholdSource === undefined) return [];
  const used = last.threshold!, held = last.thresholdHeld === true, configured = last.thresholdSource === "endpoint" ? undefined : setting;
  if (!held && (configured === undefined || configured === used)) return [];
  return [{ rule: "threshold", used, ...(configured !== undefined && configured !== used ? { configured } : {}), held, ...seen([last]) }];
}

/** `setting` is the installation's own compaction threshold, when a person set one; `partial` says some of the records are missing. */
export function notable(requests: readonly RequestView[], setting: number | undefined, partial = false): Notable[] {
  return [...repeatedFailures(requests, partial), ...threshold(requests, setting), ...fixedPart(requests), ...cacheDrops(requests), ...slowStep(requests), ...failingTool(requests)];
}
