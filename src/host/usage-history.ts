import { orgStream, appendOrg } from "./org-db.ts";
/**
 * What compaction takes off the usage ledger, added up instead of dropped (INV-3563).
 *
 * The ledger is a window (usage.ts): past its limit the oldest rows go. Their totals stay here, one row for each quarter
 * of an hour, turn and combination of everything a report can group by, so any total over the whole record is the same
 * before and after a compaction. What is gone is the single call: which round it was, and its own count.
 *
 * One batch is one line, naming the ledger rows it stands for. A host that stops between writing the batch and cutting
 * the ledger leaves both on disk, and `covered` says which rows are already counted, so none is counted twice.
 */

import { existsSync, statSync, renameSync, writeFileSync } from "node:fs";
import { appendLineDurably, readRecords, type LedgerKind } from "./jsonl.ts";
import { cacheKnown, isUse, type UsageRecord } from "./usage.ts";

export const LEDGER_KIND: LedgerKind = "feed";

/** Every time zone's day starts on a quarter of an hour, so a sum over one belongs to one day wherever it is read. */
export const BUCKET_MS = 15 * 60_000;
const LIMIT_BYTES = 32 * 1024 * 1024;

/** One or more calls that agree on everything but when, within a quarter of an hour. */
export type UsageSum = Omit<UsageRecord, "seq" | "round" | "call" | "reported" | "cacheShare" | "reason"> & {
  calls: number;
  inputBand?: string;
  known: { read: boolean; write: boolean };
};
interface Batch { from: number; to: number; at: string; rows: UsageSum[] }

export function inputBand(row: Pick<UsageRecord, "inputTokens" | "cacheReadTokens" | "cacheWriteTokens">) {
  const n = row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens;
  return n < 8000 ? "<8k" : n < 32000 ? "8–32k" : n < 128000 ? "32–128k" : "≥128k";
}

export function sumUsage(records: readonly UsageRecord[]): UsageSum[] {
  const sums = new Map<string, UsageSum>();
  for (const record of records) {
    if (!isUse(record)) continue;
    const { seq: _seq, at, round: _round, call: _call, reported: _reported, cacheShare: _share, reason: _reason,
      inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, ...same } = record;
    const time = Date.parse(at);
    const cut = { ...same, inputBand: inputBand(record), at: Number.isNaN(time) ? at : new Date(Math.floor(time / BUCKET_MS) * BUCKET_MS).toISOString(),
      known: { read: cacheKnown(record, "cacheRead"), write: cacheKnown(record, "cacheWrite") } };
    const key = JSON.stringify(Object.entries(cut).sort(([a], [b]) => (a < b ? -1 : 1)));
    const sum = sums.get(key);
    if (!sum) { sums.set(key, { ...cut, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, calls: 1 }); continue; }
    sum.calls++;
    sum.inputTokens += inputTokens; sum.outputTokens += outputTokens;
    sum.cacheReadTokens += cacheReadTokens; sum.cacheWriteTokens += cacheWriteTokens;
  }
  return [...sums.values()];
}

export class UsageHistory {
  private readonly path: string;
  private readonly limit: number;
  constructor(path: string, limit = LIMIT_BYTES) { this.path = path; this.limit = limit; }

  /** Throws when the batch could not be kept, and then the ledger must not be cut. */
  keep(records: readonly UsageRecord[]): void {
    const covered = this.covered(), fresh = records.filter(record => record.seq > covered);
    if (fresh.length === 0) return;
    const batch: Batch = { from: fresh[0]!.seq, to: fresh.at(-1)!.seq, at: new Date().toISOString(), rows: sumUsage(fresh) };
    if (!appendOrg(this.path, JSON.stringify(batch))) appendLineDurably(this.path, JSON.stringify(batch));
    if (!orgStream(this.path) && statSync(this.path).size > this.limit) this.trim();
  }

  /** `batches`: each batch with the rows it stands for, by their numbers, so a reader holding those rows can use them instead. */
  read(): { rows: UsageSum[]; batches: { from: number; to: number; rows: UsageSum[] }[]; from?: number; covered: number; damaged: boolean } {
    let damaged = false;
    const db = orgStream(this.path);
    const batches = (db ? db.lines("usage.jsonl.history.jsonl").map(line => JSON.parse(line) as Batch) : readRecords<Batch>(this.path, () => { damaged = true; })).filter(batch => Array.isArray(batch?.rows));
    return { rows: batches.flatMap(batch => batch.rows), batches, ...(batches[0] ? { from: batches[0].from } : {}), covered: batches.at(-1)?.to ?? 0, damaged };
  }

  /** The number of the last row added up. */
  covered(): number { return orgStream(this.path) || existsSync(this.path) ? this.read().covered : 0; }

  /** Past its own limit the oldest half goes; `from` then says where the record starts. */
  private trim(): void {
    const batches = readRecords<Batch>(this.path, () => {});
    if (batches.length < 2) return;
    const temp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temp, batches.slice(Math.ceil(batches.length / 2)).map(batch => `${JSON.stringify(batch)}\n`).join(""), "utf8");
    renameSync(temp, this.path);
  }
}
