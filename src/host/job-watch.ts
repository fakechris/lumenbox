import type { WorkStamp, StopResource } from "../agents/work-attention.ts";
/**
 * The commands a turn let go of (INV-1461): a foreground command that outlived its window
 * became a job, and somebody has to notice when it ends and tell the agent.
 *
 * The turn that started it has moved on — that is the point; the person's next message must
 * not wait behind a build. So this watches the job from outside any turn: a long wait on the
 * box per job, and when it ends, one host message into the agent's conversation on the
 * background lane, which the bus runs after anything a person has queued. A job that runs
 * past the cap is killed and the agent is told that too; one left running on purpose with
 * `background: true` is watched only when the agent asked for an `on_end`.
 *
 * Not every end is worth a turn (INV-1613). Each job carries an `on_end`: the default for a
 * command that outlived its window wakes the agent only on failure, and the rest go on the
 * record the next turn opens with. Ends that do wake are held for a short window and merged,
 * so ten jobs finishing together open one turn, not ten.
 *
 * The watch itself is in memory, but the wake it owes is not (INV-2652): a job whose end may wake
 * is written to the pending-work ledger as the watch begins and settled once the agent has been
 * told, so a host that restarts in between watches the job again (`recover`) — the job is on the
 * box's own list and outlived the host. Before this the restart forgot it, and "I'll tell you when
 * the build finishes" depended on nothing going wrong for half an hour. An end that only goes on
 * the record for the next turn is still in memory: nobody was promised a wake for it.
 *
 * Three facts are kept apart (INV-3403): what became of the job, whether the agent was told, and whether
 * its model can answer now. The first is written down as soon as it is known and is never asked or judged
 * again; a notice that cannot be delivered waits, whatever the reason, and still says what happened then.
 */

import { recordedParent } from "../agents/recovery-identity.ts";
import { inheritedRoutine } from "../agents/routine-identity.ts";
import { type JobEnd, type OnEnd, wakesFor } from "./job-end.ts";
import { type JobReceipt, mergedEndsNote, sameJobWork } from "../agents/job-receipt.ts";
export { mergedEndsNote } from "../agents/job-receipt.ts";
import type { PendingWork } from "./pending-work.ts";

export const JOB_WATCH_CAP_MS = 30 * 60_000;
/** The ledger kind of a wake owed for a job's end (INV-2652). */
export const JOB_WAKE = "job-wake";
/** How long one wait on the box lasts before it is asked again. */
const POLL_MS = 60_000;
/** How long an end that wakes is held so others finishing close behind join the same turn. */
export const MERGE_WINDOW_MS = 30_000;
/** How long a box that cannot be asked about a job is asked again before the job's end is given up as unknown, and how often (INV-2851). */
export const JOB_LOST_AFTER_MS = 10 * 60_000;
/** How long a job is kept watched with no box connected at all before the same is done. */
export const JOB_BOXLESS_AFTER_MS = 24 * 3_600_000;
const RETRY_MS = 15_000;
/** After a wake whose turn failed, how long before the notice is tried again: doubled at each failure, up to the last. */
const REDELIVER_MS = 60_000;
const REDELIVER_MAX_MS = 3_600_000;
/** Recorded ends kept per conversation; older ones fall off, the log file still has them. */
const RECORD_CAP = 40;

export interface WatchedJob {
  scope?: import("./child-scope.ts").ChildScope;
  owner?: "ordinary";
  execution?: import("./routine-execution.ts").ExecutionRef;
  work?: WorkStamp;
  agentId: string;
  conversation: string;
  /** The box's generation when the watch began (INV-1476): a wake for an earlier one is dropped. */
  generation?: number;
  jobId: string;
  command: string;
  startedAt: number;
  /** What the end is worth (INV-1613); absent means wake_on_failure. */
  onEnd?: OnEnd;
  /** For wake_on_failure: output text that also wakes. */
  wakeWhen?: string;
  /** False for a job the agent chose to run in the background: its length is its own business, so the cap does not kill it. */
  capped?: boolean;
}

export interface JobWatchBox {
  waitForJob(request: { job_id: string; timeout_ms?: number }, signal?: AbortSignal): Promise<{
    job_id?: string; pid?: number; exitUnknown?: true; running: boolean; exit_code?: number; interrupted?: boolean; log_path: string; tail: string; reason: string;
  }>;
  killJob(jobId: string): Promise<unknown>;
}

export async function stopAndConfirmJob(box: JobWatchBox, jobId: string, timeoutMs = 5_000): Promise<{ confirmed: boolean; reason?: string }> {
  let killError: string | undefined;
  try { await box.killJob(jobId); }
  catch (error) { killError = error instanceof Error ? error.message : String(error); }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const status = await box.waitForJob({ job_id: jobId, timeout_ms: Math.min(250, Math.max(1, deadline - Date.now())) });
      if (!status.running) {
        if (status.reason === "exited" && status.interrupted !== true) return { confirmed: true };
        return { confirmed: false, reason: status.interrupted === true ? "box daemon restart left the job exit unknown" : "job exit was not confirmed" };
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { confirmed: false, reason: `could not verify job exit: ${detail}${killError ? `; stop request failed: ${killError}` : ""}` };
    }
  }
  return { confirmed: false, reason: `job remained running after stop request${killError ? `: ${killError}` : ""}` };
}

export interface JobWatchDeps {
  exitReceipt?: (job: WatchedJob, box: JobWatchBox, receipt: Awaited<ReturnType<JobWatchBox["waitForJob"]>>) => void;
  observed?: (job:WatchedJob,end:JobEnd) => void;
  isCancelled?: (workId: string) => boolean;
  started?: (job: WatchedJob) => void; released?: (job: WatchedJob) => void;
  /** The box stopped answering about the job, or no box is connected (`false`); it answers again (`true`). What a person reads of the work follows it (INV-2851). */
  reach?: (job: WatchedJob, reachable: boolean) => void;
  /** The box the job runs on; undefined when none is connected, which ends the watch. */
  box: (agentId?: string) => JobWatchBox | undefined;
  /**
   * Tells the agent, in its conversation, as a host message. Resolves once the notice has been kept for whoever it is for;
   * `"gone"` when there is nobody to tell any more: the request is over, or the run that owned it. Throws while it could not
   * be kept: the notice stays owed. Any other value means kept.
   */
  wake: (agentId: string, conversation: string, text: string, work?: WorkStamp, receipts?: JobReceipt[], execution?: WatchedJob["execution"], scope?: WatchedJob["scope"]) => Promise<unknown>;
  /** Whether the agent's model can answer now; false keeps the notice owed and opens no turn. Absent: always. */
  ready?: (agentId: string, scope?: WatchedJob["scope"]) => Promise<boolean>;
  withdraw?: (agentId: string, conversation: string, jobId: string, work?: WorkStamp) => void;
  /** The current generation of the agent's box (INV-1476); absent means generations are not tracked. */
  generation?: (agentId: string) => number;
  log: (line: string) => void;
  /** Every end, woken for or not (INV-1741): the exception list counts a failed one and resolves on a success. */
  ended?: (job: WatchedJob, end: JobEnd) => void;
  /** Where an owed wake is written down (INV-2652); read at each use, because the ledger is opened after the watch is built. Absent: in memory only. */
  ledger?: () => Pick<PendingWork, "open" | "prepare" | "noted" | "commit" | "dropped"> | undefined;
  now?: () => number;
  capMs?: number;
  pollMs?: number;
  mergeMs?: number;
  /** How long a box may fail to answer about a job (`lostAfterMs`), or no box be connected (`boxlessAfterMs`), before the job's end is given up as unknown (INV-2851); asked again every `retryMs` meanwhile. */
  lostAfterMs?: number;
  retryMs?: number;
  boxlessAfterMs?: number;
}

/** An end the agent was not woken for, kept for its next turn. */
export interface RecordedEnd {
  root?: string;
  workGeneration?: number;
  workEpoch?: number;
  workId?: string;
  jobId: string;
  command: string;
  exit_code?: number;
  interrupted?: boolean;
  killed?: boolean;
  log_path: string;
  at: number;
}

type Ended = { exit_code?: number; interrupted?: boolean; log_path: string; tail: string };

/** The message the agent gets when a job it let go of ends. */
export function jobEndedNote(job: WatchedJob, ended: Ended, killed: boolean): string {
  const how = killed
    ? `was stopped after ${Math.round(JOB_WATCH_CAP_MS / 60_000)} minutes, the limit for a command a turn left running`
    : ended.interrupted === true
      ? "ended with its exit unknown (the box daemon restarted under it)"
      : `finished with exit code ${ended.exit_code}`;
  const tail = ended.tail.trim() === "" ? "(no output at the end)" : ended.tail.trim().slice(-2_000);
  return (
    `[A command you started earlier ${how}: ${job.jobId}]\n` +
    `Command: ${job.command.slice(0, 200)}\n` +
    `Full log: ${ended.log_path}\n\n` +
    `Last output:\n${tail}\n\n` +
    "Continue any unfinished work. Report a result the person is waiting for, a changed conclusion, or a blocker that needs them. " +
    "For a duplicate or superseded result with nothing new to deliver, call NothingToSay with the reason when available."
  );
}

/** The message for a job the last process was watching, when the box can no longer say what became of it. */
export function lostJobNote(job: WatchedJob, detail: string, restarted = true): string {
  return (
    `[A command you started earlier ${restarted ? "was being watched when the host restarted, and its end could not be read" : "could no longer be followed: the computer it runs on stopped answering about it"}: ${job.jobId}]\n` +
    `Command: ${job.command.slice(0, 200)}\n` +
    `Why: ${detail.slice(0, 200)}\n\n` +
    `Whether it finished is not known. Check what it was meant to produce before relying on it; tell the person if this changes an outcome they need. Otherwise call NothingToSay when available.`
  );
}

class StopUnconfirmed extends Error {
  constructor() { super("told to stop at the cap and still not seen to end"); }
}

/** The message for a job that passed the cap, was told to stop, and was never seen to end. */
export function stillRunningNote(job: WatchedJob): string {
  return (
    `[A command you started earlier passed the ${Math.round(JOB_WATCH_CAP_MS / 60_000)}-minute limit and was told to stop, but it has not been seen to end: ${job.jobId}]\n` +
    `Command: ${job.command.slice(0, 200)}\n\n` +
    "It may still be running, and it is no longer watched. Use Jobs to see its state before relying on its result or starting it again."
  );
}

export class JobWatch {
  private readonly open = new Map<string, WatchedJob>();
  private readonly recorded = new Map<string, RecordedEnd[]>();
  private readonly unconfirmedStops = new Map<string, string[]>();
  private readonly suppressedWakeConversations = new Set<string>();
  /** How each job ended, in words that carry nothing of the job's own (`JobReceipt.brief`). */
  private readonly briefs = new Map<string, string>();
  private readonly held = new Map<string, { entries: { job: WatchedJob; note: string }[]; timer: ReturnType<typeof setTimeout>; resolve: () => void; done: Promise<void> }>();
  /** Ended jobs whose notice is on its way: in the merge window, or in the turn it woke. */
  private readonly delivering = new Map<string, WatchedJob>();
  /** Notices not delivered yet: how many wakes failed, when the next may go, and whether the wait was said. */
  private readonly undelivered = new Map<string, { failures: number; after: number; said?: true }>();
  private readonly read = new WeakSet<WatchedJob>();
  private readonly settled = new WeakSet<WatchedJob>();
  private readonly released = new WeakSet<WatchedJob>();
  /** Jobs told to stop at the cap and not seen to end, since when. */
  private readonly stopAsked = new WeakMap<WatchedJob, number>();
  private readonly controllers = new Map<WatchedJob, AbortController>();
  private readonly pauses = new Set<{ timer: ReturnType<typeof setTimeout>; resume: () => void }>();
  private stopped = false;

  constructor(private readonly deps: JobWatchDeps) {}

  /** Stops all active watches, aborts in-flight waits, and cancels pending wake timers (INV-2722). */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    for (const entry of this.held.values()) { clearTimeout(entry.timer); entry.resolve(); }
    this.held.clear();
    this.delivering.clear();
    for (const pause of this.pauses) { clearTimeout(pause.timer); pause.resume(); }
    this.pauses.clear();
    this.open.clear();
  }

  /** Waits before asking the box again; a stop ends the wait at once. */
  private pause(ms: number): Promise<void> {
    return new Promise(resume => {
      const entry = { timer: setTimeout(() => { this.pauses.delete(entry); resume(); }, ms), resume };
      entry.timer.unref?.();
      this.pauses.add(entry);
    });
  }

  /** Whether a wake for this job's end is still written down as owed. */
  private owes(job: WatchedJob): boolean {
    try { return (this.deps.ledger?.()?.open() ?? []).some(row => row.kind === JOB_WAKE && row.data?.jobId === job.jobId && row.agentId === job.agentId); }
    catch { return false; }
  }

  /** Starts watching; a job already watched is left alone. `recovered` is a watch taken up again after a restart, from its ledger record. */
  watch(job: Omit<WatchedJob, "startedAt"> & { startedAt?: number }, recovered = false): void {
    if (this.stopped || this.open.has(job.jobId)) return;
    const watched: WatchedJob = { ...job, startedAt: job.startedAt ?? (this.deps.now ?? Date.now)(), ...(this.deps.generation !== undefined ? { generation: this.deps.generation(job.agentId) } : {}) };
    this.open.set(job.jobId, watched);
    if (!recovered) this.owe(watched);
    if (watched.work && watched.onEnd === "wake") this.deps.started?.(watched);
    void this.follow(watched).catch(async error => {
      if (this.stopped || this.settled.has(watched)) return;
      const detail = error instanceof Error ? error.message : String(error);
      if (!this.unreachableSince.has(watched) && !this.stopAsked.has(watched)) this.noteUnconfirmedStop(job.agentId, job.conversation, `job ${job.jobId} watch could not verify exit: ${detail}`);
      this.deps.log(`job watch ${job.jobId}: ${detail}`);
      // The box cannot say what became of the job: a wake that was promised is still owed, as the fact that nobody knows (INV-2851).
      // It used to be told only for a watch taken up after a restart; any other watch ended here in silence, its wake owed until the next start.
      if (job.work && this.deps.isCancelled?.(job.work.id)) { this.paid(watched, "gone"); return; }
      if (job.execution && job.onEnd === "record") { this.paid(watched, "gone"); return; }
      this.briefs.set(watched.jobId, error instanceof StopUnconfirmed ? "still running after it was told to stop" : "its end could not be read");
      if (recovered || this.owes(watched)) await this.hold(watched, error instanceof StopUnconfirmed ? stillRunningNote(watched) : lostJobNote(watched, detail, recovered));
    }).finally(() => { this.open.delete(job.jobId); this.reached(watched); this.release(watched); });
  }

  private release(job: WatchedJob): void {
    if (this.released.has(job)) return;
    this.released.add(job);
    this.deps.released?.(job);
  }

  /** A terminal Jobs wait delivered the result to this work. A box-wide listing is not a receipt. */
  async received(agentId: string, conversation: string, work: WorkStamp | undefined, jobId: string, end: Ended): Promise<void> {
    const candidate = this.open.get(jobId) ?? this.delivering.get(jobId);
    const job = candidate?.agentId === agentId && candidate.conversation === conversation && sameJobWork(candidate.work, work) ? candidate : undefined;
    if (job && !this.staleNow(job)) {
      this.read.add(job);
      await this.settle(job, end, false);
      this.controllers.get(job)?.abort();
      this.release(job);
    }
    this.deps.withdraw?.(agentId, conversation, jobId, work);
    const key = `${agentId}/${conversation}`;
    const recorded = this.recorded.get(key);
    if (recorded) this.recorded.set(key, recorded.filter(row =>
      row.jobId !== jobId || row.workId !== work?.id || row.workGeneration !== work?.generation || row.workEpoch !== work?.epoch));
    if (job && this.read.has(job)) this.paid(job, "told");
    // Its notice waits on the ledger with nobody delivering it: this result is the delivery.
    else if (!candidate) for (const row of this.deps.ledger?.()?.open() ?? []) {
      if (row.kind === JOB_WAKE && row.data?.jobId === jobId && typeof row.data.notice === "string" && row.agentId === agentId &&
        row.parent === conversation && sameJobWork(row.data.work as WorkStamp | undefined, work)) this.deps.ledger!()!.commit([{ id: row.id, how: "done" }]);
    }
  }

  /** Writes down the wake a job's end may owe, before the turn moves on. A routine also owes its child process time to finish before its resource scope closes. */
  private owe(job: WatchedJob): void {
    const ledger = this.deps.ledger?.();
    if (ledger === undefined || (job.onEnd === "record" && !job.execution)) return;
    const workId = job.execution?.root ?? job.work?.id;
    try {
      ledger.prepare({
        kind: JOB_WAKE, agentId: job.agentId, parent: job.conversation, child: `wake:${job.jobId}`, brief: job.command, ...(workId ? { workId } : {}),
        data: {
          ...(job.scope ? { scope: job.scope } : {}),
          ...(job.execution ? { execution: job.execution } : { owner: job.owner }), jobId: job.jobId, command: job.command.slice(0, 2_000), startedAt: job.startedAt, onEnd: job.onEnd ?? "wake_on_failure",
          ...(job.wakeWhen !== undefined ? { wakeWhen: job.wakeWhen } : {}), ...(job.capped === false ? { capped: false } : {}), ...(job.work ? { work: job.work } : {}),
        },
      });
    } catch (error) {
      this.deps.log(`job watch ${job.jobId}: the wake it owes could not be written down (${error instanceof Error ? error.message : String(error)}); a restart will forget it`);
    }
  }

  /** Writes down what the agent will be told, once the end is known: from here the box is not asked again, by this process or the next. */
  private known(job: WatchedJob, notice: string): void {
    try {
      const ledger = this.deps.ledger?.();
      for (const row of ledger?.open() ?? [])
        if (row.kind === JOB_WAKE && row.data?.jobId === job.jobId && row.agentId === job.agentId && row.data.notice === undefined) ledger!.noted(row.id, { notice });
    } catch (error) {
      this.deps.log(`job watch ${job.jobId}: its end could not be written down (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  /** The owed wake is settled: the agent was told, the end went on the record, or the job no longer has anyone to tell. */
  private paid(job: WatchedJob, how: "told" | "gone"): void {
    this.undelivered.delete(job.jobId);
    try {
      const ledger = this.deps.ledger?.();
      for (const row of ledger?.open() ?? []) {
        if (row.kind !== JOB_WAKE || row.data?.jobId !== job.jobId || row.agentId !== job.agentId) continue;
        if (how === "told") ledger!.commit([{ id: row.id, how: "done" }]);
        else ledger!.dropped(row.id, "cancelled");
      }
    } catch (error) {
      this.deps.log(`job watch ${job.jobId}: its owed wake could not be settled (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  /**
   * After a restart (INV-2652), and every minute: a job whose end-wake was written down and never settled is
   * watched again, from when it started, under the policy it was started with; one whose end is already known
   * only has its notice delivered (INV-3403). Returns how many. A job whose box is not connected stays written
   * down for the next start.
   */
  recover(): number {
    let count = 0;
    for (const row of this.deps.ledger?.()?.open() ?? []) {
      const data = row.data ?? {};
      if (row.kind !== JOB_WAKE || typeof data.jobId !== "string" || this.open.has(data.jobId) || this.delivering.has(data.jobId)) continue;
      if ((this.undelivered.get(data.jobId)?.after ?? 0) > this.now()) continue;
      if (inheritedRoutine(row)) {
        this.deps.ledger?.()?.dropped(row.id, "restart");
        continue;
      }
      if (!recordedParent(data.scope, row.agentId, row.parent) || row.child !== "wake:" + data.jobId) {
        this.deps.ledger?.()?.dropped(row.id, "unverified-owner");
        continue;
      }
      const onEnd: OnEnd | undefined = data.onEnd === "wake" || data.onEnd === "wake_on_failure" ? data.onEnd : undefined;
      const job = {
        ...(data.scope ? { scope: data.scope as WatchedJob["scope"] } : {}),
        agentId: row.agentId, conversation: row.parent, jobId: data.jobId, command: String(data.command ?? row.brief),
        startedAt: typeof data.startedAt === "number" ? data.startedAt : Date.parse(row.at),
        ...(onEnd !== undefined ? { onEnd } : {}), ...(typeof data.wakeWhen === "string" ? { wakeWhen: data.wakeWhen } : {}),
        ...(data.capped === false ? { capped: false } : {}), ...(data.work !== undefined ? { work: data.work as WorkStamp } : {}),
      };
      count += 1;
      if (typeof data.notice !== "string") this.watch(job, true);
      else if (job.work && this.deps.isCancelled?.(job.work.id)) this.paid(job, "gone");
      else void this.hold(job, data.notice);
    }
    return count;
  }

  /** How many of this agent's jobs are being watched, across its conversations (INV-1559 diagnostics). */
  snapshot(): WatchedJob[] { return [...this.open.values()].map(row => ({ ...row })); }

  countFor(agentId: string): number {
    return [...this.open.values()].filter(job => job.agentId === agentId).length;
  }

  /** The jobs still running that this agent let go of in this conversation. */
  openJobs(agentId: string, conversation: string): WatchedJob[] {
    return [...this.open.values()].filter(job => job.agentId === agentId && job.conversation === conversation && !this.read.has(job));
  }
  suppressConversationWakes(agentId: string, conversation: string): void {
    this.suppressedWakeConversations.add(`${agentId}\u0000${conversation}`);
  }
  noteUnconfirmedStop(agentId: string, conversation: string, detail: string): void {
    const key = `${agentId}\u0000${conversation}`;
    const details = this.unconfirmedStops.get(key) ?? [];
    details.push(detail);
    this.unconfirmedStops.set(key, details);
  }
  takeUnconfirmedStops(agentId: string, conversation: string): string[] {
    const key = `${agentId}\u0000${conversation}`;
    const details = this.unconfirmedStops.get(key) ?? [];
    this.unconfirmedStops.delete(key);
    return details;
  }
  /** Ends a job nobody waits on: a command a person stopped before it became one (INV-2421). On the box itself, as the cap's kill is: its work is already settled. */
  async kill(jobId: string, agentId?: string): Promise<void> { await this.deps.box(agentId ?? this.open.get(jobId)?.agentId)?.killJob(jobId); }
  // Use the same open records as settleWork. A wake can still be outstanding after process exit.
  routineJobs(root: string, agent: string, conversation: string): string[] {
    return (this.deps.ledger?.()?.open() ?? []).flatMap(row =>
      row.kind === JOB_WAKE && row.workId === root && row.agentId === agent && row.parent === conversation &&
      typeof row.data?.jobId === "string" ? [row.data.jobId] : []);
  }

  /** The jobs of a work that are running as far as anybody can tell: one whose box cannot be asked is not counted as running (INV-2851). */
  workJobs(workId: string): WatchedJob[] { return this.watchedJobs(workId).filter(job => !this.out.has(job)); }
  /** Every job of a work still watched, reachable or not: what a stop must stop. */
  watchedJobs(workId: string): WatchedJob[] { return [...this.open.values()].filter(job => job.work?.id === workId); }
  /** The jobs whose box cannot be asked about them now. */
  unreachableJobs(): WatchedJob[] { return [...this.open.values()].filter(job => this.out.has(job)); }
  async stopWorkJob(jobId: string, workId: string): Promise<StopResource> {
    const job = this.open.get(jobId), resource: StopResource = {kind:"job",id:jobId,state:"unconfirmed"};
    if (!job || job.work?.id !== workId) return {...resource, detail:"Job is no longer watched; its external state needs verification"};
    const box = this.deps.box(job.agentId); if (!box) return {...resource, detail:"Computer unavailable"};
    await box.killJob(jobId);
    const status = await box.waitForJob({job_id:jobId,timeout_ms:100});
    return {...resource,agentId:job.agentId,state:status.running ? "requested" : "confirmed", detail:status.running ? "Stop requested; process exit has not been observed" : "Process exit observed"};
  }

  /** The ends this conversation was not woken for, oldest first; taking them clears them. */
  takeRecorded(agentId: string, conversation: string, workId?: string): RecordedEnd[] {
    const key = `${agentId}/${conversation}`;
    const ends = this.recorded.get(key) ?? [];
    if (!workId) { this.recorded.delete(key); return ends.filter(end => !end.root); }
    this.recorded.set(key, ends.filter(end => end.workId !== workId));
    return ends.filter(end => end.workId === workId);
  }

  /** The box was reconnected since the watch began: the job's end belongs to an incarnation that is gone, and the agent is not woken for it. */
  private staleNow(job: WatchedJob): boolean {
    if (job.generation === undefined || this.deps.generation === undefined || this.deps.generation(job.agentId) === job.generation) return false;
    this.deps.log(`stale-generation: job watch ${job.jobId} began at box generation ${job.generation}, now ${this.deps.generation(job.agentId)}; the wake is dropped`);
    this.paid(job, "gone");
    return true;
  }

  /** The end is judged under the job's policy: a wake joins the held window, anything else goes on the record. */
  private async settle(job: WatchedJob, ended: Ended, killed: boolean): Promise<void> {
    if (this.stopped || this.settled.has(job)) return;
    const observation: JobEnd = {exit_code:ended.exit_code,interrupted:ended.interrupted,killed,tail:ended.tail};
    this.deps.observed?.(job,observation);
    this.settled.add(job);
    if (job.work && this.deps.isCancelled?.(job.work.id)) { this.paid(job, "gone"); return; }
    const policy = job.onEnd ?? "wake_on_failure";
    const end: JobEnd = { exit_code: ended.exit_code, interrupted: ended.interrupted, killed, tail: ended.tail };
    const how = killed ? "killed at the cap" : ended.interrupted === true ? "interrupted" : `exit ${ended.exit_code}`;
    try { this.deps.ended?.(job, end); } catch (error) { this.deps.log(`job watch ${job.jobId}: could not note the end (${error instanceof Error ? error.message : String(error)})`); }
    if (this.read.has(job)) return;
    if (!wakesFor(policy, job.wakeWhen, end) || this.suppressedWakeConversations.has(`${job.agentId}\u0000${job.conversation}`)) {
      const key = `${job.agentId}/${job.conversation}`;
      const list = this.recorded.get(key) ?? [];
      list.push({ ...(job.work ? {workId: job.work.id, workGeneration: job.work.generation, workEpoch: job.work.epoch} : {}),
        ...(job.execution ? { root: job.execution.root, workId: job.execution.root } : {}),
        jobId: job.jobId, command: job.command, exit_code: ended.exit_code, interrupted: ended.interrupted, killed, log_path: ended.log_path, at: (this.deps.now ?? Date.now)() });
      this.recorded.set(key, list.slice(-RECORD_CAP));
      this.deps.log(`job watch ${job.jobId}: ended (${how}); recorded for ${job.agentId}'s next turn (on_end ${policy})`);
      this.paid(job, "told");
      return;
    }
    this.deps.log(`job watch ${job.jobId}: ended (${how}); waking ${job.agentId}`);
    this.briefs.set(job.jobId, how);
    await this.hold(job, jobEndedNote(job, ended, killed));
  }

  /** The first wake in a window starts the timer; the rest join it; one message goes when it fires. */
  private hold(job: WatchedJob, note: string): Promise<void> {
    this.known(job, note);
    this.delivering.set(job.jobId, job);
    const key = `${job.agentId}/${job.conversation}/${job.execution?.root ?? ""}/${job.work?.id ?? ""}/${job.work?.generation ?? 0}/${job.work?.epoch ?? 0}/${JSON.stringify(job.scope)}`;
    const window = this.deps.mergeMs ?? MERGE_WINDOW_MS;
    const already = this.held.get(key);
    if (already) {
      already.entries.push({ job, note });
      return already.done;
    }
    let resolve!: () => void;
    const done = new Promise<void>(finish => { resolve = finish; });
    const entries = [{ job, note }];
    const timer = setTimeout(() => {
      this.held.delete(key);
      for (const entry of entries) this.release(entry.job);
      void this.deliver(job, entries).finally(() => {
        for (const entry of entries) if (this.delivering.get(entry.job.jobId) === entry.job) this.delivering.delete(entry.job.jobId);
        resolve();
      });
    }, window);
    timer.unref?.();
    this.held.set(key, { entries, timer, resolve, done });
    return done;
  }

  /** One wake for a window's notices, if the agent's model can answer. A notice that did not get through stays owed; `recover` brings it back. */
  private async deliver(job: WatchedJob, entries: readonly { job: WatchedJob; note: string }[]): Promise<void> {
    const due = () => this.stopped ? [] : entries.filter(entry => !this.read.has(entry.job));
    if (!due().length) return;
    if (this.suppressedWakeConversations.has(`${job.agentId}\u0000${job.conversation}`)) {
      for (const entry of due()) this.paid(entry.job, "gone");
      return;
    }
    if (this.deps.ready !== undefined && !await this.deps.ready(job.agentId, job.scope).catch(() => true)) {
      for (const { job: { jobId } } of due()) {
        const waits = this.undelivered.get(jobId) ?? { failures: 0, after: 0 };
        if (!waits.said) this.deps.log(`job watch ${jobId}: ${job.agentId}'s model account is out of usage; the notice waits until it answers`);
        this.undelivered.set(jobId, { ...waits, said: true });
      }
      return;
    }
    const unread = due();
    if (!unread.length) return;
    const receipts = unread.map(entry => ({ jobId: entry.job.jobId, note: entry.note, ...(this.briefs.has(entry.job.jobId) ? { brief: this.briefs.get(entry.job.jobId)! } : {}) }));
    try {
      const how = await this.deps.wake(job.agentId, job.conversation, mergedEndsNote(receipts.map(r => r.note)), job.work, receipts, job.execution, job.scope);
      for (const entry of unread) this.paid(entry.job, how === "gone" ? "gone" : "told"); // told means a notice was kept, never that one was skipped (INV-3529)
    } catch (error) {
      this.deps.log(`job watch wake for ${job.agentId}: ${error}`);
      for (const { job: { jobId } } of unread) {
        const failures = (this.undelivered.get(jobId)?.failures ?? 0) + 1;
        this.undelivered.set(jobId, { failures, after: this.now() + Math.min(REDELIVER_MAX_MS, REDELIVER_MS * 2 ** (failures - 1)) });
      }
    }
  }

  private now(): number { return (this.deps.now ?? Date.now)(); }

  private readonly unreachableSince = new WeakMap<WatchedJob, number>();
  private readonly boxless = new WeakSet<WatchedJob>();
  private readonly out = new WeakSet<WatchedJob>();
  /** The box answers about the job again, or the watch is over: it is no longer out of reach. */
  private reached(job: WatchedJob): void {
    if (!this.out.delete(job)) return;
    try { this.deps.reach?.(job, true); } catch (error) { this.deps.log(`job watch ${job.jobId}: ${error instanceof Error ? error.message : String(error)}`); }
  }

  /** The box could not be asked about the job. True after a pause when it should be asked again; false once it has been out of reach too long. */
  private async unreachable(job: WatchedJob, detail: string, limit: number = this.deps.lostAfterMs ?? JOB_LOST_AFTER_MS): Promise<boolean> {
    const now = (this.deps.now ?? Date.now)(), since = this.unreachableSince.get(job) ?? now;
    if (!this.out.has(job)) { this.out.add(job); try { this.deps.reach?.(job, false); } catch (error) { this.deps.log(`job watch ${job.jobId}: ${error instanceof Error ? error.message : String(error)}`); } }
    // Said at the first failure, not when it is given up: whoever must not rely on this job's exit (a fork's cleanup) reads it now.
    if (!this.unreachableSince.has(job) && !this.boxless.has(job)) this.noteUnconfirmedStop(job.agentId, job.conversation, `job ${job.jobId} watch could not verify exit: ${detail}`);
    this.unreachableSince.set(job, since);
    if (now - since >= limit) return false;
    if (since === now) this.deps.log(`job watch ${job.jobId}: ${detail}; asking again`);
    await this.pause(this.deps.retryMs ?? RETRY_MS);
    return !this.stopped && !this.settled.has(job);
  }

  private async follow(job: WatchedJob): Promise<void> {
    const cap = this.deps.capMs ?? JOB_WATCH_CAP_MS;
    const now = this.deps.now ?? Date.now;
    for (;;) {
      if (this.stopped || this.settled.has(job)) return;
      // Its work was cancelled: the job is stopped and nobody is owed its end, so the wake written down for it is settled too.
      // Left open, every start watched the job again, sent another kill, and the work kept counting as waiting on it (INV-2851).
      if (job.work && this.deps.isCancelled?.(job.work.id)) { await this.stopWorkJob(job.jobId, job.work.id).catch(() => undefined); this.paid(job, "gone"); return; }
      const box = this.deps.box(job.agentId);
      if (box === undefined) {
        // No box now is a wait, not an end (INV-2851): a tunnel that dropped or a computer that is off comes back, and the job is
        // on the box's own list. The watch used to end here, and the wake it owed waited for the host's next start. A day
        // with no box is given up like a box that does not answer: the wake is told as the fact that nobody knows.
        if (!this.boxless.has(job)) {
          this.boxless.add(job);
          this.noteUnconfirmedStop(job.agentId, job.conversation, `job ${job.jobId} Box unavailable; exit unconfirmed`);
          this.deps.log(`job watch ${job.jobId}: no box; asked again when one is connected, and the agent can ask Jobs about it`);
        }
        if (await this.unreachable(job, "no box is connected", this.deps.boxlessAfterMs ?? JOB_BOXLESS_AFTER_MS)) continue;
        if (this.stopped || this.settled.has(job)) return;
        throw new Error("no box was connected for a day");
      }
      const left = job.capped === false ? Infinity : cap - (now() - job.startedAt);
      const controller = new AbortController();
      this.controllers.set(job, controller);
      let waited: Awaited<ReturnType<JobWatchBox["waitForJob"]>>;
      try {
        waited = await box.waitForJob({ job_id: job.jobId, timeout_ms: Math.max(1, Math.min(this.deps.pollMs ?? POLL_MS, left)) }, controller.signal);
      } catch (error) {
        // One wait that failed (a tunnel hiccup, the box daemon restarting) is asked again, not the end of the watch.
        if (this.stopped || this.settled.has(job)) return;
        if (await this.unreachable(job, error instanceof Error ? error.message : String(error))) continue;
        throw error;
      } finally {
        this.controllers.delete(job);
      }
      this.unreachableSince.delete(job);
      this.reached(job);
      if (this.stopped || this.settled.has(job)) return;
      if (waited.running) {
        // Asked first, stopped second (INV-3403): only a job the box says is still running is past its cap. One that ended
        // while the host was down, or while its notice waited, reports its own exit and is sent no kill.
        if (left > 0) continue;
        await box.killJob(job.jobId).catch(() => undefined);
        const ended = await box.waitForJob({ job_id: job.jobId, timeout_ms: 3_000 }).catch(() => undefined);
        if (this.stopped || this.settled.has(job)) return;
        if (ended === undefined || ended.running) {
          // Asked to stop is not stopped (INV-3403): nothing is settled on it. The box is asked again, and what it says next is reported.
          const since = this.stopAsked.get(job) ?? now();
          if (!this.stopAsked.has(job)) {
            this.stopAsked.set(job, since);
            this.noteUnconfirmedStop(job.agentId, job.conversation, `job ${job.jobId} was told to stop at its cap and has not been seen to end`);
            this.deps.log(`job watch ${job.jobId}: told to stop at the cap and not seen to end; asking again`);
          }
          if (now() - since >= (this.deps.lostAfterMs ?? JOB_LOST_AFTER_MS)) throw new StopUnconfirmed();
          await this.pause(this.deps.retryMs ?? RETRY_MS);
          continue;
        }
        // The box marks an exit its own stop caused as unknown; any other recorded exit, whatever the code, is the command's own.
        const itself = ended.exitUnknown !== true;
        this.deps.log(`job watch ${job.jobId}: ${itself ? "ended by itself" : "killed"} at the ${Math.round(cap / 60_000)}-minute cap`);
        if (this.staleNow(job)) return;
        if (ended.interrupted === true || ended.reason !== "exited") {
          this.noteUnconfirmedStop(job.agentId, job.conversation, `job ${job.jobId} stop at cap had no recorded exit`);
        }
        await this.settle(job, ended, !itself);
        return;
      }
      if (waited.interrupted === true || waited.reason !== "exited") {
        this.noteUnconfirmedStop(job.agentId, job.conversation, `job ${job.jobId} ended without a recorded exit`);
      }
      if (this.staleNow(job)) return;
      if (waited.reason === "exited" && waited.job_id === job.jobId) this.deps.exitReceipt?.(job, box, waited);
      // One that would not stop at once and has now: the end is the stop's, unless the box recorded the command's own.
      await this.settle(job, waited, this.stopAsked.has(job) && waited.exitUnknown === true);
      return;
    }
  }
}
