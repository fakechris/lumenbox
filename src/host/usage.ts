/**
 * What a turn cost, written down.
 *
 * Every round already reported input, output and cache tokens, and nothing consumed it: no total,
 * no record, no budget. For something that spends its owner's money per token that is the gap with
 * the most consequence, and the data was already there being thrown away.
 *
 * The format is chosen for the thing that will read it, which is a collector pulling from outside
 * the box ([../docs/08-control-plane.md](../docs/08-control-plane.md) §8):
 *
 *   - Append-only JSONL, one record per round. Not aggregated in place, so a metering bug loses a
 *     report rather than the history, and totals stay queries.
 *   - A monotonic sequence number per record, so a reader remembers an offset rather than a
 *     timestamp. A collector that was down for an hour catches up; one that reads by time either
 *     double-counts or skips, depending on which way its clock is wrong.
 *   - The agent and the model on every record. Cost is per tenant in the end, but "which agent
 *     spent it" is the question actually asked, and it cannot be reconstructed later.
 *
 * Deliberately not here: prices. A record says tokens; what a token costs belongs to whoever bills,
 * changes without warning, and would be wrong in a file nobody remembers to update.
 */

import { envNumber } from "../config.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ModelCalls } from "./model-calls.ts";
import { appendLine, readRecords, type LedgerKind } from "./jsonl.ts";
import { DetailArchive, detailBytes, detailDays } from "./detail-archive.ts";
import { UsageHistory, type UsageSum } from "./usage-history.ts";
import { TurnSources, usageLabels, type UsageLabels, type UsageSource } from "./usage-source.ts";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { agentboxHome } from "../config.ts";

/**
 * What a model call was for. Four, because that is how many kinds of call exist.
 *
 * `turn` is the agent thinking. The other three are the harness keeping house around it.
 */
export type UsageKind = "brief" | "turn" | "summarize" | "memory" | "select" | "review" | "delegate" | "anomaly" | "steward" | "handoff" | "recap" | "switch" | "guest";

/**
 * Something the model did that spent nothing and should still be counted (INV-775).
 * `empty_output`: a turn ended with no text and no `NothingToSay` call — silence the runtime
 * cannot tell from a decision. One per turn, on a zero-token row of kind `anomaly`, so a
 * model that does this often shows up in the same ledger as what it costs.
 * `unmetered_delegate`: a delegated engine was started whose model calls do not pass this host, so what it uses is not known (INV-3563).
 */
export type UsageAnomaly = "empty_output" | "prompt_cache_low" | "unmetered_delegate";

/**
 * How many consecutive turns must open with a poor cache read share, and what "poor" is, before
 * the ledger writes one reason line (INV-782). No warmup: the first turn counts.
 */
export const CACHE_LOW_TURNS = Math.max(1, Math.floor(envNumber("AGENTBOX_CACHE_LOW_TURNS", 3)));
export const CACHE_LOW_SHARE = envNumber("AGENTBOX_CACHE_LOW_SHARE", 0.5);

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
export function cacheKnown(row: UsageRecord, field: "cacheRead" | "cacheWrite"): boolean {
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

/** What a row with no kind is reported as. Not a kind: the absence of one. */
export const UNATTRIBUTED = "unattributed";

/**
 * Additive: old rows without this field keep their historical accounting semantics — which
 * means a cache figure of 0 on a row written before 2026-10-20 may be a reported zero or a
 * field the provider never sent; the two were written identically. From that date a row whose
 * provider omitted (or nulled) a cache field carries `cache_unknown`, its cache counts stay 0,
 * and spend.ts lists it as unmeasured instead of pricing the 0 (INV-1260).
 *
 * `cache_unverified` (INV-3556) is the other half: the provider did report its cache, and nobody has checked what it
 * charges for it. The counts stand and the hit rate uses them; money is withheld.
 */
export type UsageMetering = "complete" | "cache_unverified" | "cache_unknown" | "missing" | "invalid";

/**
 * What a provider's usage block says about its own cache fields. The wire's own verdict wins
 * when it gave one (openai-wire.ts sets `metering` itself); otherwise a missing or null
 * cache field is `cache_unknown`, and both present is no mark — the row reads as complete.
 * A zero must mean "reported zero", never "did not say".
 */
export interface ProviderUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  metering?: UsageMetering;
  reported?: ReportedUsage;
}

export function cacheMetering(usage: ProviderUsage): UsageMetering | undefined {
  if (usage.metering !== undefined) return usage.metering;
  const read = usage.cache_read_input_tokens;
  const write = usage.cache_creation_input_tokens;
  return read === undefined || read === null || write === undefined || write === null ? "cache_unknown" : undefined;
}

export type MeteredTokens = Pick<UsageRecord, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "metering" | "reported">;

export const isTokenCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/**
 * The part of a row that says what a call used, from the provider's answer. Every kind of call is written through this.
 * A count that cannot be one (below zero, a fraction) is left out and marks the row `invalid`, so it neither lowers a total nor gets a price.
 */
export function meteredTokens(usage: ProviderUsage | null | undefined): MeteredTokens {
  const said = [usage?.input_tokens, usage?.output_tokens, usage?.cache_read_input_tokens, usage?.cache_creation_input_tokens].map(count => count ?? undefined);
  const [input, output, read, write] = said.map(count => (isTokenCount(count) ? count : undefined));
  const metering = !usage ? "missing" : said.some(count => count !== undefined && !isTokenCount(count)) ? "invalid" : cacheMetering(usage);
  const reported = usage?.reported ?? (read === undefined && write === undefined ? undefined
    : { ...(read !== undefined ? { cacheRead: read } : {}), ...(write !== undefined ? { cacheWrite: write } : {}) });
  return { inputTokens: input ?? 0, outputTokens: output ?? 0, cacheReadTokens: read ?? 0, cacheWriteTokens: write ?? 0,
    ...(metering !== undefined ? { metering } : {}), ...(reported !== undefined ? { reported } : {}) };
}

/**
 * A window on what was spent. Rows fall off the back by age and by count, on purpose:
 * the totals a person asks for are recent ones, and the archive of every call ever made
 * is a cost of its own. Per-turn cost that must survive lives in `turns.jsonl`.
 */
export const LEDGER_KIND: LedgerKind = "feed";

export interface UsageRecord {
  /** Monotonic within this file. What a collector remembers instead of a time. */
  seq: number;
  at: string;
  agentId: string;
  agentName: string;
  /**
   * The piece of work this call belongs to, stable across every resume of it.
   *
   * The field that was missing. Everything worth asking about long work is a join — what did
   * this task cost, which turn was the expensive one, what does a fetch-and-summarise usually
   * run to — and there was nothing to join on: a row carried an agent and a timestamp, so the
   * only available answer was "same agent, near in time", which is a guess.
   *
   * Not `turnId`, which is minted per attempt (`turn.ts`) and would split one long piece of
   * work into as many rows-groups as it had crashes. Optional because rows written before the
   * field existed keep replaying, and they should read as unattributed rather than as a group.
   */
  workId?: string;
  /** This call, once: the id its details are kept under (model-calls.ts), or one of its own. The same id again is the same call reported again. */
  call?: string;
  /** Whose work it was, and who in that work made the call (usage-source.ts). Absent on rows from before 2026-12-24. */
  source?: UsageSource;
  /** Set for the whole process: which environment, which arm of which experiment. */
  labels?: UsageLabels;
  /** Which thread it ran in. A fork child has its own, which is what makes one costable. */
  conversation?: string;
  /** The fork ledger id (`pw-…`) and execution mode when this turn ran inside a fork child (INV-2605). */
  forkId?: string;
  workerModel?: string;
  engine?: string;
  forkMode?: "explore" | "execute";
  /**
   * The box the agent lives in, by name, and the door the conversation came through
   * (INV-431, docs/50 J2). The two cuts Claude Tag's dashboard leads with — "which
   * workspace, which channel burns the money" — and the two this ledger could not answer:
   * every row carried an agent and a thread, and neither is a place. Optional because
   * rows from before keep replaying; those read as "unattributed", never as a place.
   */
  box?: string;
  door?: string;
  /**
   * The call was made in a turn nobody asked for (INV-1844, turn-standing.ts): woken only by
   * teammates or the board, with no request behind any of it. The column that would have shown
   * 2026-11-02 for what it was on the day: 660 million input tokens over three days sat in this
   * ledger under agents' names, and nothing said that no request was behind them.
   */
  unrequested?: true;
  /**
   * The attempt, as opposed to the work — and the key the task board already writes down.
   *
   * `workId` is the right thing to *group* by and the wrong thing to join a task on: every
   * change on the board records the turn it was made in (`TaskChange.run`), and that is a
   * turn id. Without this column the board's own record pointed at nothing, which is why
   * "of 46 tasks, zero can be costed" was true while both files were full of numbers.
   */
  turnId?: string;
  /**
   * What the call was for.
   *
   * The turn loop is one kind of spend and the bookkeeping around it is another: summarising a
   * history, extracting a memory, choosing which memories to show. Those run on the cheap
   * profile and are individually trivial, which is exactly why a grand total says nothing
   * about whether any of them is worth changing.
   *
   * Absent on rows written before the field existed. Those read as `unattributed` rather than
   * being folded into `turn`, because folding them would make the first day after this ships
   * look like a jump in turn cost that never happened.
   */
  kind?: UsageKind;
  /** Set on `anomaly` rows only; see `UsageAnomaly`. */
  anomaly?: UsageAnomaly;
  /** One line saying why, on the rows that carry a reason (`prompt_cache_low`: which segments changed). */
  reason?: string;
  /**
   * Set when a call was refused (INV-1612): `quota_hold` or `retry_after`. Tokens are 0.
   * The spend report skips the row, so a model named "rejected" cannot withhold a bill.
   * Absent on every row written before the field existed.
   */
  rejection?: string;
  /** `cacheReadTokens / total input` for the call that opened a turn (INV-782); on `turn` rows of round 0. */
  cacheShare?: number;
  /**
   * Who this spend is on behalf of — the principal id of whoever drove the turn.
   * Absent for work no person triggered directly: a teammate's wake, a scheduled run.
   * This is what makes "what did each person cost" answerable.
   */
  principal?: string;
  provider: string;
  /** When a fallback answered, the provider it stood in for (INV-1578): fallback spend, kept apart. */
  fallbackFor?: string;
  model: string;
  /** Which round of the turn: a turn that ran long is visible as such. */
  round: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** A numeric zero is not evidence that an OpenAI-compatible provider returned usage. */
  metering?: UsageMetering;
  /** What the provider itself counted, kept whether or not it can be priced (INV-3556). Absent on older rows. */
  reported?: ReportedUsage;
}

export interface UsageTotals {
  records: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** Kept alongside the transcripts: same lifetime, same volume, same backup. */
export function usageLogPath(): string {
  return process.env.AGENTBOX_USAGE_LOG ?? join(agentboxHome(), "usage.jsonl");
}

/**
 * Compacted at this many records, keeping the tail.
 *
 * High enough that a collector polling every few seconds never misses anything, low enough that the
 * file does not become the largest thing in the state directory. Compaction preserves sequence
 * numbers, so a reader's offset stays meaningful across it.
 */
const COMPACT_AT = envNumber("AGENTBOX_USAGE_COMPACT_AT", 20_000);
const KEEP_ON_COMPACT = envNumber("AGENTBOX_USAGE_KEEP", 5_000);
/**
 * How far back compaction always keeps records, whatever the count.
 *
 * Because the rolling budget is summed from this file. Two days covers the 24-hour default budget
 * window with room to spare, so a record still inside the window is never dropped.
 */
const RETAIN_MS = envNumber("AGENTBOX_USAGE_RETAIN_HOURS", 48) * 3_600_000;

/** A piece of single rows is named for the rows it holds and when the first was written: `<first seq>-<last seq>-<ms>`. */
const SPAN = /^(\d+)-(\d+)-(\d+)$/;

export class UsageLog {
  readonly calls: ModelCalls;
  readonly sources = new TurnSources();
  readonly history: UsageHistory;
  /** The rows compaction took off this file, kept as single calls for a time (detail-archive.ts). */
  private readonly detail: DetailArchive;
  private readonly labels = usageLabels(process.env);
  /** Every call still on file, by id: one reported again is not made again. Once compaction has added a call up, its id is gone, and a report of it that late counts as new. */
  private readonly written = new Map<string, number>();
  private compactAt = COMPACT_AT;
  private nextSeq = 1;
  private lines = 0;
  /**
   * Why the numbers here cannot be trusted, once something has gone wrong with the file.
   *
   * A swallowed write means spend happened and was not counted; a failed read means the total is
   * unknown. Both used to come back as zero, which a budget cannot tell from "nothing spent" — so
   * the one condition under which a ceiling matters most was the one that removed it. Sticky for
   * the life of the process: a write that failed is not un-failed by a later one succeeding, and
   * the records it lost are gone.
   */
  private unavailableReason: string | undefined;

  /**
   * The last few turns' opening cache share per agent and conversation, for the low-hit
   * reason line (INV-782). In memory only: the window is three turns and a restart is
   * itself a reason for a cold cache that nobody needs a row about.
   */
  private readonly cacheWindows = new Map<string, { share: number; changed: readonly string[] }[]>();

  constructor(
    private readonly path: string = usageLogPath(),
    private readonly onWarn: (message: string) => void = () => {},
    private readonly now: () => number = Date.now
  ) {
    this.detail = new DetailArchive(path + ".detail", 0.5, now);
    this.calls = new ModelCalls(path + ".calls.jsonl");
    this.history = new UsageHistory(path + ".history.jsonl");
    this.load();
  }

  /** Reads the last sequence number so numbering continues across restarts. */
  private load(): void {
    if (!existsSync(this.path)) return;
    try {
      const lines = readFileSync(this.path, "utf8").split("\n").filter(line => line.trim() !== "");
      this.lines = lines.length;
      for (const line of lines) {
        try { const { call, seq } = JSON.parse(line) as UsageRecord; if (call !== undefined) this.written.set(call, seq); } catch { /* torn: below */ }
      }
      for (let at = lines.length - 1; at >= 0; at--) {
        try {
          const record = JSON.parse(lines[at]!) as UsageRecord;
          if (typeof record.seq === "number") {
            this.nextSeq = record.seq + 1;
            return;
          }
        } catch {
          // A torn last line: keep looking backwards rather than restarting the sequence, which
          // would make two records share a number and a collector silently skip one.
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      // Sticky, like a write failure: if the file existed but could not be read at startup, spend
      // cannot be measured, and the very first budget check must not read that as "nothing spent".
      this.unavailableReason ??= `the usage log could not be read at startup (${detail})`;
      this.onWarn(`usage: cannot read ${this.path} (${detail}); numbering restarts`);
    }
  }

  record(entry: Omit<UsageRecord, "seq" | "at">, now = new Date()): UsageRecord {
    const before = entry.call === undefined ? undefined : this.written.get(entry.call);
    if (before !== undefined) return { ...entry, seq: before, at: now.toISOString() };
    const source = entry.source ?? this.sources.of(entry.turnId), labels = Object.keys(this.labels).length > 0 ? this.labels : undefined;
    const full: UsageRecord = { seq: this.nextSeq++, at: now.toISOString(), call: randomUUID(), ...entry, ...(source ? { source } : {}), ...(labels ? { labels } : {}) };
    this.written.set(full.call!, full.seq);
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendLine(this.path, JSON.stringify(full));
      this.lines++;
      if (this.lines > this.compactAt) this.compact();
    } catch (error) {
      // Never fail a turn over accounting. A lost record is a billing question; a failed turn is
      // the user's work.
      const detail = error instanceof Error ? error.message : String(error);
      this.unavailableReason ??= `a usage record could not be written (${detail})`;
      this.onWarn(`usage: cannot write ${this.path} (${detail})`);
    }
    return full;
  }

  /** Records after `afterSeq`, which is how a collector catches up. */
  since(afterSeq = 0, limit = 1000): UsageRecord[] {
    if (!existsSync(this.path)) return [];
    try {
      return readFileSync(this.path, "utf8")
        .split("\n")
        .filter(line => line.trim() !== "")
        .flatMap(line => {
          try {
            return [JSON.parse(line) as UsageRecord];
          } catch {
            return [];
          }
        })
        .filter(record => typeof record.seq === "number" && record.seq > afterSeq)
        .slice(0, limit);
    } catch (error) {
      // A whole-file read failure, not a torn line — those are skipped per line above and are the
      // normal cost of append-only.
      const detail = error instanceof Error ? error.message : String(error);
      this.unavailableReason ??= `the usage log could not be read (${detail})`;
      this.onWarn(`usage: cannot read ${this.path} (${detail})`);
      return [];
    }
  }

  /**
   * The whole record: what compaction added up, then the single rows, each call in one of the two (usage-history.ts).
   *
   * A batch whose rows are still kept (detail-archive.ts) is read as those rows and not as its sum. So is a piece older
   * than the history's first batch: the history has a size of its own and lets its oldest sums go, and the rows they stood
   * for are no less kept for that. A piece past what the history counts is a copy of rows still in this file, and is not read.
   * `since`: a reader that shows single calls only from that moment on. A piece that ended before it is not opened: its
   * name says when it ended and began, and its batch's sum says the same total.
   * `detailFrom`: when the oldest single row still kept was written, present when something older is left only as a sum; whatever `since` is.
   */
  everything(since?: number): { sums: UsageSum[]; rows: UsageRecord[]; cut: boolean; damaged: boolean; detailFrom?: string } {
    let past: ReturnType<UsageHistory["read"]> = { rows: [], batches: [], covered: 0, damaged: true };
    try { past = this.history.read(); } catch (error) { this.onWarn(`usage: cannot read the history of ${this.path} (${String(error)})`); }
    const kept = this.detail.pieces().flatMap(piece => {
      const span = SPAN.exec(piece.tag);
      return span && Number(span[2]) <= past.covered ? [{ piece, from: Number(span[1]), to: Number(span[2]), began: new Date(Number(span[3])).toISOString() }] : [];
    }).sort((a, b) => a.from - b.from);
    const sums: UsageSum[] = [], rows: UsageRecord[] = [];
    let detailFrom: string | undefined, summed = false;
    // The rows of a piece, `null` when it ended before `since` and was left closed, undefined when it cannot be read whole: a piece is not half used.
    const open = (one: (typeof kept)[number]): UsageRecord[] | null | undefined => {
      if (since !== undefined && one.piece.to < since) return null;
      try {
        let torn = false;
        const single = readRecords<UsageRecord>(one.piece.path, () => { torn = true; });
        return torn || single.length === 0 ? undefined : single;
      } catch { return undefined; }
    };
    const live = this.since(past.covered, Number.MAX_SAFE_INTEGER), early: typeof kept = [];
    for (const one of kept.filter(one => one.to < (past.from ?? 0))) {
      const single = open(one);
      if (single === undefined) continue;
      detailFrom ??= one.began;
      early.push(one);
      if (single) rows.push(...single);
    }
    for (const batch of past.batches) {
      const one = kept.find(one => one.from === batch.from && one.to === batch.to), single = one && open(one);
      if (single === undefined) summed = true; else detailFrom ??= one!.began;
      if (single) rows.push(...single); else sums.push(...batch.rows);
    }
    // Where the record starts: the history's first batch, or further back for as far as kept pieces follow one another to it.
    let first = past.from ?? live[0]?.seq ?? 1;
    for (const one of early.reverse()) if (one.to + 1 === first) first = one.from;
    detailFrom ??= live[0]?.at;
    return { sums, rows: [...rows, ...live], cut: first !== 1, damaged: past.damaged || this.unavailableReason !== undefined, ...(summed && detailFrom !== undefined ? { detailFrom } : {}) };
  }

  /**
   * Why spend cannot be measured, or `undefined` when it can.
   *
   * Exists so a budget can refuse rather than fail open. Returning a number would have meant
   * inventing one, and every number here is either a lie or a licence to spend.
   */
  unavailable(): string | undefined {
    return this.unavailableReason;
  }

  /**
   * Totals over a time window, which is what a rolling budget is actually about.
   *
   * `sinceMs` is a timestamp, not a duration, so the caller owns the clock and this stays testable.
   * A record whose `at` cannot be read counts as inside the window: dropping it would make an
   * unreadable line reduce measured spend, and a budget that fails open on bad data is worse than
   * one that occasionally refuses early.
   */
  totalsSince(sinceMs: number): UsageTotals {
    return this.sum(
      this.since(0, Number.MAX_SAFE_INTEGER).filter(record => {
        const at = Date.parse(record.at ?? "");
        return Number.isNaN(at) || at >= sinceMs;
      })
    );
  }

  /** One person's total billed tokens since a moment — for the per-principal cap. */
  spentSincePrincipal(sinceMs: number, principalId: string): number {
    let total = 0;
    for (const record of this.since(0, Number.MAX_SAFE_INTEGER)) {
      if ((record.principal ?? "") !== principalId) continue;
      const at = Date.parse(record.at ?? "");
      if (!Number.isNaN(at) && at < sinceMs) continue;
      total +=
        record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheWriteTokens;
    }
    return total;
  }

  /**
   * One agent's total billed tokens since a moment — for the per-agent allowance.
   *
   * The unit a person actually reasons about when they say "give it a daily budget and
   * let it decide inside that": the budget belongs to the worker, not to the human who
   * happened to ask, and not to the whole box. Without this the only ceilings were
   * box-wide and per-person, so an agent could not be given room of its own.
   */
  spentSinceAgent(sinceMs: number, agentId: string): number {
    let total = 0;
    for (const record of this.since(0, Number.MAX_SAFE_INTEGER)) {
      if (record.agentId !== agentId) continue;
      const at = Date.parse(record.at ?? "");
      if (!Number.isNaN(at) && at < sinceMs) continue;
      total +=
        record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheWriteTokens;
    }
    return total;
  }

  /** The billed tokens of these turns (INV-2153): a routine run's cost, by its turns' ids rather than its agent's clock. */
  spentByTurns(turnIds: ReadonlySet<string>, onModel?: (model: string) => void): number {
    let total = 0;
    for (const record of this.since(0, Number.MAX_SAFE_INTEGER)) {
      if (record.turnId === undefined || !turnIds.has(record.turnId)) continue;
      if (record.kind === "turn") onModel?.(record.model);
      total += record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheWriteTokens;
    }
    return total;
  }

  /** What an agent was billed in these conversations since a moment (INV-2641): the forks a routine's run sent, each a conversation of its own. */
  spentInConversations(agentId: string, conversations: ReadonlySet<string>, sinceMs: number): number {
    let total = 0;
    for (const record of this.since(0, Number.MAX_SAFE_INTEGER)) {
      if (record.agentId !== agentId || record.conversation === undefined || !conversations.has(record.conversation)) continue;
      const at = Date.parse(record.at ?? "");
      if (!Number.isNaN(at) && at < sinceMs) continue;
      total += record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheWriteTokens;
    }
    return total;
  }

  /**
   * Whether anything has been dropped from the front of this file.
   *
   * Inferred rather than recorded: sequence numbers start at one and survive restarts, so a
   * file whose first record is not `seq: 1` has lost its beginning. No new state to keep in
   * sync, and it stays true for a file compacted by a build that never knew about this.
   */
  compacted(): boolean {
    const first = this.since(0, 1)[0];
    return first !== undefined && first.seq !== 1;
  }

  /** Totals over what is still in the file. Not a billing figure: compaction drops the tail. */
  totals(afterSeq = 0): UsageTotals {
    return this.sum(this.since(afterSeq, Number.MAX_SAFE_INTEGER));
  }

  /**
   * Spend since a moment, broken out by the person it was on behalf of.
   *
   * Work no person triggered directly — a teammate's wake, a scheduled run — is
   * grouped under an empty principal, so nothing is dropped and the parts sum to the
   * whole. This is the "what did each person cost" the framework asks for.
   */
  byPrincipalSince(sinceMs: number): { principal: string; totals: UsageTotals }[] {
    const groups = new Map<string, UsageRecord[]>();
    for (const record of this.since(0, Number.MAX_SAFE_INTEGER)) {
      const at = Date.parse(record.at ?? "");
      if (!Number.isNaN(at) && at < sinceMs) continue;
      const key = record.principal ?? "";
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(record);
    }
    return [...groups.entries()]
      .map(([principal, records]) => ({ principal, totals: this.sum(records) }))
      .sort((a, b) => b.totals.outputTokens - a.totals.outputTokens);
  }

  /**
   * Spend broken out by what the call was for.
   *
   * The question this answers that a grand total cannot: the housekeeping calls are cheap and
   * frequent, so a day that reads as expensive is either an agent doing a lot of thinking or a
   * compaction loop, and those want completely different responses.
   */
  byKind(sinceMs = 0): { kind: string; totals: UsageTotals }[] {
    const groups = new Map<string, UsageRecord[]>();
    for (const record of this.since(0, Number.MAX_SAFE_INTEGER)) {
      const at = Date.parse(record.at ?? "");
      if (!Number.isNaN(at) && at < sinceMs) continue;
      const key = record.kind ?? UNATTRIBUTED;
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(record);
    }
    return [...groups.entries()]
      .map(([kind, records]) => ({ kind, totals: this.sum(records) }))
      .sort((a, b) => b.totals.outputTokens - a.totals.outputTokens);
  }

  /**
   * Bills one call that is not the agent thinking.
   *
   * The turn loop writes its own row with everything it knows; this is for the three calls
   * around the edges, which know their model and their tokens and little else. It exists so
   * that "what did the model cost" stops meaning "what did the turn loop cost", which is what
   * it silently meant while these three were unmetered.
   *
   * `principal` was missing here while the turn rows carried it, so summarisation, memory
   * and selection spend for a person's work landed in the unattributed group: a
   * per-principal total was the turn's cost and not the work's. Found by the identity-box
   * review, which had been told this attribution already worked.
   */
  recordAside(options: {
    kind: UsageKind;
    workerModel?: string;
    agentId: string;
    agentName: string;
    provider: string;
    model: string;
    usage: ProviderUsage;
    turnId?: string;
    workId?: string;
    conversation?: string;
    /** Who this is on behalf of. Absent when nobody drove it — a wake, a scheduled run. */
    principal?: string;
  }): void {
    this.record({
      kind: options.kind,
      ...(options.workerModel ? { workerModel: options.workerModel } : {}),
      agentId: options.agentId,
      agentName: options.agentName,
      provider: options.provider,
      model: options.model,
      // Not a round of anything: these calls sit outside the loop that counts rounds.
      round: 0,
      ...(options.turnId !== undefined ? { turnId: options.turnId } : {}),
      ...(options.workId !== undefined ? { workId: options.workId } : {}),
      ...(options.conversation !== undefined ? { conversation: options.conversation } : {}),
      ...(options.principal !== undefined ? { principal: options.principal } : {}),
      ...meteredTokens(options.usage),
    });
  }

  /**
   * Counts one thing the model did wrong that cost nothing (INV-775). A zero-token row, so the
   * totals it joins are unchanged and `byKind` shows it under `anomaly`.
   */
  noteAnomaly(options: {
    anomaly: UsageAnomaly;
    agentId: string;
    agentName: string;
    provider: string;
    model: string;
    round: number;
    workId?: string;
    turnId?: string;
    conversation?: string;
  }): void {
    this.record({
      kind: "anomaly",
      anomaly: options.anomaly,
      agentId: options.agentId,
      agentName: options.agentName,
      provider: options.provider,
      model: options.model,
      round: options.round,
      ...(options.workId !== undefined ? { workId: options.workId } : {}),
      ...(options.turnId !== undefined ? { turnId: options.turnId } : {}),
      ...(options.conversation !== undefined ? { conversation: options.conversation } : {}),
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  }

  /**
   * Notes what share of a turn's opening call came from cache, and which prompt segments moved
   * since the previous turn (INV-782). When `CACHE_LOW_TURNS` consecutive turns in one
   * conversation open below `CACHE_LOW_SHARE` and some segment changed inside that window, one
   * `prompt_cache_low` row is written naming the segments, and the window starts over — so a
   * cache that stays cold for twenty turns produces a row every N turns, not one per turn.
   * A window with no change in it writes nothing: a low share with a stable prompt is the
   * provider's business (an eviction, a different backend), not a prompt assembly bug.
   *
   * A call with no input at all is not evidence either way and does not advance the window.
   */
  notePromptCache(options: {
    agentId: string;
    agentName: string;
    provider: string;
    model: string;
    round: number;
    usage: { inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
    /** Segments that differ from the previous turn; `undefined` when there was no previous turn to compare with. */
    changed: readonly string[] | undefined;
    workId?: string;
    turnId?: string;
    conversation?: string;
  }): { share: number | undefined; reason?: string } {
    const share = cacheReadShare(options.usage);
    if (share === undefined) return { share };
    const key = `${options.agentId}\u0000${options.conversation ?? ""}`;
    const window = this.cacheWindows.get(key) ?? [];
    window.push({ share, changed: options.changed ?? [] });
    while (window.length > CACHE_LOW_TURNS) window.shift();
    this.cacheWindows.set(key, window);
    if (window.length < CACHE_LOW_TURNS || window.some(turn => turn.share >= CACHE_LOW_SHARE)) return { share };
    const segments = [...new Set(window.flatMap(turn => turn.changed))];
    if (segments.length === 0) return { share };
    const reason =
      `cache read share below ${CACHE_LOW_SHARE} for ${CACHE_LOW_TURNS} turns ` +
      `(${window.map(turn => turn.share.toFixed(2)).join(", ")}); prompt changed in: ${segments.join(", ")}`;
    this.record({
      kind: "anomaly",
      anomaly: "prompt_cache_low",
      reason,
      agentId: options.agentId,
      agentName: options.agentName,
      provider: options.provider,
      model: options.model,
      round: options.round,
      ...(options.workId !== undefined ? { workId: options.workId } : {}),
      ...(options.turnId !== undefined ? { turnId: options.turnId } : {}),
      ...(options.conversation !== undefined ? { conversation: options.conversation } : {}),
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    this.cacheWindows.set(key, []);
    return { share, reason };
  }

  /** How many times each anomaly happened since a timestamp, most frequent first. */
  anomaliesSince(sinceMs = 0): { anomaly: UsageAnomaly; count: number }[] {
    const counts = new Map<UsageAnomaly, number>();
    for (const record of this.since(0, Number.MAX_SAFE_INTEGER)) {
      if (record.anomaly === undefined) continue;
      const at = Date.parse(record.at ?? "");
      if (!Number.isNaN(at) && at < sinceMs) continue;
      counts.set(record.anomaly, (counts.get(record.anomaly) ?? 0) + 1);
    }
    return [...counts.entries()].map(([anomaly, count]) => ({ anomaly, count })).sort((a, b) => b.count - a.count);
  }

  sum(records: readonly UsageRecord[]): UsageTotals {
    return records.reduce<UsageTotals>(
      (sum, record) => ({
        records: sum.records + 1,
        inputTokens: sum.inputTokens + record.inputTokens,
        outputTokens: sum.outputTokens + record.outputTokens,
        cacheReadTokens: sum.cacheReadTokens + record.cacheReadTokens,
        cacheWriteTokens: sum.cacheWriteTokens + record.cacheWriteTokens,
      }),
      { records: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    );
  }

  /**
   * Rewrites the file with its tail. Temp plus rename, so a reader never sees half a file.
   *
   * Keeps the last `KEEP_ON_COMPACT` records *and* everything newer than a retention horizon,
   * whichever is larger. The horizon matters: the rolling budget is measured from this file, and
   * dropping records that are still inside the budget window would make a box that spent its whole
   * budget in a burst read as having spent almost nothing right afterwards — the ceiling stops
   * applying exactly when it should bite. Two days comfortably covers the 24-hour default window.
   */
  private compact(now = this.now()): void {
    try {
      const all = this.since(0, Number.MAX_SAFE_INTEGER);
      const horizon = now - RETAIN_MS;
      const byCount = all.slice(-KEEP_ON_COMPACT);
      const oldestKept = byCount.length > 0 ? Date.parse(byCount[0]!.at) : now;
      // If the count-tail already reaches past the horizon, it is enough; otherwise widen to the
      // horizon so no in-window record is lost.
      const recent = all.findIndex((record, index) => index >= all.length - KEEP_ON_COMPACT || Date.parse(record.at) >= horizon);
      // One cut, the older side summed and the newer kept, so a clock set back in between leaves no row on both sides or neither.
      const kept = Number.isFinite(oldestKept) && oldestKept <= horizon ? byCount : all.slice(Math.max(0, recent));
      try {
        // The single rows are set aside first, then added up: with either not written, nothing is cut.
        const covered = this.history.covered(), fresh = all.slice(0, all.length - kept.length).filter(record => record.seq > covered);
        if (fresh.length > 0 && detailDays() > 0 && detailBytes() > 0) {
          const from = fresh[0]!.seq, newest = Date.parse(fresh.at(-1)!.at);
          this.detail.drop(tag => tag.startsWith(`${from}-`)); // what an earlier try left, when its sum was not written
          const end = Number.isNaN(newest) ? now : newest, oldest = Date.parse(fresh[0]!.at);
          this.detail.put(end, `${from}-${fresh.at(-1)!.seq}-${Number.isNaN(oldest) ? end : oldest}`, fresh.map(record => `${JSON.stringify(record)}\n`).join(""));
        }
        this.history.keep(all.slice(0, all.length - kept.length));
      } catch (error) {
        // Rows nobody added up are not dropped. The ledger grows a little and this is tried again.
        this.compactAt = this.lines + 1_000;
        throw error;
      }
      this.compactAt = COMPACT_AT;
      const temp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(temp, kept.map(record => `${JSON.stringify(record)}\n`).join(""), "utf8");
      renameSync(temp, this.path);
      for (const [call, seq] of this.written) if (seq < (kept[0]?.seq ?? Infinity)) this.written.delete(call);
      this.lines = kept.length;
      this.detail.prune();
      this.onWarn(`usage: compacted to the most recent ${kept.length} records`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`usage: cannot compact ${this.path} (${detail})`);
    }
  }
}
