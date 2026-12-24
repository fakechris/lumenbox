/**
 * What one conversation has used (INV-3555): the ledger's rows of it, added up. Read from the usage ledger and not from
 * the model-call index, which keeps a few megabytes and then starts over, so it cannot hold a long conversation's total.
 */

import { summariseSpend, type Rates } from "./spend.ts";
import { cacheFigures, isCall, type CacheFigures, type UsageRecord } from "./usage.ts";

/** How many of the latest turns the trend shows. */
const TURNS = 8;

export interface ConversationUsage {
  calls: number;
  /** Every billed token class added together. */
  tokens: number;
  /** Input known not to have come from cache; what is not known either way is `cache.unknownInput`. */
  input: number;
  output: number;
  /** Absent when nothing is known, or a write total of zero leaves out calls that did not say: that is not zero. */
  cacheRead?: number;
  cacheWrite?: number;
  /** The hit rate, and how much of this conversation it speaks for (usage.ts). */
  cache: CacheFigures;
  /** Calls whose provider gave no usable token counts at all, so the totals are too low. */
  uncounted: number;
  /** The latest turns, oldest first; no share where the provider reported none. */
  turns: { at: string; share?: number }[];
  /** Set when older rows of the ledger were dropped: the total starts here. */
  since?: string;
  /** The ledger could not be read, or a row not written: calls may be absent from every figure here. */
  incomplete?: true;
  money?: number;
}

/** `rates` only for a caller who may see money. */
export function conversationUsage(records: readonly UsageRecord[], agentId: string, conversation: string, rates?: Rates): ConversationUsage {
  const rows = records.filter(row => row.agentId === agentId && row.conversation === conversation && isCall(row));
  const { totals, money } = summariseSpend(rows, { rates });
  const cache = cacheFigures(rows), first = records[0];
  const turns = new Map<string, UsageRecord[]>();
  for (const row of rows) {
    if (row.kind !== "turn" || row.turnId === undefined) continue;
    turns.set(row.turnId, [...(turns.get(row.turnId) ?? []), row]);
  }
  return {
    calls: rows.length,
    tokens: totals.inputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheWriteTokens,
    input: totals.inputTokens - cache.unknownInput, output: totals.outputTokens,
    ...(cache.of > 0 ? { cacheRead: totals.cacheReadTokens } : {}),
    ...(totals.cacheWriteTokens > 0 || (rows.length > 0 && cache.writes === rows.length) ? { cacheWrite: totals.cacheWriteTokens } : {}),
    cache,
    uncounted: rows.filter(row => row.metering === "missing" || row.metering === "invalid").length,
    turns: [...turns.values()].slice(-TURNS).map(turn => ({ at: turn[0]!.at, share: cacheFigures(turn).share })),
    ...(first !== undefined && first.seq !== 1 ? { since: first.at } : {}),
    ...(rates !== undefined && money !== undefined ? { money } : {}),
  };
}
