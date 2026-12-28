import { createReadStream, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { batchIndex, type Batch } from "./cache-batches.ts";
import { cacheKnown, isCall } from "./cache-figures.ts";
import type { UsageLog, UsageRecord } from "./usage.ts";
import { inputBand, type UsageSum } from "./usage-history.ts";
import { DetailArchive } from "./detail-archive.ts";
import { observation } from "./cache-stamp.ts";
import { priceOf, type Rates } from "./spend.ts";
import type { BuildInfo } from "./build-info.ts";

type Row = UsageRecord | UsageSum;
type Begin = { build?: BuildInfo; boot?: string; at: string };
type Snapshot = ReturnType<UsageLog["everything"]>;

// Read only begin metadata. Never load entire transcript archives into memory.
export async function headers(home: string, wanted: Set<string>) {
  const found = new Map<string, Begin>();
  let damaged = false;
  if (wanted.size) for (const file of readdirSync(home).filter(f => /^turns(?:\.\d{4}-\d{2})?\.jsonl$/.test(f)).sort().reverse()) {
    try {
      const lines = createInterface({ input: createReadStream(join(home, file)), crlfDelay: Infinity });
      for await (const line of lines) {
        if (!line.includes('"begin"')) continue;
        try {
          const r = JSON.parse(line);
          if (r.event === "begin" && wanted.has(r.id)) found.set(r.id, { build: r.build, boot: r.boot, at: r.at });
        } catch { damaged = true; }
      }
    } catch { damaged = true; }
  }
  return { found, damaged };
}

function isCallRow(r: Row) {
  return "calls" in r ? r.kind !== "anomaly" && r.model !== "rejected" && r.rejection === undefined : isCall(r);
}
function bucket(key: string) {
  return { key, samples: [] as number[], toolCalls: 0, resultChars: 0, output: 0, calls: 0, knownCalls: 0, writeCalls: 0, input: 0, known: 0, read: 0, writes: 0, miss: 0, inferred: 0,
    start: Infinity, end: -Infinity, turns: new Set<string>(), roots: new Set<string>(), cost: 0, unpriced: 0, unlinked: 0, unlinkedTurns: 0,
    example: undefined as undefined | { agentId: string; conversation: string; turnId: string; miss: number } };
}
type Bucket = ReturnType<typeof bucket>;
function add(b: Bucket, row: Row, at: number, inferred: boolean, cost: number | undefined) {
  const count = "calls" in row ? row.calls : 1;
  const input = row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens;
  b.calls += count; b.input += input; b.output += row.outputTokens;
  if (row.turnId) b.turns.add(row.turnId); else b.unlinkedTurns += count;
  if (row.source?.root && row.source.origin !== "shared") b.roots.add(row.source.root); else b.unlinked += count;
  if (cost === undefined) b.unpriced += count; else b.cost += cost;
  if (inferred) b.inferred += count;
  b.start = Math.min(b.start, at); b.end = Math.max(b.end, at);
  if ("known" in row ? row.known.read : cacheKnown(row, "cacheRead")) {
    b.known += input; b.read += row.cacheReadTokens; b.knownCalls += count;
    const miss = input - row.cacheReadTokens;
    b.miss += miss;
    if (!("calls" in row) && (b.key === "total" || /^(cause|batch|root|openingChange):/.test(b.key))) b.samples.push(miss);
    if (row.turnId && row.conversation && miss > (b.example?.miss ?? 0)) {
      b.example = { agentId: row.agentId, conversation: row.conversation, turnId: row.turnId, miss };
    }
  }
  if ("known" in row ? row.known.write : cacheKnown(row, "cacheWrite")) {
    b.writeCalls += count; b.writes += row.cacheWriteTokens;
  }
}
function finish(b: Bucket) {
  const { samples, ...counters } = b;
  samples.sort((a,b) => a-b);
  const rank = (p: number) => samples[Math.ceil(samples.length*p)-1] ?? null;
  return { ...counters, sampleCount: samples.length, p50: rank(.50), p95: rank(.95),
    turns: b.turns.size, roots: b.roots.size, hit: b.known ? b.read / b.known : null, coverage: b.input ? b.known / b.input : null };
}
// Only join the opening call itself. An earlier turn or a routine's conversation
// cannot tell us whether a person or a callback initiated this request.
function category(row: Row, phase: string, scope: string, causes?: Map<string, string>) {
  if (phase === "helper") return row.kind ? "helper" : "unknown";
  if (phase === "later" && !row.requestPhase && !row.turnId && "round" in row && row.round === 0) return "unknown";
  if (phase !== "first") return phase;
  const cause = "call" in row && row.call ? causes?.get(row.call) : undefined;
  if (cause === "host" && scope === "fork") return "fork";
  return cause ?? "unknown";
}
export type Filters = { batches?: Map<string, Batch>; causes?: Map<string, string>;
  prefix?: Map<string, Partial<ReturnType<typeof observation>>>; rates?: Rates; phase?: string; routine?: string; deployment?: string; scope?: string; from?: number; to?: number; model?: string; provider?: string };
export function aggregate(snapshot: Snapshot, begins: Map<string, Begin>, filters: Filters = {}) {
  const groups = new Map<string, Map<string, Bucket>>(), seen = new Set<string>();
  let invalidDates = 0, coarse = 0;
  const roots = new Map<string, number>();
  const starts = new Map<string, number>();
  const routines = new Map<string,string>();
  for (const r of [...snapshot.sums, ...snapshot.rows]) {
    if (r.source?.root && r.source.routine && r.source.role === "main") routines.set(r.source.root, r.source.routine);
  }
  for (const row of [...snapshot.sums, ...snapshot.rows]) {
    if (row.kind === "switch" || !isCallRow(row)) continue;
    const turn = row.turnId, begin = turn ? begins.get(turn) : undefined;
    const phase = row.requestPhase ?? (row.kind !== "turn" ? "helper" : !("round" in row) || row.round === undefined ? "unknown" :
      row.round === 0 && turn && !seen.has(turn) ? "first" : "later");
    if (turn && row.kind === "turn") seen.add(turn);
    if ((filters.phase && phase !== filters.phase) || (filters.model && filters.model !== row.model) || (filters.provider && filters.provider !== row.provider)) continue;
    const at = Date.parse(row.at);
    if (!Number.isFinite(at)) { invalidDates++; continue; }
    const build = row.buildStamp ?? begin?.build;
    const policy = row.buildStamp?.policy ?? "unknown";
    const deployment = row.buildStamp?.deployment ?? begin?.boot ?? "unknown";
    const scope = row.source?.role === "fork" || row.forkId || row.conversation?.startsWith("fork/") ? "fork" :
      row.source?.role === "delegate" || row.kind === "delegate" ? "delegate" :
      row.source?.role === "colleague" ? "colleague" :
      row.conversation?.startsWith("routine/") || row.source?.origin === "routine" ? "routine" :
      row.conversation === "main" ? "main" : "other";
    const routine = row.source?.routine ?? (row.source?.root ? routines.get(row.source.root) : undefined) ?? (row.conversation?.startsWith("routine/") ? row.conversation.slice(8) : undefined);
    if ((filters.deployment && filters.deployment !== deployment) || (filters.scope && filters.scope !== scope) ||
        (filters.routine && filters.routine !== routine)) continue;
    const key = build ? build.version + " @ " + build.commit : "unknown";
    starts.set(key, Math.min(starts.get(key) ?? Infinity, at));
    if (at < (filters.from ?? -Infinity) || at >= (filters.to ?? Infinity)) continue;
    if ("calls" in row) coarse += row.calls;
    const detail = "call" in row && row.call ? filters.prefix?.get(row.call) : undefined;
    const prefix = row.prefixChange ?? detail?.prefixChange ?? "unknown";
    const gap = row.prefixGap ?? detail?.prefixGap ?? "unknown";
    const reduction = row.contextReduction ?? detail?.contextReduction ?? "unknown";
    const opening = prefix.startsWith("across/") ? "comparable" : prefix === "first" ? "noPrior" : "uncompared";
    const cost = priceOf(row, filters.rates ?? {});
    const band = "calls" in row ? row.inputBand ?? (row.calls === 1 ? inputBand(row) : undefined) : inputBand(row);
    const hour = new Date(at).toISOString().slice(0, 13);
    const cohort = [row.provider, row.model, scope, routine ?? "-", phase, row.kind ?? "other",
      band].join(" · ");
    let group = groups.get(key);
    if (!group) { group = new Map(); groups.set(key, group); }
    const cause = category(row, phase, scope, filters.causes);
    const batch = phase === "later" && "call" in row && row.call ? filters.batches?.get(row.call) : undefined;
    const activity = batch ? (batch.calls ? "tools/" + batch.names : "noTools") : "unknown";
    const batchName = phase === "first" ? "first" : cause === "helper" ? "helper" : activity;
    const root = row.source?.origin === "shared" ? undefined : row.source?.root;
    if (root && !roots.has(root)) roots.set(root, roots.size + 1);
    for (const label of ["total", "cause:" + cause, "batch:" + batchName, "root:" + (root ? roots.get(root) : "unknown"),
      ...(phase === "first" ? ["openingChange:" + [prefix, gap, reduction].join(" · ")] : []), "phase:" + phase, "model:" + row.model, "provider:" + row.provider,
      "scope:" + scope, "kind:" + (row.kind ?? "other"), "policy:" + policy, "deployment:" + deployment,
      "gap:" + gap, "reduction:" + reduction, "prefix:" + prefix, ...(band ? ["cohort:" + cohort] : []), "hour:" + hour, ...(phase === "first" ? ["openingHour:" + hour, "opening:" + opening] : []),
      ...(routine ? ["routine:" + routine] : []), ...(row.labels?.experiment ? ["experiment:" + row.labels.experiment + "/" + (row.labels.arm ?? "?")] : [])]) {
      let b = group.get(label);
      if (!b) { b = bucket(label); group.set(label, b); }
      if (batch && label.startsWith("batch:")) {
        b.toolCalls += batch.calls;
        b.resultChars += batch.chars;
      }
      add(b, row, at, !row.buildStamp && !!build, cost);
    }
  }
  const builds = [...groups].map(([key, items]) => {
    const total = finish(items.get("total")!);
    items.delete("total");
    return { ...total, key, firstSeen: starts.get(key)!, parts: [...items.values()].map(finish).sort((a,b) => b.miss - a.miss) };
  }).sort((a,b) => b.end - a.end);
  return { builds, invalidDates, coarse, cut: snapshot.cut, damaged: snapshot.damaged };
}

export async function insights(home: string, snapshot: Snapshot, filters: Filters = {}, ledger = join(home, "usage.jsonl")) {
  const wanted = new Set([...snapshot.sums, ...snapshot.rows].flatMap(r => !r.buildStamp && r.turnId ? [r.turnId] : []));
  const { found, damaged } = await headers(home, wanted);
  const prefix = new Map<string, Partial<ReturnType<typeof observation>>>();
  let incomplete = false;
  const calls = ledger + ".calls.jsonl";
  const missing = new Set(snapshot.rows.flatMap(r => !r.prefixChange && r.kind === "turn" && r.call ? [r.call] : []));
  const openings = new Map<string, UsageRecord>(), causes = new Map<string, string>();
  for (const r of snapshot.rows) {
    if (r.call && r.turnId && r.conversation && (r.requestPhase === "first" ||
        (!r.requestPhase && r.kind === "turn" && r.round === 0))) openings.set(r.call, r);
  }
  const batches = batchIndex(snapshot.rows);
  const archived = new DetailArchive(calls + ".detail");
  if (missing.size || openings.size || batches.needed()) for (const path of [calls, calls + ".previous", ...archived.pieces().reverse().map(piece => piece.path)]) {
    const scanBatch = batches.needed();
    if (!missing.size && !openings.size && !scanBatch) break;
    if (!existsSync(path)) continue;
    try {
      for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
        if (!scanBatch && !(openings.size && line.includes('"cause"')) && !(missing.size && (line.includes('"prefix"') || line.includes('"reductions"')))) continue;
        if (scanBatch && !line.includes('"agentId"') && !line.includes('"tool"') && !line.includes('"result"')) continue;
        try {
          const row = JSON.parse(line);
          if (scanBatch) batches.observe(row);
          const owner = openings.get(row.id);
          if (owner && row.agentId === owner.agentId && row.turnId === owner.turnId && row.conversation === owner.conversation) {
            const kind = row.cause?.kind;
            if (["person","job","schedule","teammate","resume","goal","integration","host"].includes(kind)) causes.set(row.id, kind);
            openings.delete(row.id);
          }
          if (!missing.has(row.id)) continue;
          const info = prefix.get(row.id) ?? {};
          if (row.context?.reductions) info.contextReduction = observation(undefined, row.context.reductions).contextReduction;
          if (row.result?.prefix) Object.assign(info, observation(row.result.prefix));
          prefix.set(row.id, info);
          if (info.prefixChange && info.contextReduction) missing.delete(row.id);
        } catch { incomplete = true; }
      }
    } catch { incomplete = true; }
  }
  return { ...aggregate(snapshot, found, { ...filters, prefix, causes, batches: batches.finish() }), damaged: damaged || incomplete || snapshot.damaged };
}
