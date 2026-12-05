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
 */

import { type JobEnd, type OnEnd, wakesFor } from "./job-end.ts";
import type { PendingWork } from "./pending-work.ts";

export const JOB_WATCH_CAP_MS = 30 * 60_000;
/** The ledger kind of a wake owed for a job's end (INV-2652). */
export const JOB_WAKE = "job-wake";
/** How long one wait on the box lasts before it is asked again. */
const POLL_MS = 60_000;
/** How long an end that wakes is held so others finishing close behind join the same turn. */
export const MERGE_WINDOW_MS = 20_000;
/** Recorded ends kept per conversation; older ones fall off, the log file still has them. */
const RECORD_CAP = 40;

export interface WatchedJob {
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
  waitForJob(request: { job_id: string; timeout_ms?: number }, signal?: AbortSignal): Promise<{ running: boolean; exit_code?: number; interrupted?: boolean; log_path: string; tail: string; reason: string }>;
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
  observed?: (job:WatchedJob,end:JobEnd) => void;
  isCancelled?: (workId: string) => boolean;
  started?: (job: WatchedJob) => void; released?: (job: WatchedJob) => void;
  /** The box the job runs on; undefined when none is connected, which ends the watch. */
  box: (agentId?: string) => JobWatchBox | undefined;
  /** Tells the agent, in its conversation, as a host message. */
  wake: (agentId: string, conversation: string, text: string, work?: WorkStamp) => Promise<void>;
  /** The current generation of the agent's box (INV-1476); absent means generations are not tracked. */
  generation?: (agentId: string) => number;
  log: (line: string) => void;
  /** Every end, woken for or not (INV-1741): the exception list counts a failed one and resolves on a success. */
  ended?: (job: WatchedJob, end: JobEnd) => void;
  /** Where an owed wake is written down (INV-2652); read at each use, because the ledger is opened after the watch is built. Absent: in memory only. */
  ledger?: () => Pick<PendingWork, "open" | "prepare" | "commit" | "dropped"> | undefined;
  now?: () => number;
  capMs?: number;
  pollMs?: number;
  mergeMs?: number;
}

/** An end the agent was not woken for, kept for its next turn. */
export interface RecordedEnd {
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
export function lostJobNote(job: WatchedJob, detail: string): string {
  return (
    `[A command you started earlier was being watched when the host restarted, and its end could not be read: ${job.jobId}]\n` +
    `Command: ${job.command.slice(0, 200)}\n` +
    `Why: ${detail.slice(0, 200)}\n\n` +
    `Whether it finished is not known. Check what it was meant to produce before relying on it; if the person is waiting on this, tell them where it stands.`
  );
}

/** Several ends that woke within one window, as one message. */
export function mergedEndsNote(notes: readonly string[]): string {
  if (notes.length === 1) return notes[0]!;
  return `[${notes.length} commands you started earlier ended within a few seconds of each other; all of them follow.]\n\n` + notes.join("\n\n---\n\n");
}

export class JobWatch {
  private readonly open = new Map<string, WatchedJob>();
  private readonly recorded = new Map<string, RecordedEnd[]>();
  private readonly unconfirmedStops = new Map<string, string[]>();
  private readonly suppressedWakeConversations = new Set<string>();
  private readonly held = new Map<string, { notes: string[]; jobs: WatchedJob[]; timer: ReturnType<typeof setTimeout>; resolve: () => void }>();
  private readonly controllers = new Set<AbortController>();
  private stopped = false;

  constructor(private readonly deps: JobWatchDeps) {}

  /** Stops all active watches, aborts in-flight waits, and cancels pending wake timers (INV-2722). */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    for (const entry of this.held.values()) { clearTimeout(entry.timer); entry.resolve(); }
    this.held.clear();
    this.open.clear();
  }

  /** Starts watching; a job already watched is left alone. `recovered` is a watch taken up again after a restart, from its ledger record. */
  watch(job: Omit<WatchedJob, "startedAt"> & { startedAt?: number }, recovered = false): void {
    if (this.stopped || this.open.has(job.jobId)) return;
    const watched: WatchedJob = { ...job, startedAt: job.startedAt ?? (this.deps.now ?? Date.now)(), ...(this.deps.generation !== undefined ? { generation: this.deps.generation(job.agentId) } : {}) };
    this.open.set(job.jobId, watched);
    if (!recovered) this.owe(watched);
    if (watched.work && watched.onEnd === "wake") this.deps.started?.(watched);
    void this.follow(watched).catch(async error => {
      if (this.stopped) return;
      const detail = error instanceof Error ? error.message : String(error);
      this.noteUnconfirmedStop(job.agentId, job.conversation, `job ${job.jobId} watch could not verify exit: ${detail}`);
      this.deps.log(`job watch ${job.jobId}: ${detail}`);
      // The box cannot say what became of a job the last process was watching: the wake is still owed, as the fact that nobody knows.
      if (recovered) await this.deps.wake(job.agentId, job.conversation, lostJobNote(watched, detail), job.work).then(() => this.paid(watched, "told"), () => undefined);
    }).finally(() => { this.open.delete(job.jobId); this.deps.released?.(watched); });
  }

  /** Writes down the wake a job's end may owe, before the turn moves on. A job whose end only goes on the record owes none. */
  private owe(job: WatchedJob): void {
    const ledger = this.deps.ledger?.();
    if (ledger === undefined || job.onEnd === "record") return;
    try {
      ledger.prepare({
        kind: JOB_WAKE, agentId: job.agentId, parent: job.conversation, child: `wake:${job.jobId}`, brief: job.command, ...(job.work ? { workId: job.work.id } : {}),
        data: {
          jobId: job.jobId, command: job.command.slice(0, 2_000), startedAt: job.startedAt, onEnd: job.onEnd ?? "wake_on_failure",
          ...(job.wakeWhen !== undefined ? { wakeWhen: job.wakeWhen } : {}), ...(job.capped === false ? { capped: false } : {}), ...(job.work ? { work: job.work } : {}),
        },
      });
    } catch (error) {
      this.deps.log(`job watch ${job.jobId}: the wake it owes could not be written down (${error instanceof Error ? error.message : String(error)}); a restart will forget it`);
    }
  }

  /** The owed wake is settled: the agent was told, the end went on the record, or the job no longer has anyone to tell. */
  private paid(job: WatchedJob, how: "told" | "gone"): void {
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
   * After a restart (INV-2652): every job whose end-wake was written down and never settled is watched
   * again, from when it started, under the policy it was started with. Returns how many. A job whose
   * box is not connected stays written down for the next start.
   */
  recover(): number {
    let count = 0;
    for (const row of this.deps.ledger?.()?.open() ?? []) {
      const data = row.data ?? {};
      if (row.kind !== JOB_WAKE || typeof data.jobId !== "string" || this.open.has(data.jobId)) continue;
      const onEnd = data.onEnd === "wake" || data.onEnd === "wake_on_failure" ? data.onEnd : undefined;
      this.watch({
        agentId: row.agentId, conversation: row.parent, jobId: data.jobId, command: String(data.command ?? row.brief),
        startedAt: typeof data.startedAt === "number" ? data.startedAt : Date.parse(row.at),
        ...(onEnd !== undefined ? { onEnd } : {}), ...(typeof data.wakeWhen === "string" ? { wakeWhen: data.wakeWhen } : {}),
        ...(data.capped === false ? { capped: false } : {}), ...(data.work !== undefined ? { work: data.work as WorkStamp } : {}),
      }, true);
      count += 1;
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
    return [...this.open.values()].filter(job => job.agentId === agentId && job.conversation === conversation);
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
  workJobs(workId: string): WatchedJob[] { return [...this.open.values()].filter(job => job.work?.id === workId); }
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
    if (!workId) { this.recorded.delete(key); return ends; }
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
    if (this.stopped) return;
    const observation: JobEnd = {exit_code:ended.exit_code,interrupted:ended.interrupted,killed,tail:ended.tail};
    this.deps.observed?.(job,observation);
    if (job.work && this.deps.isCancelled?.(job.work.id)) { this.paid(job, "gone"); return; }
    const policy = job.onEnd ?? "wake_on_failure";
    const end: JobEnd = { exit_code: ended.exit_code, interrupted: ended.interrupted, killed, tail: ended.tail };
    const how = killed ? "killed at the cap" : ended.interrupted === true ? "interrupted" : `exit ${ended.exit_code}`;
    try { this.deps.ended?.(job, end); } catch (error) { this.deps.log(`job watch ${job.jobId}: could not note the end (${error instanceof Error ? error.message : String(error)})`); }
    if (!wakesFor(policy, job.wakeWhen, end) || this.suppressedWakeConversations.has(`${job.agentId}\u0000${job.conversation}`)) {
      const key = `${job.agentId}/${job.conversation}`;
      const list = this.recorded.get(key) ?? [];
      list.push({ ...(job.work ? {workId: job.work.id} : {}), jobId: job.jobId, command: job.command, exit_code: ended.exit_code, interrupted: ended.interrupted, killed, log_path: ended.log_path, at: (this.deps.now ?? Date.now)() });
      this.recorded.set(key, list.slice(-RECORD_CAP));
      this.deps.log(`job watch ${job.jobId}: ended (${how}); recorded for ${job.agentId}'s next turn (on_end ${policy})`);
      this.paid(job, "told");
      return;
    }
    this.deps.log(`job watch ${job.jobId}: ended (${how}); waking ${job.agentId}`);
    await this.hold(job, jobEndedNote(job, ended, killed));
  }

  /** The first wake in a window starts the timer; the rest join it; one message goes when it fires. */
  private hold(job: WatchedJob, note: string): Promise<void> {
    const key = `${job.agentId}/${job.conversation}/${job.work?.id ?? ""}/${job.work?.generation ?? 0}`;
    const window = this.deps.mergeMs ?? MERGE_WINDOW_MS;
    const already = this.held.get(key);
    if (already !== undefined) { already.notes.push(note); already.jobs.push(job); return Promise.resolve(); }
    return new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        const batch = this.held.get(key);
        this.held.delete(key);
        if (this.stopped || batch === undefined) { resolve(); return; }
        for (const done of batch.jobs) this.deps.released?.(done);
        if (!this.suppressedWakeConversations.has(`${job.agentId}\u0000${job.conversation}`)) {
          // Settled only once the agent has the message: a wake that could not be sent is still owed after a restart.
          void this.deps.wake(job.agentId, job.conversation, mergedEndsNote(batch.notes), job.work)
            .then(() => { for (const done of batch.jobs) this.paid(done, "told"); })
            .catch(error => this.deps.log(`job watch wake for ${job.agentId}: ${error instanceof Error ? error.message : String(error)}`))
            .finally(resolve);
        } else { for (const done of batch.jobs) this.paid(done, "gone"); resolve(); }
      }, window);
      timer.unref?.();
      this.held.set(key, { notes: [note], jobs: [job], timer, resolve });
    });
  }

  private async follow(job: WatchedJob): Promise<void> {
    const cap = this.deps.capMs ?? JOB_WATCH_CAP_MS;
    const now = this.deps.now ?? Date.now;
    for (;;) {
      if (this.stopped) return;
      if (job.work && this.deps.isCancelled?.(job.work.id)) { await this.stopWorkJob(job.jobId, job.work.id); return; }
      const box = this.deps.box(job.agentId);
      if (box === undefined) {
        this.noteUnconfirmedStop(job.agentId, job.conversation, `job ${job.jobId} Box unavailable; exit unconfirmed`);
        this.deps.log(`job watch ${job.jobId}: no box; the agent can ask Jobs about it`);
        return;
      }
      const elapsed = now() - job.startedAt;
      if (job.capped !== false && elapsed >= cap) {
        await box.killJob(job.jobId).catch(() => undefined);
        const ended = await box.waitForJob({ job_id: job.jobId, timeout_ms: 3_000 }).catch(() => undefined);
        if (this.stopped) return;
        this.deps.log(`job watch ${job.jobId}: killed at the ${Math.round(cap / 60_000)}-minute cap`);
        if (this.staleNow(job)) return;
        if (ended === undefined || ended.interrupted === true || ended.reason !== "exited") {
          this.noteUnconfirmedStop(job.agentId, job.conversation, `job ${job.jobId} stop at cap had no recorded exit`);
        }
        await this.settle(job, ended ?? { log_path: "(unknown)", tail: "" }, true);
        return;
      }
      const controller = new AbortController();
      this.controllers.add(controller);
      let waited: Awaited<ReturnType<JobWatchBox["waitForJob"]>>;
      try {
        waited = await box.waitForJob({ job_id: job.jobId, timeout_ms: job.capped === false ? (this.deps.pollMs ?? POLL_MS) : Math.min(this.deps.pollMs ?? POLL_MS, cap - elapsed) }, controller.signal);
      } finally {
        this.controllers.delete(controller);
      }
      if (this.stopped) return;
      if (waited.running) continue;
      if (waited.interrupted === true || waited.reason !== "exited") {
        this.noteUnconfirmedStop(job.agentId, job.conversation, `job ${job.jobId} ended without a recorded exit`);
      }
      if (this.staleNow(job)) return;
      await this.settle(job, waited, false);
      return;
    }
  }
}
