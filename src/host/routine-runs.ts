/**
 * What a routine did, run by run, and when it is stopped for doing it badly (INV-1665).
 *
 * The scheduler has always written `started` / `finished` / `skipped` / `observed` lines to
 * `schedules.jsonl`; nothing read them back except to learn when each routine last ran. So a
 * routine that failed every hour overnight looked, on the page, exactly like one that worked:
 * a "last ran" time. This module is the reading: the ledger folded into runs, newest first, each
 * with one word for how it came out and one line for why.
 *
 * And the consequence, which is the other half of the item: a routine that fails K times in a
 * row is held — paused by the host, with the last failure as the reason — rather than burning a
 * turn every window until a person happens to look. A hold is the host's own state, written to
 * the same ledger, not a line in the box's skill file: an agent that can write the file must not
 * be able to clear a pause the host put there by deleting it.
 *
 * Holds and skips carry a `code` as well as a sentence, so the next reason to stop a routine
 * (a credential it needs is missing, INV-1666) is another code through the same two doors —
 * `skip(slug, reason)` for one window, `hold(slug, reason)` until a person resumes it.
 *
 * The boundary, said wherever a result is shown: **done means this run ended, not that the work
 * was accepted.** A routine that wrote a wrong report and stopped cleanly is done.
 */

import { existsSync, readFileSync } from "node:fs";
import { SUPERSEDED } from "./event-urgency.ts";
import { isRoutineSuccess, type RunResult } from "./run-result.ts";

/** Why a routine did not run, or was stopped. `code` is for machines and tests; `text` is the line a person reads. */
export interface RoutineReason {
  code: "overlap_in_flight" | "consecutive_failures" | (string & {});
  text: string;
  /** What is in the way, when a skip can name it (INV-2646): the card the chat waits on, or who paused the agent. */
  card?: { id: string; title?: string };
  by?: string;
  /** On a skip that stands for several windows (the host was not running): how many, and the first of them. Without `windows`, `since` is when the cause began, where the host knows (event-undelivered.ts). */
  windows?: number;
  since?: string;
}

/** One line of the ledger. Append-only, like everything else durable here. */
export interface RunRecord {
  followup?: import("./review-observation.ts").Followup;
  /** Acknowledged late observations, independent of delivery and work completion. */
  reviewedReceipts?: string[];
  listenerReceipt?: string;
  push?: import("./routine-push.ts").PendingPush;
  pushId?: string;
  deferredWindow?: import("./routine-overlap.ts").DeferredWindow;
  bufferedFrom?: string;
  declaredBlocked?: boolean;
  nextWindow?: string;
  receivedAt?: string;
  scopes?: import("./routine-resources.ts").ProcessScope[];
  boot?: string;
  execution?: import("./routine-execution.ts").ExecutionRef;
  activity?: import("./routine-execution.ts").Activity;
  pendingEffects?: { id: string; tool: string }[];
  recovered?: boolean;
  effect?: "unknown";
  definition?: string;
  scope?: readonly string[];
  authority?: import("./routine-authority.ts").PolicyStamp;
  alertIds?: string[];
  receipt?: import("./routine-incidents.ts").Receipt;
  process?: import("./routine-process.ts").RoutineProcess;
  source?: import("./routine-process.ts").RoutineOrigin;
  trigger?: string;
  slug: string;
  /** On disk, the box the routine lives in when it is not the installation's own (routine-ledger.ts, INV-2756); a line without it is the own box's. */
  box?: string;
  at: string;
  event: "queued" | "execution" | "receipt" | "started" | "finished" | "skipped" | "observed" | "held" | "resumed" | "pause-after" | "ended" | "created" | "unchanged" | "tried";
  /** On `observed`: what would have run, in one line (INV-1458). */
  would?: string;
  /** On `started` and `finished`: the run's own id (routine-runs-live.ts, INV-2850), so the two lines of one run name each other. Absent on older lines. */
  run?: string;
  /** How the host selected the runner on this start. Older rows omit it. */
  runnerSelection?: "default" | "explicit";
  /** Which agent ran it. On `started` and `finished`. */
  agent?: string;
  /** Where the run reports, on `started`: the chat a person opens to see what it said. */
  deliver?: string;
  /** On `started`: fired by a person's "run now" rather than its window. On `skipped`: that run by hand was refused, which takes no window. */
  manual?: boolean;
  /**
   * On `started`: the host's automatic retry n of a run that failed on a passing cause (INV-1741). On a `finished` with no
   * run of its own: retry n never started, and this closes the run that was waiting for it as failed (routine-runs-live.ts, INV-2843).
   */
  retry?: number;
  /** Beside `retry`: the id of the run that failed and is being tried again, or closed (INV-2850). Absent when that run's lines carry no id. */
  retryOf?: string;
  /** On a failed `finished`: retry n is coming, so this failure is not counted in the streak yet — not until that retry ends or is closed. */
  retrying?: number;
  /** Tokens billed to that agent between start and finish, on `finished`. */
  models?: string[];
  tokens?: number;
  /** How long the run took, on `finished`. */
  ms?: number;
  /** How the run came out, on `finished` (INV-1404): done, partial or failed. */
  result?: RunResult;
  /** On `skipped`, `held` and `ended` (routine-end.ts), and on a failed `finished`: why, in a machine word and a sentence. */
  code?: string;
  reason?: string;
  /** On `held` / `resumed`: who did it — "host" for an automatic hold, else the person. On a `skipped` for a paused agent: who paused it. */
  by?: string;
  /** On `pause-after`: the new K. */
  pauseAfter?: number;
  /** On `skipped` (INV-2646): the card in the way and its title then; the windows one line stands for and the first of them. */
  card?: string;
  cardTitle?: string;
  windows?: number;
  since?: string;
  /** On `started`: the routine's own conversation, where the run happens (routine-session.ts, INV-2641). Absent on a run from before it had one. */
  conversation?: string;
  /** On `finished`: what the run reported, in one line — what its next run is told (INV-2641). */
  said?: string;
  /**
   * The routine's own check (routine-check.ts, INV-2653). On `started`: what it answered before this run — `changed`, `failed`
   * (the run was started anyway), `waiting` (it could not answer without the network its outbound permissions withhold until
   * the owner reviews this version; started anyway, not a failure towards the pause, INV-3117), or `owed` (nothing new now, but an earlier change was never handled). On `tried`: what a
   * trial answered. `checkSaid` is its line. A window whose check found nothing new is its own event, `unchanged`, with the note in `reason`.
   */
  check?: "changed" | "unchanged" | "failed" | "waiting" | "owed";
  checkSaid?: string;
  review?: import("./service-review.ts").Review;
  /** IDs covered by this outcome. An empty list discharges nothing, even on a successful run. */
  outcomeAlerts?: string[];
}

/**
 * The ledger's lines, in order. A torn last line is the normal cost of append-only: it is skipped
 * rather than refusing to start, which would make one bad byte turn every automation off.
 */
export function readRunLedger(path: string, incomplete?: () => void): RunRecord[] {
  if (!existsSync(path)) return [];
  const records: RunRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const record = JSON.parse(line) as RunRecord;
      if (typeof record.slug === "string" && !Number.isNaN(Date.parse(record.at))) records.push(record);
      else incomplete?.();
    } catch { incomplete?.(); }
  }
  return records;
}

/** Compare across skipped windows and pre-model failures. Null identifies a legacy run. */
export function previousPolicy(records: readonly RunRecord[], slug: string, agent: string) {
  const last = records.findLast(row => row.slug === slug && row.event === "finished" &&
    (!row.agent || row.agent === agent) && (row.authority || row.said !== undefined || row.result === "done" || row.result === "noop"));
  return last ? last.authority ?? null : undefined;
}

/** One run as a person reads it. */
export interface RoutineRun {
  followup?: import("./review-observation.ts").Followup;
  lastDeliveryMs?: number;
  effect?: "unknown";
  authority?: import("./routine-authority.ts").PolicyStamp;
  alertIds?: string[];
  receipts?: import("./routine-incidents.ts").Receipt[];
  process?: import("./routine-process.ts").RoutineProcess;
  source?: import("./routine-process.ts").RoutineOrigin;
  trigger?: string;
  run?: string;
  at: string;
  outcome: RunResult | "skipped" | "observed" | "running" | "interrupted" | "ended" | "unchanged";
  reason?: string;
  code?: string;
  agent?: string;
  deliver?: string;
  manual?: boolean;
  retry?: number;
  retrying?: number;
  ms?: number;
  models?: string[];
  tokens?: number;
  conversation?: string;
  said?: string;
  check?: RunRecord["check"];
  checkSaid?: string;
}

export interface RoutineHold {
  at: string;
  by: string;
  code: string;
  reason: string;
}

export const DEFAULT_PAUSE_AFTER = 3;
/** A run whose turn never started (INV-2036): failed, with why, but not the routine's failure, so it never counts toward a pause. */
export const NOT_STARTED = "turn_not_started";
/** A run whose turn took nothing up: it never started, or it made way for an urgent event before it was done. Neither is the routine failing. */
export const tookNothing = (code: string | undefined): code is string => code === NOT_STARTED || code === SUPERSEDED;
/** A run the host's restart cut (INV-2850): ended as failed and said to a person, but not the routine failing, so it never counts toward a pause. */
export const INTERRUPTED = "interrupted";
/** What is said of such a run, on its own record and on the record of the event that set it off. */
export const CUT_BY_RESTART = "the host restarted while it was running; it was not resumed and its window is not run again";

/**
 * Folds one routine's ledger lines into runs, newest first. A `started` with no `finished` after
 * it is `running` while this process owns it and `interrupted` once a restart has passed.
 */
export function runsOf(records: readonly RunRecord[], slug: string, options: { limit?: number; running?: boolean; review?: boolean } = {}): RoutineRun[] {
  const runs: RoutineRun[] = [];
  const byRun = new Map<string, RoutineRun>();
  const received = new Map<string, number>();
  let open: RoutineRun | undefined;
  /** The run whose end said a retry was coming. It reads as retrying until that retry starts; not once another run took its place, or the retry was closed. */
  let waiting: RoutineRun | undefined;
  for (const record of records) {
    if (record.slug !== slug) continue;
    if (record.event === "receipt") {
      const target = record.run && byRun.get(record.run);
      if (target && record.receipt) {
        target.receipts ??= [];
        target.receipts.push(record.receipt);
        const at = record.run && received.get(record.run);
        if (typeof at === "number" && record.receipt.kind === "send" && record.receipt.status === "delivered" && !record.receipt.by) {
          const elapsed = Date.parse(record.at) - at;
          if (elapsed >= 0) target.lastDeliveryMs = Math.max(elapsed, target.lastDeliveryMs ?? 0);
        }
      }
      continue;
    }
    if (waiting !== undefined && ((record.event === "started" && record.retry === undefined) || (record.event === "finished" && record.retry !== undefined))) delete waiting.retrying;
    if (record.event === "started" || record.event === "finished") waiting = undefined;
    if (record.event === "finished" && record.retry !== undefined) continue;
    if (record.event === "started") {
      if (open !== undefined) open.outcome = "interrupted";
      open = { at: record.at, outcome: "running", ...(options.review || record.process || record.alertIds ? pick(record, ["trigger", "process", "source", "alertIds"]) : {}),
        ...pick(record, ["run", "agent", "deliver", "manual", "retry", "conversation", "check", "checkSaid"]) };
      if (record.run) byRun.set(record.run, open);
      if (record.run && record.receivedAt) received.set(record.run, Date.parse(record.receivedAt));
      runs.push(open);
    } else if (record.event === "finished") {
      const run = open ?? (runs.push({ at: record.at, outcome: "done" }), runs[runs.length - 1]!);
      // A finish that says nothing about its result came from a runner that did not say; it ended, which is done.
      run.outcome = record.result ?? "done";
      if (options.review && record.followup && record.run && run.run === record.run && run.agent === record.agent)
        run.followup = record.followup;
      Object.assign(run, pick(record, ["agent", "ms", "tokens", "models", "code", "reason", "retrying", "said", "authority", "effect"]));
      if (record.retrying !== undefined) waiting = run;
      open = undefined;
    } else if (record.event === "skipped") {
      runs.push({ at: record.at, outcome: "skipped", ...pick(record, ["agent", "alertIds"]), code: record.code ?? "overlap_in_flight", reason: record.reason ?? "the previous run had not finished" });
    } else if (record.event === "observed") {
      runs.push({ at: record.at, outcome: "observed", ...pick(record, ["agent"]), ...(record.would !== undefined ? { reason: `would have: ${record.would}` } : {}) });
    } else if (record.event === "unchanged") {
      // Its check found nothing new (INV-2653): the window was taken and no turn started. Not a skip, and not a run.
      runs.push({ at: record.at, outcome: "unchanged", ...pick(record, ["agent", "reason"]) });
    } else if (record.event === "ended") {
      runs.push({ at: record.at, outcome: "ended", ...pick(record, ["agent", "code", "reason"]) });
    }
  }
  if (open !== undefined && options.running !== true) open.outcome = "interrupted";
  return runs.slice(-(options.limit ?? 20)).reverse();
}

function pick<K extends keyof RunRecord>(record: RunRecord, keys: readonly K[]): Partial<Pick<RunRecord, K>> {
  const out: Partial<Pick<RunRecord, K>> = {};
  for (const key of keys) if (record[key] !== undefined) out[key] = record[key];
  return out;
}

/**
 * The host's holds on routines and the failure streaks that lead to them.
 *
 * A streak counts finished runs that failed, in a row; a run that ended done or partial ends it,
 * and a skip or an observation does not touch it — neither is the routine trying and failing.
 * A failure the host is about to retry (INV-1741) is not counted either: the window's run ends
 * when its retries do, and only that end is one failure of K.
 * Resuming clears both the hold and the streak, so a routine a person turned back on gets K
 * fresh tries rather than being stopped again by the first failure.
 */
export class RoutineHolds {
  private readonly streaks = new Map<string, { count: number; last?: string }>();
  private readonly holds = new Map<string, RoutineHold>();
  pauseAfter = DEFAULT_PAUSE_AFTER;
  /** Whether a person chose `pauseAfter` (Settings): then it holds on an organisation too (INV-3003). */
  pauseAfterChosen = false;

  /**
   * K for one run: an organisation's agent (continuous) is not held for failing unless a person chose a
   * number; its routine backs off instead (routine-backoff.ts). Otherwise the installation's K.
   */
  pauseAfterFor(continuous: boolean): number {
    return continuous && !this.pauseAfterChosen ? 0 : this.pauseAfter;
  }

  /** Replays one ledger line; the same rules as live, so a restart lands where the process left off. */
  replay(record: RunRecord): void {
    if (record.event === "pause-after" && record.pauseAfter !== undefined) { this.pauseAfter = record.pauseAfter; this.pauseAfterChosen = true; }
    else if (record.event === "finished" && record.retrying === undefined) this.noteFinished(record.slug, record.result, record.reason, record.at, false, record.code);
    else if (record.event === "held") this.holds.set(record.slug, { at: record.at, by: record.by ?? "host", code: record.code ?? "held", reason: record.reason ?? "" });
    else if (record.event === "resumed") this.release(record.slug);
  }

  /**
   * A run finished. Returns the hold it caused, when this failure was the K-th in a row and the
   * routine is not already held — the caller writes it down and says it.
   */
  noteFinished(slug: string, result: RunResult | undefined, reason: string | undefined, at: string, live = true, code?: string, continuous = false): RoutineHold | undefined {
    if (tookNothing(code) || code === INTERRUPTED) return undefined;
    // A completed analysis awaiting consent or confirmation ends the execution failure streak.
    // Its message stays pending independently of the next scheduled analysis.
    if (isRoutineSuccess(result) || (result === "blocked" && (code === "outbox_pending" || code === "delivery_unconfirmed"))) {
      this.streaks.delete(slug);
      return undefined;
    }
    if (result !== "failed") return undefined;
    const streak = { count: (this.streaks.get(slug)?.count ?? 0) + 1, ...(reason !== undefined ? { last: reason } : {}) };
    this.streaks.set(slug, streak);
    const pauseAfter = this.pauseAfterFor(continuous);
    if (!live || pauseAfter <= 0 || streak.count < pauseAfter || this.holds.has(slug)) return undefined;
    const hold: RoutineHold = {
      at,
      by: "host",
      code: "consecutive_failures",
      reason: `failed ${streak.count} times in a row; the last: ${streak.last ?? "the run failed"}`,
    };
    this.holds.set(slug, hold);
    return hold;
  }

  /** Holds a routine for a reason of the caller's (INV-1666's missing credential is one). */
  hold(slug: string, reason: RoutineReason, at: string, by = "host"): RoutineHold {
    const hold = { at, by, code: reason.code, reason: reason.text };
    this.holds.set(slug, hold);
    return hold;
  }

  /** Clears the hold and the streak. Whether there was a hold to clear. */
  release(slug: string): boolean {
    this.streaks.delete(slug);
    return this.holds.delete(slug);
  }

  holdOf(slug: string): RoutineHold | undefined {
    return this.holds.get(slug);
  }

  streakOf(slug: string): number {
    return this.streaks.get(slug)?.count ?? 0;
  }

  all(): { slug: string; hold: RoutineHold }[] {
    return [...this.holds].map(([slug, hold]) => ({ slug, hold }));
  }
}

/** The boundary sentence that goes wherever a "done" is shown. */
export const DONE_MEANS = "Done means the run ended, not that its work was accepted.";

/** What a run's check answered before it, as a few words; undefined for a run with none. */
export function checkWords(run: Pick<RoutineRun, "check" | "checkSaid">): string | undefined {
  if (run.check === undefined) return undefined;
  const said = run.checkSaid !== undefined ? `: ${run.checkSaid}` : "";
  if (run.check === "unchanged") return run.checkSaid ?? "unchanged";
  return run.check === "failed" ? `check failed${said}` : run.check === "waiting" ? `check waiting for outbound review${said}` : run.check === "owed" ? `for an earlier change${said}` : `check found${said === "" ? " something new" : said}`;
}

/** The runs as lines, for the CLI: the same list the page shows. */
export function formatRuns(slug: string, runs: readonly RoutineRun[], hold: RoutineHold | undefined): string[] {
  const lines = [`${slug}${hold !== undefined ? ` — paused by ${hold.by} ${hold.at.slice(0, 16).replace("T", " ")}: ${hold.reason}` : ""}`];
  if (runs.length === 0) lines.push("  no runs recorded");
  for (const run of runs) {
    const how = [run.manual === true ? "by hand" : undefined, run.retry !== undefined ? `retry ${run.retry}` : undefined, run.retrying !== undefined ? "retrying" : undefined, checkWords(run)];
    const extra = [...how, run.agent, run.ms !== undefined ? `${Math.round(run.ms / 1000)}s` : undefined].filter(Boolean).join(", ");
    lines.push(`  ${run.at.slice(0, 19).replace("T", " ")}Z  ${run.outcome.padEnd(11)}${run.reason !== undefined ? ` ${run.reason}` : ""}${extra !== "" ? `  (${extra})` : ""}`);
  }
  lines.push(`  ${DONE_MEANS}`);
  return lines;
}
