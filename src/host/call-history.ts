/**
 * What rotation takes off the record of model and tool calls, added up instead of dropped (docs/136).
 *
 * That record is two files of 2 MB (model-calls.ts), a few days on a busy installation. When the older one is about to be
 * overwritten, the calls that started in it are added up here: one row for each quarter of an hour, agent and model, and
 * one for each quarter of an hour, agent and tool. Counts and times (timings.ts) add up exactly, so any figure over the
 * whole record is the same before and after. What is gone is the single call.
 *
 * One batch is one line and names the file it stands for by its digest. A host that stops between writing the batch and
 * moving the files leaves both on disk, and the digest says which calls are already counted, so none is counted twice.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { appendLineDurably, readRecords, type LedgerKind } from "./jsonl.ts";
import { addTime, type Timings } from "./timings.ts";
import { BUCKET_MS } from "./usage-history.ts";

export const LEDGER_KIND: LedgerKind = "feed";
const LIMIT_BYTES = 32 * 1024 * 1024;

/** Model calls of one quarter of an hour that agree on everything a report can ask by. */
export interface CallSum {
  at: string; agentId: string; provider: string; model: string;
  /** Upkeep beside a turn (a summary, a review), not the turn's own work. */
  aside?: true;
  /** Made by a delegated engine through the relay, not by a turn: which engine. Kept apart, so the turns' own figures are what they were. */
  engine?: string;
  calls: number;
  /** By how they ended. A call with no end on record is in `calls` and in none of these. */
  ended: Record<string, number>;
  /** Failed ones by class. */
  failed: Record<string, number>;
  /** From the request to the first text, of the calls that wrote any. */
  firstText: Timings;
  /** From the request to the end, of the calls that completed. */
  took: Timings;
}

export interface ToolSum {
  at: string; agentId: string;
  /** Absent when the model named something it was not offered: that is its text, not a tool. */
  tool?: string;
  /** A tool an engine ran itself, by that engine's name for it: not one of the host's, though it may share a name. */
  engine?: string;
  calls: number;
  ended: Record<string, number>;
  /** Of the ones that ran. Time spent waiting for a person is not in it. */
  took: Timings;
}

export interface CallSums { calls: CallSum[]; tools: ToolSum[] }
interface Batch extends CallSums {
  n: number; of: string; at: string;
  /** A row of that file could not be read, so there may have been more. */
  damaged?: true;
}

/** The rows of the record, by the fields read here (model-calls.ts writes them). */
interface Row {
  id?: string; at?: number; agentId?: string; provider?: string; model?: string; purpose?: string; engine?: string;
  result?: { status?: string; failure?: string; firstTextMs?: number; durationMs?: number };
  tool?: { use: string; name?: string; status?: string; ms?: number };
}
/** How a tool call ended when the tool ran. The others were refused, not run, or handed to a person first. */
const RAN = new Set(["ok", "failed", "unknown"]);

const count = (into: Record<string, number>, key: string) => { into[key] = (into[key] ?? 0) + 1; };

/** Adds up the calls that started in `rows`. `later`: rows written after them, read only for how those calls went on. */
export function sumCalls(rows: readonly Row[], later: readonly Row[] = []): CallSums {
  const starts = new Map<string, { start: Row; result?: Row["result"]; tools: Map<string, NonNullable<Row["tool"]>> }>();
  const take = (row: Row, opens: boolean) => {
    if (typeof row?.id !== "string") return;
    const held = starts.get(row.id);
    if (row.tool) { if (held) held.tools.set(row.tool.use, { ...held.tools.get(row.tool.use), ...row.tool }); }
    else if (row.result) { if (held) held.result = row.result; }
    else if (opens && !held && typeof row.agentId === "string" && typeof row.at === "number") starts.set(row.id, { start: row, tools: new Map() });
  };
  for (const row of rows) take(row, true);
  for (const row of later) take(row, false);

  const calls = new Map<string, CallSum>(), tools = new Map<string, ToolSum>();
  for (const { start, result, tools: used } of starts.values()) {
    const at = new Date(Math.floor(start.at! / BUCKET_MS) * BUCKET_MS).toISOString(), agentId = start.agentId!;
    const engine = typeof start.engine === "string" ? { engine: start.engine } : {};
    const same = { at, agentId, provider: start.provider ?? "", model: start.model ?? "", ...(start.purpose !== undefined ? { aside: true as const } : {}), ...engine };
    const key = JSON.stringify(same), sum = calls.get(key) ?? { ...same, calls: 0, ended: {}, failed: {}, firstText: {}, took: {} };
    calls.set(key, sum);
    sum.calls++;
    if (result?.status !== undefined) count(sum.ended, result.status);
    if (result?.status === "failed") count(sum.failed, result.failure ?? "unknown");
    if (result?.firstTextMs !== undefined) addTime(sum.firstText, result.firstTextMs);
    if (result?.status === "completed" && result.durationMs !== undefined) addTime(sum.took, result.durationMs);
    for (const tool of used.values()) {
      const one = { at, agentId, ...(tool.name !== undefined ? { tool: tool.name } : {}), ...engine }, name = JSON.stringify(one);
      const of = tools.get(name) ?? { ...one, calls: 0, ended: {}, took: {} };
      tools.set(name, of);
      of.calls++;
      if (tool.status !== undefined) count(of.ended, tool.status);
      if (tool.status !== undefined && RAN.has(tool.status) && tool.ms !== undefined) addTime(of.took, tool.ms);
    }
  }
  return { calls: [...calls.values()], tools: [...tools.values()] };
}

const digestOf = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

export class CallHistory {
  private last: Pick<Batch, "n" | "of"> | undefined;
  private readonly path: string;
  private readonly limit: number;
  constructor(path: string, limit = LIMIT_BYTES) { this.path = path; this.limit = limit; }

  /** Adds up `oldest`, which is about to be overwritten. Throws when the sums could not be kept, and then it must not be. */
  keep(oldest: string, newer: string): void {
    if (!existsSync(oldest)) return;
    const of = digestOf(oldest);
    this.last ??= existsSync(this.path) ? readRecords<Batch>(this.path, () => {}).at(-1) : undefined;
    if (this.last?.of === of) return;
    let damaged = false;
    const sums = sumCalls(readRecords<Row>(oldest, () => { damaged = true; }), readRecords<Row>(newer, () => {}));
    const batch: Batch = { n: (this.last?.n ?? 0) + 1, of, at: new Date().toISOString(), ...(damaged ? { damaged } : {}), ...sums };
    this.last = undefined; // a write that fails may still have reached the file, so the next try reads it again
    appendLineDurably(this.path, JSON.stringify(batch));
    this.last = { n: batch.n, of };
    if (statSync(this.path).size > this.limit) this.trim();
  }

  /** The whole record: what is kept here and what is still on file, each call in one of the two. */
  everything(oldest: string, newer: string): CallSums & { cut: boolean; damaged: boolean } {
    let damaged = false;
    const torn = () => { damaged = true; }, read = <T>(path: string) => { try { return readRecords<T>(path, torn); } catch { torn(); return []; } };
    // A line half written and then written again is no loss: the numbers say whether a batch is missing.
    let written: Batch[] = [];
    try { written = readRecords<Batch>(this.path, () => {}); } catch { torn(); }
    const batches = written.filter(batch => Array.isArray(batch?.calls) && Array.isArray(batch.tools)), kept = batches.at(-1)?.of;
    if (batches.some((batch, i) => batch.damaged || (i > 0 && batch.n !== batches[i - 1]!.n + 1))) torn();
    const covered = kept !== undefined && existsSync(oldest) && digestOf(oldest) === kept;
    const live = sumCalls([...(covered ? [] : read<Row>(oldest)), ...read<Row>(newer)]);
    return { calls: [...batches.flatMap(batch => batch.calls), ...live.calls], tools: [...batches.flatMap(batch => batch.tools), ...live.tools],
      cut: batches.length > 0 && batches[0]!.n !== 1, damaged };
  }

  /** Past its own limit the oldest half goes; the number of the first batch left says that some did. */
  private trim(): void {
    const batches = readRecords<Batch>(this.path, () => {});
    if (batches.length < 2) return;
    const temp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temp, batches.slice(Math.ceil(batches.length / 2)).map(batch => `${JSON.stringify(batch)}\n`).join(""), "utf8");
    renameSync(temp, this.path);
  }
}
