/**
 * A routine's runs as the host that is running them holds them: which one is going, which retry is
 * waiting, and when a window of the routine was last accounted for.
 *
 * These were three loose facts in the scheduler — a set of names, a counter beside a timer nobody
 * held, a date written from eight places — and each came apart where two things happened at once or
 * the host restarted:
 *
 *   - **One run at a time, held by the run** (INV-2844). `begin` tests and sets in one step and hands
 *     back a token; only the run holding it lets go. The scheduler takes it before anything it has to
 *     wait for on the way to a start, so "Run now" during a routine's own check is refused as already
 *     running, and a run that ends cannot clear the mark of another.
 *   - **A retry is a state with an owner** (INV-2843). A run that failed on a passing cause writes
 *     `finished {retrying: n}` and its failure is neither counted nor said until the retry is over.
 *     That line is the retry: folded here, live and at start, into what is waiting, with its timer.
 *     The next `started` line of the routine ends the wait, whoever started it — so the timer of a run
 *     somebody already ran again by hand does not fire. A retry that cannot start (the routine was
 *     paused, held or ended, its chat is busy, the host restarted before it was due) is closed: one
 *     more `finished` line naming the retry, and the failure counted and said as any other.
 *   - **One rule for the last window** (INV-2846). `accountsWindow` says which ledger lines account
 *     for a window; the same fold answers live and after a restart, so a run by hand moves a schedule's
 *     phase in neither and a skipped or observed window is not due again in either.
 *
 * And the gap between two ticks is measured instead of assumed: a host that was asleep through a
 * window is, to its routines, a host that was not running (`gap`).
 */

import { retireProcesses, type ScopeBox } from "./routine-resources.ts";
import { RoutineExecutions } from "./routine-execution.ts";
import type { AuthorityCarrier } from "./routine-authority.ts";
import type { MissedEvents } from "./event-undelivered.ts";
import type { Urgency } from "./event-urgency.ts";
import { buildNamedFailure, type NamedFailure, passingFailure, ROUTINE_RETRIES, routineRetryDelayMs } from "./routine-retry.ts";
import { randomUUID } from "node:crypto";
import { CUT_BY_RESTART, INTERRUPTED, type RoutineHolds, type RunRecord, tookNothing } from "./routine-runs.ts";
import { HOST_DOWN } from "./routine-stall.ts";
import type { RunResult } from "./run-result.ts";
import type { RoutineOutcomeDeclaration } from "./routine-outcome.ts";

type Routine = { slug: string; name: string; boxId?: string; urgency?: Urgency; escalate?: string };
type Outcome = { modelFailure?: string; result?: RunResult | undefined; reason?: string | undefined; code?: string | undefined };
type Started = { ok: true } | { ok: false; reason: string };

/**
 * One run of a routine, as an object with one ending (INV-2850): its own id, the routine it holds, what set it off, and
 * where it has got to. It is made by `begin` and ended by `end`, once: a second ending is ignored, so two paths that both
 * see a run over cannot both count it. `missed`: the urgent events its routine could not take, as this run's prompt was
 * told of them — given up when the run ends having started, and by no other run.
 */
export interface Run extends AuthorityCarrier {
  followup?: import("./review-observation.ts").Followup;
  models?: string[];
  onAdmitted?: () => void;
  admitted?: true;
  reconcile?: boolean;
  routineSlug?: string;
  reportExpected?: boolean;
  hostOutbound?: boolean;
  toolScope?: readonly string[];
  clarifying?: boolean;
  historyLength?: number;
  coalesced?: number;
  resumedFrom?: string;
  alertIds?: string[];
  incident?: import("./routine-incidents.ts").IncidentActions;
  source?: import("./routine-process.ts").RoutineOrigin;
  readonly id: string;
  readonly key: string;
  readonly trigger: RunTrigger;
  /** The routine's own conversation while this run is live (INV-2958). */
  conversation?: string;
  state: "taken" | "ended";
  /** How it ended, once it has: absent for a run that was taken and given back without starting. */
  outcome?: Outcome;
  missed?: MissedEvents;
  /** What its tools recorded of its ending as they were called: the declared outcome, a send held in the Outbox (INV-2973). */
  requestHelp?: (kind: import("./routine-help.ts").HelpKind, ids?: string[], asked?: string) => void;
  declared?: RoutineOutcomeDeclaration;
  parked?: { draftId?: string; reason: string };
}
/** What set a run off: its schedule's window, a person's "run now", an event that called it (a webhook, a message), or the host's own retry of a failed run. */
export type RunTrigger = "window" | "manual" | "event" | "retry";
/** The run's hold on its routine, by its older name. */
export type RunToken = Run;

/**
 * A retry that is waiting: which, when, and the failure it stands for until it is over. It is held by the run that
 * failed (`of`, INV-2850), not by the routine: a retry whose run has been replaced by another run of the routine, one
 * that failed and is waiting for a retry of its own, is nobody's, and starts and closes nothing.
 */
interface Retry {
  /** The id of the run that failed. A run from before runs had ids is named by its routine. */
  of: string;
  ids?: string[];
  n: number;
  dueAt: number;
  agent: string;
  reason?: string;
  code?: string;
  deliver?: string;
  /** The routine as this process read it, and the timer: absent on a retry read back from the ledger. */
  skill?: Routine;
  timer?: NodeJS.Timeout;
}

/**
 * Whether a ledger line accounts for a window of its routine: a timed run that started, or a window
 * that was skipped, observed, or answered by the routine's own check. A run by hand is a rehearsal and
 * the host's retry is the same run again, so neither does; nor does the line for windows that passed
 * while the host was not running, which is a count and leaves the newest window to run now.
 */
export function accountsWindow(record: RunRecord): boolean {
  if (record.event === "started") return record.manual !== true && record.retry === undefined;
  if (record.event === "skipped") return record.manual !== true && record.code !== HOST_DOWN;
  return record.event === "observed" || record.event === "unchanged";
}

/** A `finished` line that closes a retry which never started, rather than ending a run. */
export const closesRetry = (record: RunRecord): boolean => record.event === "finished" && record.retry !== undefined;

/** What the scheduler lends: its ledger, its holds, how a failure is said, and how a retry is started. */
export interface LiveDoors {
  holds: RoutineHolds;
  now: () => Date;
  log: (line: string) => void;
  record: (key: string, event: "finished" | "held", extra: Omit<RunRecord, "slug" | "at" | "event">) => boolean | void;
  failed: (failure: NamedFailure) => void;
  retry: (skill: Routine, n: number, of: string) => Promise<Started>;
  /** The exception list's line for a run that ended: the scheduler's `finished`. */
  noted?: (skill: Routine, agent: string, outcome: Outcome, ids?: string[], run?: string, inspect?: import("./routine-retry-policy.ts").Preserved) => void;
  /** Whether the agent runs continuously (an organisation's, INV-3003): its routine is not held for failing unless a person chose so. */
  continuous?: (agent: string) => boolean;
}

export class LiveRuns {
  private readonly going = new Map<string, RunToken>();
  private readonly retries = new Map<string, Retry>();
  private readonly accounted = new Map<string, Date>();
  /** The `started` line of each run with no end yet. After the replay at start, those are the runs a restart cut. */
  readonly executions = new RoutineExecutions();
  private tickedAt: Date | undefined;

  constructor(private readonly doors: LiveDoors) {}

  /** One ledger line, keyed: replayed at start and live after, by the same rule. */
  note(record: RunRecord): void {
    const key = record.slug;
    if (accountsWindow(record)) this.accounted.set(key, new Date(record.at));
    const started = this.executions.open.get(key);
    this.executions.note(record);
    if (record.event !== "started" && record.event !== "finished") return;
    this.needsIsolationCheck.delete(key);
    this.faults.delete(key);
    this.forget(key);
    if (record.event === "started") return;
    if (record.retrying === undefined) return;
    this.retries.set(key, {
      ids: record.outcomeAlerts ?? started?.alertIds ?? [],
      of: record.run ?? key, n: record.retrying, dueAt: Date.parse(record.at) + routineRetryDelayMs(record.retrying), agent: record.agent ?? started?.agent ?? "",
      ...(record.reason !== undefined ? { reason: record.reason } : {}), ...(record.code !== undefined ? { code: record.code } : {}),
      ...(started?.deliver !== undefined ? { deliver: started.deliver } : {}),
    });
  }

  private forget(key: string): void {
    const timer = this.retries.get(key)?.timer;
    if (timer !== undefined) clearTimeout(timer);
    this.retries.delete(key);
  }

  /** The routines whose last run has a start and no end. */
  unfinished(): string[] { return [...this.executions.open.keys()]; }

  /** When a window of the routine was last accounted for. */
  lastRun(key: string): Date | undefined { return this.accounted.get(key); }

  /** A window is being taken now; the line that says how it went is written once the routine's own check has answered. */
  taking(key: string, at: Date): void { this.accounted.set(key, at); }

  /** Takes the routine for one run, or undefined when a run of it is going. Nothing may be awaited between this and the start it is for. */
  begin(key: string, trigger: RunTrigger = "window"): Run | undefined {
    if (this.going.has(key) || this.executions.open.has(key)) return undefined;
    const run: Run = { id: randomUUID(), key, trigger, state: "taken" };
    this.going.set(key, run);
    return run;
  }

  /**
   * The run is over, or was never started. `outcome` is how a run that was started ended: one whose turn started has read
   * what its prompt said of the events before it, and they are counted from nothing (INV-2855). A run that was not
   * started, whose turn never started, or which made way leaves that count whole for the run that does start.
   */
  end(run: Run, outcome?: Outcome): boolean {
    if (run.state === "ended") return false; // one ending: whoever comes second changes nothing
    run.state = "ended";
    if (outcome !== undefined) run.outcome = outcome;
    if (this.going.get(run.key) === run) this.going.delete(run.key);
    if (outcome !== undefined && !tookNothing(outcome.code)) run.missed?.taken();
    return true;
  }

  /**
   * Ends every run the ledger says had started and not ended when the last process stopped (INV-2850). Such a run used
   * to be a line on stderr and nothing else: no ending on the record, nothing on the exception list, nobody told that
   * today's report was not coming. It is now one `finished` line, failed as interrupted, noted and said like any other
   * failure — but not counted toward a pause, because the routine did not fail. Written once: the next start finds it ended.
   */
  private readonly needsIsolationCheck = new Map<string, string>();

  isolationPending(key: string) {
    const row = this.executions.open.get(key);
    return row?.run && !this.going.has(key) && this.needsIsolationCheck.get(key) === row.run
      ? { run: row.run, agent: row.agent } : undefined;
  }

  attestIsolation(key: string, run: string, by: string) {
    const row = this.executions.open.get(key);
    if (!row || this.isolationPending(key)?.run !== run || !by) return false;
    return this.doors.record(key, "finished", { run, by, ...(row.boot ? { boot: row.boot } : {}), ...(row.agent ? { agent: row.agent } : {}),
      result: "failed", code: INTERRUPTED, reason: "Operator verified prior processes stopped. Delivery still requires its own evidence." }) === true;
  }

  async closeCut(routineOf: (key: string) => Routine, boxFor?: (agent: string) => ScopeBox | undefined, only?: string) {
    for (const [key, started] of [...this.executions.open]) {
      if (only !== undefined && only !== key) continue;
      if (this.going.has(key) || (this.executions.decision(started.run) === "active" && !this.faultOf(key))) continue; // this process's own run
      const skill = routineOf(key), agent = started.agent ?? "";
      if (!await retireProcesses(started, boxFor)) {
        if (this.executions.open.get(key)?.run !== started.run || !this.executions.current) continue;
        if (started.run) this.needsIsolationCheck.set(key, started.run);
        this.fault(key, agent, "Cannot confirm that the previous processes stopped. Reconnect the original sandbox or verify isolation before retrying.");
        continue;
      }
      const outcome = { result: "failed" as const, code: INTERRUPTED, reason: CUT_BY_RESTART };
      if (this.doors.record(key, "finished", { agent, ...(started.boot ? { boot: started.boot } : {}), ...(started.run ? { run: started.run } : {}), ...outcome }) === false) continue;
      try { this.doors.noted?.(skill, agent, outcome, started.alertIds, started.run); this.doors.failed(buildNamedFailure(skill, agent, outcome.reason, started.deliver, undefined)); } catch (error) {
        this.doors.log(`${skill.name}: could not say its run was cut by a restart (${error instanceof Error ? error.message : String(error)})`);
      }
    }
  }

  /** What this run's prompt says of the urgent events its routine could not take: read for this run, and kept with it until it ends. */
  told(run: RunToken, missed: MissedEvents | undefined): string {
    if (missed !== undefined) run.missed = missed;
    return missed?.note ?? "";
  }

  persist(key: string, event: RunRecord["event"], extra: Omit<RunRecord, "slug" | "at" | "event">,
    commit: (fields: Omit<RunRecord, "slug" | "at" | "event">) => void) {
    try {
      return this.executions.write(key, event, extra, commit);
    } catch (error) {
      const reason = "Routine journal unavailable. Check storage and permissions before retrying.";
      const run = this.activeFor(key);
      if (run && run.id === extra.run && (event === "started" || event === "finished")) this.end(run);
      this.fault(key, extra.agent ?? this.executions.open.get(key)?.agent ?? "", reason);
      if (event !== "started" && event !== "finished") throw error;
      return false;
    }
  }

  private readonly faults = new Map<string, string>();
  fault(key: string, agent: string, reason: string) {
    if (this.faults.get(key) === reason) return;
    this.faults.set(key, reason);
    this.doors.log(key + ": " + reason);
    try { this.doors.failed(buildNamedFailure({ slug: key, name: key }, agent, reason, undefined, undefined)); }
    catch { this.doors.log("Could not record the routine fault notification."); }
  }
  faultOf(key: string) { return this.faults.get(key); }

  running(key: string): boolean { return this.going.has(key) || this.executions.open.has(key); }

  activeFor(key: string): Run | undefined { return this.going.get(key); }

  /** Resolve a late child by the original run even when two boxes share a conversation name. */
  activeIn(conversation: string, workId?: string): Run | undefined {
    let found: Run | undefined;
    for (const run of this.going.values()) {
      if (run.conversation !== conversation) continue;
      if (workId !== undefined) { if (run.id === workId) return run; continue; }
      if (found) return undefined; // ambiguous inspection across boxes
      found = run;
    }
    return found;
  }

  /**
   * The moment the scheduler looks at what is due. Returns the gap when it has not looked for more than two ticks — the
   * host just started, was asleep, or was stuck — with when it last did, so the windows that passed are written down.
   */
  gap(now: Date, tickMs: number): { since: Date | undefined } | undefined {
    const since = this.tickedAt;
    this.tickedAt = now;
    return since === undefined || now.getTime() - since.getTime() > 2 * tickMs ? { since } : undefined;
  }

  /** Which retry a run that ended this way is owed, when it is: `taken` is the retry that run itself was. */
  retryOwed(key: string, outcome: Outcome, taken: number | undefined): number | undefined {
    if (outcome.result !== "failed" || outcome.code !== undefined || !passingFailure(outcome.modelFailure)) return undefined;
    const n = (taken ?? 0) + 1;
    return n <= ROUTINE_RETRIES && this.doors.holds.holdOf(key) === undefined ? n : undefined;
  }

  /** Never widen a retry of a subset to the original batch or today's entire backlog. */
  retryOrigin(key: string, run: string): Retry | undefined {
    const retry = this.retries.get(key);
    return retry?.of === run ? retry : undefined;
  }

  /** Whether the routine is still waiting for the retry of this run: false once another run took its place, or the retry was closed. */
  awaits(key: string, of: string): boolean { return this.retries.get(key)?.of === of; }

  /** Sets the timer of the retry the run's `finished` line just declared. */
  retryLater(skill: Routine, key: string): void {
    const retry = this.retries.get(key);
    if (retry === undefined) return;
    retry.skill = skill;
    this.doors.log(`${skill.name}: failed on a passing cause; retry ${retry.n} of ${ROUTINE_RETRIES} in ${routineRetryDelayMs(retry.n) / 60_000} min`);
    retry.timer = setTimeout(() => {
      delete retry.timer;
      const refused = (error: unknown): Started => ({ ok: false, reason: error instanceof Error ? error.message : String(error) });
      // Still this retry when the answer comes: a run that started meanwhile ended the wait, and so did a pause that closed it.
      void this.doors.retry(skill, retry.n, retry.of).catch(refused).then(ran => { if (!ran.ok && this.retries.get(key) === retry) this.close(key, ran.reason); });
    }, routineRetryDelayMs(retry.n));
    retry.timer.unref?.();
  }

  /**
   * The retry a routine is waiting for will not start: its failure is closed on the ledger and counted and said like any
   * other. Nothing when no retry is waiting. `routine` names a retry read back from the ledger, which has no routine of its own.
   */
  close(key: string, why: string, routine?: Routine): void {
    const retry = this.retries.get(key), skill = retry?.skill ?? routine;
    if (retry === undefined || skill === undefined) return;
    this.forget(key);
    this.missedRetry(key, skill, retry, why);
  }

  finish(skill: Routine, key: string, agent: string, outcome: Outcome, deliver: string | undefined,
    original: Retry | undefined, run: string, ids: string[], inspect: import("./routine-retry-policy.ts").Preserved): void {
    // Scheduling consumed the pending retry, but admission can still decline its turn.
    if (tookNothing(outcome.code)) {
      if (original) this.missedRetry(key, skill, original, outcome.code);
      return;
    }
    try { this.doors.noted?.(skill, agent, outcome, ids, run, inspect); }
    catch (error) { this.doors.log(skill.name + ": could not note the end: " + String(error)); }
    this.settle(skill, key, agent, outcome, deliver);
  }

  private missedRetry(key: string, skill: Routine, retry: Retry, why: string): void {
    this.doors.log(`${skill.name}: retry ${retry.n} did not start — ${why}`);
    const outcome = { result: "failed" as const, ...(retry.reason !== undefined ? { reason: retry.reason } : {}), ...(retry.code !== undefined ? { code: retry.code } : {}) };
    this.doors.record(key, "finished", { retry: retry.n, ...(retry.of !== key ? { retryOf: retry.of } : {}), agent: retry.agent, ...outcome });
    try { this.doors.noted?.(skill, retry.agent, outcome, retry.ids, retry.of); }
    catch (error) { this.doors.log("Could not record the failed retry: " + String(error)); }
    this.settle(skill, key, retry.agent, outcome, retry.deliver);
  }

  /** Closes every retry the ledger says was waiting when the last process stopped: the host restarted before it was due. */
  closeOrphans(routineOf: (key: string) => Routine): void {
    for (const [key, retry] of [...this.retries]) if (retry.skill === undefined) this.close(key, "the host restarted before it was due", routineOf(key));
  }

  /** A run is over and no retry follows: its failure is one of K, the hold it caused is written down, and a person is told. */
  settle(skill: Routine, key: string, agent: string, outcome: Outcome, deliver: string | undefined): void {
    const { holds, log } = this.doors;
    const continuous = this.doors.continuous?.(agent) === true;
    const hold = holds.noteFinished(key, outcome.result, outcome.reason, this.doors.now().toISOString(), true, outcome.code, continuous);
    if (hold !== undefined) { this.doors.record(key, "held", { by: hold.by, code: hold.code, reason: hold.reason, agent }); log(`${skill.name}: paused — ${hold.reason}`); }
    // A turn that never started is not the routine failing: no message, as it is no pause either.
    if (outcome.result !== "failed" || tookNothing(outcome.code)) return;
    // A routine its failures never pause (K = 0: the organisation default, INV-3003, or a person's choice) is marked continuing:
    // what is said, and when, is the exception episode's (routine-notices.ts) — once per failure window, never once per run (INV-2816).
    const continuing = hold === undefined && holds.pauseAfterFor(continuous) <= 0;
    try { this.doors.failed({ ...buildNamedFailure(skill, agent, outcome.reason, deliver, hold), ...(continuing ? { continuing: true, ...(continuous ? { backsOff: true } : {}) } : {}) }); } catch (error) {
      log(`${skill.name}: could not say it failed (${error instanceof Error ? error.message : String(error)})`);
    }
  }
}
