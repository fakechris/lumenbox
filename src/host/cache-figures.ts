import type { MeteredTokens, UsageRecord } from "./usage.ts";

/**
 * The fraction of a call's input the provider served from cache, or `undefined` when the call
 * had no input to speak of. Total input is every billed input class — a cached prefix is still
 * input — which is the same denominator the estimator calibrates against in turn.ts.
 */
export function cacheReadShare(usage: { inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }): number | undefined {
  const total = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return total > 0 ? usage.cacheReadTokens / total : undefined;
}

/** The provider's own counts, as it gave them; a field it did not give is absent. `input` is a total the cache is part of. */
export interface ReportedUsage { input?: number; cacheRead?: number; cacheWrite?: number }

/**
 * Whether a row's cache read, and its write, is a count the provider gave. Rows since INV-3556 carry what was reported.
 * On an older `cache_unknown` row a count above zero was reported and a zero may be either, so the zero stays unknown.
 */
export function cacheKnown(row: MeteredTokens, field: "cacheRead" | "cacheWrite"): boolean {
  if (row.metering === undefined || row.metering === "complete") return true;
  if (row.metering === "missing" || row.metering === "invalid") return false;
  const counted = row[`${field}Tokens`];
  return row.reported ? row.reported[field] === counted : counted > 0;
}

export interface CacheFigures {
  /** The hit rate, weighted by token over the calls whose cache read is known. */
  share?: number;
  /** How many of the calls that is, and the part of all input tokens they carry. */
  of: number;
  calls: number;
  covered?: number;
  /**
   * Input counted in no cache class, of the calls whose cache read is not known: some of it may have been served from
   * cache. Not the input `covered` leaves out: a write such a call did report is already told apart.
   */
  unknownInput: number;
  writes: number;
}

/** Whether a row is a call that used tokens, and not a refusal or a note about one. */
export function isCall(row: UsageRecord): boolean {
  return row.kind !== "anomaly" && row.rejection === undefined && row.model !== "rejected";
}

/** A row a report over the whole record counts: a call, or a delegation whose calls are known not to be here. */
export function isUse(row: UsageRecord): boolean {
  return row.kind !== "switch" && (isCall(row) || row.anomaly === "unmetered_delegate");
}

/** The one cache hit rate, with how much of the record it speaks for. */
export function cacheFigures(records: readonly UsageRecord[]): CacheFigures {
  const calls = records.filter(isCall);
  const told = calls.filter(row => cacheKnown(row, "cacheRead"));
  const sum = (rows: UsageRecord[]) => rows.reduce((all, row) => ({ inputTokens: all.inputTokens + row.inputTokens,
    cacheReadTokens: all.cacheReadTokens + row.cacheReadTokens, cacheWriteTokens: all.cacheWriteTokens + row.cacheWriteTokens }),
  { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
  const input = (all: ReturnType<typeof sum>) => all.inputTokens + all.cacheReadTokens + all.cacheWriteTokens;
  const known = sum(told), all = sum(calls), whole = input(all);
  return { share: cacheReadShare(known), of: told.length, calls: calls.length, ...(whole > 0 ? { covered: input(known) / whole } : {}), unknownInput: all.inputTokens - known.inputTokens,
    writes: calls.filter(row => cacheKnown(row, "cacheWrite")).length };
}
