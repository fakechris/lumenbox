import type { AgentRegistry } from "../agents/registry.ts";
import { ownReader, childErrors } from "./self-runs.ts";
/**
 * A routine runs under its current owner, budget, scope and policy. Triggers
 * never imply human consent. One run holds the routine at a time.
 */
import { describeSchedule, nextFire, type Schedule } from "./schedule-time.ts";
import { RoutineOnce } from "./routine-once.ts";
import { envNumber } from "../config.ts";
import { waitForWebhookRun, webhookPrompt, webhookResult, type WebhookReply } from "./webhooks.ts";
import { RunLedger, type RoutinePlace } from "./routine-ledger.ts";
import { MISSING_CREDENTIALS } from "./credential-coverage.ts";
import { NOT_STARTED, RoutineHolds, previousPolicy, runsOf, tookNothing, type RoutineHold, type RoutineReason, type RoutineRun, type RunRecord } from "./routine-runs.ts";
import { upcomingFires } from "./schedule-time.ts";
import { backedOffUntil, laterOf } from "./routine-backoff.ts";
import { IDLE_OWNER, idleDays, idleReason, type IdledRoutine } from "./routine-idle.ts";
import { hostDown, missedWindows, type NamedStall, type RoutineStall, RoutineStalls, RUNNER_UNAVAILABLE, skippedNote, stallListed, tellNow } from "./routine-stall.ts";
import { listenerPrompt, routineOffered, routineToolScope, triggerPrompt } from "./routine-prompt.ts";
import { RoutineIncidents, webhookAlert } from "./routine-incidents.ts";
import { RoutineRouteBindings } from "./routine-route-bindings.ts";
import { finishedReview, prepareGuidance } from "./routine-learning.ts";
import { RoutineRevisions } from "./routine-revisions.ts";
import { reportedLine, routineConversation, runRecord } from "./routine-session.ts";
export { listenerPrompt, triggerPrompt } from "./routine-prompt.ts";
import { ranInMain } from "./routine-desktop.ts";
import { endWords, MISSED, type NamedEnd, RoutineEnds } from "./routine-end.ts";
import { RoutineChecks } from "./routine-check.ts";
import type { Hooked, Listening, RoutineEvent, Scheduled } from "./routine-kinds.ts";
import type { Urgency } from "./event-urgency.ts";
import { type MissedEvents, notRun, OBSERVING, type Refused, standsDown } from "./event-undelivered.ts";
import { listenerMatches, listenerReceipt } from "./routine-kinds.ts";
export { listenerMatches, type Hooked, type Listening, type RoutineMode, type Scheduled } from "./routine-kinds.ts";

import { RoutineOverlap, timerFacts } from "./routine-overlap.ts";
import { RoutinePushes, type ListenerMessage, type PendingPush } from "./routine-push.ts";
import { bindFacts } from "./routine-facts.ts";
import { RoutineResources } from "./routine-resources.ts";
import { preserveRoutineRun } from "./routine-retry-policy.ts";
import type { NamedFailure } from "./routine-retry.ts";
import type { RoutineLifecycleEvent, RoutineLifecycleListener } from "./routine-lifecycle.ts";
export { type NamedFailure, passingFailure, ROUTINE_RETRIES, routineRetryDelayMs } from "./routine-retry.ts";
export type { RoutineLifecycleEvent, RoutineLifecycleListener } from "./routine-lifecycle.ts";
import { join } from "node:path";
import { dutyAdmission, dutyAvailable, originalTrigger, type DutyResume } from "./routine-help.ts";
import { decideRunner, newRunner } from "./routine-runner.ts";
import { closesRetry, LiveRuns, type RunToken } from "./routine-runs-live.ts";
import { agentboxHome } from "../config.ts";
export { ONCE_GRACE_MS, describeSchedule, isDue, knownTimezone, nextFire, parseSchedule, wallClock, type Schedule } from "./schedule-time.ts";

/** The run ledger shares the transcripts' and usage log's lifetime, volume and backup. */
export function scheduleLogPath(): string {
  return process.env.AGENTBOX_SCHEDULE_LOG ?? join(agentboxHome(), "schedules.jsonl");
}

import type { SchedulerDeps, RunEnd } from "./schedule-deps.ts";
export type { SchedulerDeps } from "./schedule-deps.ts";

/** Ticks twice per minute so a busy event loop cannot silently lose a daily window. */
export class Scheduler {
  private timer: NodeJS.Timeout | undefined;
  /** Everything below is by routine key (routine-ledger.ts, INV-2756): two boxes' routines of one slug are two routines. */
  private readonly now: () => Date;
  private readonly log: (line: string) => void;
  readonly revisions: RoutineRevisions;
  readonly routes: RoutineRouteBindings;
  private readonly ledger: RunLedger;
  /** The ledger as read and written, newest last, so the run list needs no second read of the file (INV-1665). */
  private readonly records: RunRecord[] = [];
  private readonly reportRecords = new Map<string, RunRecord>();
  /** Routines the host stopped, and the failure streaks that stop them (INV-1665). */
  readonly holds = new RoutineHolds();
  /** Sole current-process owner of active runs, retries and accounted windows (routine-runs-live.ts). */
  private readonly live: LiveRuns = new LiveRuns({ holds: this.holds, now: () => this.now(), log: line => this.log(line), record: (key, event, extra) => this.record(key, event, extra),
    failed: failure => { this.failExplain?.(failure); this.onLifecycle?.({ kind: "failed", failure }); }, retry: (skill, n, of) => this.runNow(skill.slug, skill.boxId, n, of),
    noted: (skill, agent, outcome, ids, run, inspect) => this.deps.finished?.(skill, agent, outcome.result, outcome.reason, outcome.code, ids, run, inspect),
    continuous: agent => this.continuous(agent) });
  /** When each routine was last turned back on: a person doing that by hand is somebody around (INV-741). */
  private readonly resumedAt = new Map<string, Date>();
  /** Routine lifecycle notification hooks (legacy per-kind hooks + unified `onLifecycle`). */
  idleExplain: ((routines: readonly IdledRoutine[], days: number) => void) | undefined;
  stallExplain: ((stall: NamedStall) => void) | undefined;
  endExplain: ((ended: NamedEnd) => void) | undefined;
  failExplain: ((failure: NamedFailure) => void) | undefined;
  onLifecycle: RoutineLifecycleListener | undefined;
  /** The windows each routine has not run since it last started, folded from the ledger (routine-stall.ts, INV-2646). */
  readonly stalls = new RoutineStalls();
  /** Whether each one-time routine has had its run, folded from the ledger like the stalls (routine-once.ts, INV-2832). */
  private readonly oneTime = new RoutineOnce();
  /** Each routine's timed runs and whether its end was said, folded from the ledger like the stalls (routine-end.ts, INV-2654). */
  readonly ends = new RoutineEnds(this.oneTime);
  /** Each routine's own check — what it owes, its failures, whether it was tried — folded from the ledger like the stalls (routine-check.ts, INV-2653). */
  readonly checks = new RoutineChecks(() => ({ handled: (key, id) => this.incidents.done(key, id) || this.incidents.unresolved(key, [id]),
    run: this.deps.check, due: this.deps.due, runner: skill => this.runnerDecision(skill), pauseAfter: agent => this.holds.pauseAfterFor(this.continuous(agent)), log: this.log,
    key: skill => this.key(skill), record: (key, event, extra) => this.record(key, event, extra), skip: (skill, reason, agent) => this.skip(skill, reason, agent), hold: (skill, reason) => void this.hold(skill, reason) }));
  /** Where every routine event goes: the one intake (event-intake.ts, INV-2643). Set by whoever owns the doors, like `stallExplain`. */
  intake: ((event: RoutineEvent, work?: Promise<unknown>) => void) | undefined;
  /** Stops the run a routine has in flight, for an urgent event of that routine; it stays cut off until `until` settles. Set with `intake`. */
  makeWay: ((agent: string, slug: string, until: Promise<unknown>, key: string) => boolean | void) | undefined;
  /** What a routine's run is told of the urgent events it could not take, read as it is prepared (event-undelivered.ts, INV-2694). Set with `intake`. */
  missed: ((slug: string) => MissedEvents) | undefined;
  /** Routines whose stall was closed because they were switched off or removed, so that is noted once. */
  private readonly shelved = new Set<string>();

  constructor(
    private readonly deps: SchedulerDeps,
    private readonly tickMs = envNumber("AGENTBOX_SCHEDULER_TICK_MS", 30_000)
  ) {
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? (() => {});
    const path = deps.path === null ? undefined : (deps.path ?? scheduleLogPath());
    this.routes = new RoutineRouteBindings(path && path + ".routes");
    this.revisions = new RoutineRevisions(path && path + ".revisions");
    this.ledger = new RunLedger(path, () => deps.homeBox?.(), this.log);
    this.executions.own(path);
    this.loadHistory();
  }
  private loadHistory(): void {
    try {
      for (const record of this.ledger.read()) {
        this.remember(record);
        this.holds.replay(record);
        if (record.event === "resumed") this.resumedAt.set(record.slug, new Date(record.at));
      }
    } catch (error) {
      this.log(`could not read the run history: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    for (const slug of this.live.unfinished()) this.log(`${slug}: a previous run was interrupted by a restart; not resumed, not repeated`);
  }

  readonly incidents = new RoutineIncidents((origin, receipt) => {
    if (!this.record(origin.key, "receipt", { run: origin.run, agent: origin.agent, alertIds: origin.ids, receipt })) throw new Error("Receipt owner changed");
  });
  private readonly overlap = new RoutineOverlap();
  private remember(record: RunRecord): void {
    this.ledger.observe(record);
    this.overlap.note(record);
    this.pushes.note(record);
    if (record.event === "queued") return;
    if (record.event === "started" && record.listenerReceipt) this.heardIds.add(record.listenerReceipt);
    this.incidents.note(record);
    if (record.event === "execution") { this.live.note(record); return; }
    if (record.receipt?.kind === "notification" && record.receipt.status === "dismissed" && record.receipt.alertId)
      this.checks.dismiss(record.slug, record.receipt.alertId);
    if (record.event !== "receipt" && !(record.event === "skipped" && (record.pushId || record.alertIds?.length))) {
      this.live.note(record);
      // The line that closes a retry which never started is no run and no window: only the run list and the failure count read it.
      if (!closesRetry(record)) { this.stalls.note(record); this.ends.note(record); this.checks.note(record); this.oneTime.note(record); }
    }
    if (record.run && record.receipt?.action === "deliver_report") this.reportRecords.set(JSON.stringify([record.slug, record.agent, record.run]), record);
    if (record.run && record.event === "finished" && record.result && !closesRetry(record)) this.reportRecords.set("last:" + record.slug, record);
    this.records.push(record);
    if (this.records.length > 20_000) this.records.splice(0, this.records.length - 10_000);
  }
  isolationPending(key: string) { return this.live.isolationPending(key); }
  attestIsolation(key: string, run: string, by: string) { return this.live.attestIsolation(key, run, by); }
  get executions() { return this.live.executions; }
  private record(key: string, event: RunRecord["event"], extra: Omit<RunRecord, "slug" | "at" | "event"> = {}) {
    return this.live.persist(key, event, extra, fields =>
      this.remember(this.ledger.append(key, event, this.now().toISOString(), fields)));
  }
  keyOf(routine: { slug: string; boxId?: string | undefined }): string { return this.ledger.key(routine); }

  private key(routine: { slug: string; boxId?: string | undefined }): string { return this.ledger.keep(routine); }

  /** Observe records the trigger and advances the schedule without starting work (INV-1458). */
  private observe(skill: { slug: string; name: string; boxId?: string }, agent: string, would: string): void {
    this.record(this.key(skill), "observed", { agent, would });
    this.deps.observed?.(skill.slug, would);
    this.log(`${skill.name}: observed, not run — ${would}`);
  }

  /** The observe records of one routine, newest first, for the automations page. */
  observedOf(key: string, limit = 5): { at: string; would: string; agent?: string }[] {
    return this.records.filter(record => record.slug === key && record.event === "observed").slice(-limit).reverse()
      .map(record => ({ at: record.at, would: record.would ?? "", ...(record.agent !== undefined ? { agent: record.agent } : {}) })); // the page names the agent (INV-2398)
  }

  turnReads(agent: string, boxId: string, registry: AgentRegistry, turns?: import("./own-evidence.ts").Turns) {
    return {
      routineRunOf: (c: string, id?: string) => this.liveRunIn(c, id),
      ownRuns: ownReader(this.ledger.evidence, agent, boxId, name => this.keyOf({ slug: name, boxId }), key => this.live.running(key),
        id => childErrors(registry.readContextTranscriptsByEpoch(agent, id)), () => this.ledger.availability, turns),
    };
  }
  reportHistory() { return [...this.reportRecords.values()]; }
  keysForConversation(id: string) { return new Set(this.records.filter(row => row.event === "started" && row.conversation === id).map(row => row.slug)); }
  inFlight(key: string) { return this.live.running(key); }
  runs(key: string, limit = 20): RoutineRun[] { return runsOf(this.records, key, { limit, running: this.live.running(key) }); }

  /** Include the original trigger references only for same-owner learning, not the public run list. */
  reviewRuns(key: string, limit = 100): RoutineRun[] {
    return runsOf(this.records, key, { limit, running: this.live.running(key), review: true });
  }

  /**
   * A window that came round and did not run, written down with why (INV-1665). The overlap rule
   * is one reason; a check before the run (INV-1666's credentials) is another through the same door.
   * `agent`: whose chat the reason is about, so the run list shows it only to whoever may read that agent.
   * `manual`: a run by hand was refused, which takes no window.
   */
  skip(skill: { slug: string; name: string; boxId?: string }, reason: RoutineReason, agent?: string, manual?: boolean, window: Pick<RunRecord, "deferredWindow"> = {}): void {
    this.log(`${skill.name}: skipped, ${reason.text}`);
    const { card, by, windows, since } = reason;
    this.record(this.key(skill), "skipped", { ...window, ...(agent !== undefined ? { agent } : {}), ...(manual === true ? { manual } : {}), code: reason.code, reason: reason.text,
      ...(by !== undefined ? { by } : {}), ...(windows !== undefined ? { windows, since } : {}),
      ...(card !== undefined ? { card: card.id, ...(card.title !== undefined ? { cardTitle: card.title } : {}) } : {}) });
  }

  /**
   * A due window that did not run (INV-2646): on the run list as itself, and the routine's stall — one entry on the
   * exception list however many windows — given its new count. A person is told at the first window of a cause, not
   * at each; nobody writing has its own message (routine-idle.ts). `over`: a run started and this is what it ended, or
   * the routine was switched off or removed, which leaves nothing due and so nothing for anybody to do.
   */
  private stalled(skill: { slug: string; name: string; deliver?: string; escalate?: string; boxId?: string; urgency?: Urgency }, agent: string | undefined, over?: "started" | "off" | "missed", ended?: RoutineStall): void {
    const key = this.key(skill), stall = ended ?? this.stalls.of(key);
    if (stall === undefined || !stallListed(stall) || (over === "off" && this.shelved.has(key))) return;
    if (over === "off") this.shelved.add(key); else this.shelved.delete(key);
    const named: NamedStall = { ...stall, slug: skill.slug, ...(stall.agent === undefined && agent !== undefined ? { agent } : {}), name: skill.name, ...(this.holds.holdOf(key) !== undefined ? { held: true } : {}),
      ...(skill.deliver !== undefined ? { deliver: skill.deliver } : {}), ...(skill.escalate !== undefined ? { escalate: skill.escalate } : {}), ...(skill.boxId !== undefined ? { boxId: skill.boxId } : {}),
      ...(skill.urgency !== undefined ? { urgency: skill.urgency } : {}) };
    try {
      this.deps.stalled?.(named, ...(over !== undefined ? [over] : []));
      if (over === undefined && tellNow(stall)) { this.stallExplain?.(named); this.onLifecycle?.({ kind: "stalled", stall: named }); }
    } catch (error) { this.log(`${skill.name}: could not note its skipped windows (${error instanceof Error ? error.message : String(error)})`); }
  }

  /** Windows that passed while the host was not running: one line with how many, so a stall's count is true. Nothing is replayed. */
  private catchUp(skill: Scheduled, alive: Date | undefined): void {
    if (this.deps.allowed?.(skill) === false || skill.paused === true || (skill.mode ?? "auto") !== "auto" || this.holds.holdOf(this.key(skill)) !== undefined || this.ended(skill) !== undefined) return;
    const gap = missedWindows(skill.schedule, this.stalls.lastWindow(this.key(skill)), alive, this.now(), skill.timezone);
    if (gap === undefined) return;
    this.skip(skill, hostDown(gap));
    this.stalled(skill, this.runnerDecision(skill).agent);
  }

  /**
   * Whether a routine is over (routine-end.ts, INV-2654). The first time the host sees it, the end goes on the run list,
   * its stall — nothing is due any more — is closed, and a person is told; after that it is only not run.
   */
  private over(skill: Scheduled): boolean {
    const ended = this.ends.settle({ ...skill, slug: this.key(skill) }, { now: this.now(), ...(this.deps.taskOver !== undefined ? { taskOver: this.deps.taskOver } : {}) });
    if (ended === undefined || !ended.first) return ended !== undefined;
    const { first: _first, ...end } = ended, agent = this.runnerDecision(skill).agent;
    const named: NamedEnd = { ...end, slug: skill.slug, name: skill.name, ...(agent !== undefined ? { agent } : {}), ...(skill.deliver !== undefined ? { deliver: skill.deliver } : {}), ...(skill.boxId !== undefined ? { boxId: skill.boxId } : {}) };
    this.stalled(skill, undefined, end.code === MISSED ? MISSED : "off");
    this.record(this.key(skill), "ended", { code: end.code, reason: end.reason, ...(agent !== undefined ? { agent } : {}) }); // whose it was when it ended, for that agent's own reading (INV-3471)
    this.log(endWords(named));
    try { this.deps.ended?.(named); this.endExplain?.(named); this.onLifecycle?.({ kind: "ended", ended: named }); } catch (error) {
      this.log(`${skill.name}: could not say it ended (${error instanceof Error ? error.message : String(error)})`);
    }
    return true;
  }

  /** The host saw this routine made where there was none: its count of runs starts here (routine-end.ts, INV-2689). */
  created(slug: string, boxId?: string): void {
    this.record(this.key({ slug, boxId }), "created");
  }

  /** Stops a routine until a person resumes it, with why; the attention list shows it. */
  hold(skill: { slug: string; name: string; boxId?: string }, reason: RoutineReason, by = "host"): RoutineHold {
    const hold = this.holds.hold(this.key(skill), reason, this.now().toISOString(), by);
    const agent = this.runnerDecision(skill).agent; // written now, with the hold: a later reader does not work it out from today's records (INV-3471)
    this.record(this.key(skill), "held", { by, code: reason.code, reason: reason.text, ...(agent !== undefined ? { agent } : {}) });
    this.log(`${skill.name}: paused by ${by} — ${reason.text}`);
    return hold;
  }

  /**
   * The check before a run: undefined to go ahead, else the reason it was skipped. A routine stopped
   * here is held as well — a missing credential stays missing until a person acts, and a skip every
   * window until then would be the same line on the run list forty times.
   */
  private async refusal(skill: { slug: string; name: string; boxId?: string }, agent: string, manual?: boolean, channel?: "webhook" | "listener"): Promise<Refused | undefined> {
    if (this.deps.precheck === undefined) return undefined;
    let reason: RoutineReason | undefined;
    try {
      reason = await this.deps.precheck(skill, agent);
    } catch (error) {
      // A check that cannot answer does not stop the run: it is advice about credentials, and the
      // run's own use of them is still gated where they are resolved.
      this.log(`${skill.name}: the check before the run failed (${error instanceof Error ? error.message : String(error)}); running anyway`);
      return undefined;
    }
    if (reason === undefined) return undefined;
    this.skip(skill, reason, undefined, manual);
    if (this.holds.holdOf(this.key(skill)) === undefined) {
      this.hold(skill, reason);
      if (reason.code === MISSING_CREDENTIALS) this.deps.requestHelp?.(this.key(skill), agent, "credential", undefined, channel ? { channel } : undefined);
    }
    return standsDown({}, this.holds.holdOf(this.key(skill))) ?? reason;
  }

  /** A person turned it back on, by its key (`keyOf`): the hold and the failure streak are cleared. Whether it was held. */
  resume(key: string, by: string): boolean {
    const was = this.holds.release(key);
    if (was) { this.resumedAt.set(key, this.now()); this.record(key, "resumed", { by }); }
    return was;
  }

  /**
   * Why a routine due now is not run for want of anybody around (INV-741), or undefined. Somebody is
   * around when a person wrote to its box, or turned this routine back on, within the limit.
   */
  /** A continuous agent's failing routine waits longer between scheduled windows (routine-backoff.ts, INV-3003); undefined when nothing holds it back. */
  private backedOff(skill: Scheduled, key: string): Date | undefined {
    return this.continuous(this.runnerDecision(skill).agent) ? backedOffUntil(skill.schedule, this.live.lastRun(key), this.holds.streakOf(key), skill.timezone) : undefined;
  }
  private continuous(agent: string | undefined): boolean { return this.deps.idle?.continuous?.(agent) === true; } // an organisation's agent (INV-3001, INV-3003)
  private nobodyAround(skill: Scheduled): RoutineReason | undefined {
    const idle = this.deps.idle;
    if (idle === undefined || skill.whenIdle === "run") return undefined;
    // An organisation's agents run continuously (INV-3001): nobody writing is their normal state, so only `when_idle: pause` holds them.
    if (skill.whenIdle !== "pause" && idle.continuous?.(this.runnerDecision(skill).agent) === true) return undefined;
    const wrote = idle.lastPersonAt(skill.boxId), resumed = this.resumedAt.get(this.key(skill));
    // No message on record is not idleness, whatever was turned on since: undefined stays undefined.
    const last = wrote !== undefined && resumed !== undefined && resumed > wrote ? resumed : wrote;
    return idleReason(last, this.now(), (idle.days ?? idleDays)());
  }

  /** The end a routine has reached, as it stands now; asking changes nothing. */
  private ended(skill: Scheduled) {
    return this.ends.standing({ ...skill, slug: this.key(skill) }, { now: this.now(), ...(this.deps.taskOver !== undefined ? { taskOver: this.deps.taskOver } : {}) });
  }

  /** K: how many failures in a row pause a routine. 0 turns automatic pausing off. */
  setPauseAfter(pauseAfter: number): void {
    if (!Number.isInteger(pauseAfter) || pauseAfter < 0 || pauseAfter > 100) throw new Error("pauseAfter must be a whole number from 0 to 100");
    this.holds.pauseAfter = pauseAfter; this.holds.pauseAfterChosen = true;
    this.record("*", "pause-after", { pauseAfter });
  }

  /** Every routine the host is holding, for the attention list. */
  held(): { slug: string; hold: RoutineHold }[] {
    return this.holds.all();
  }

  /**
   * Starts one run and writes down how it ended — the one path a timer, a message, a webhook and
   * "run now" share, so the record and the failure streak cannot differ by what started it. `run` is the
   * routine taken for this run (`LiveRuns.begin`), which the run gives back as it ends.
   */
  private async launch(
    skill: Scheduled | Hooked | Listening,
    agent: string,
    run: RunToken,
    prompt: string,
    start: (input: string) => Promise<void | RunEnd>,
    started: Pick<RunRecord, "deferredWindow" | "receivedAt" | "nextWindow" | "pushId" | "listenerReceipt" | "deliver" | "manual" | "retry" | "retryOf" | "check" | "checkSaid"> = {},
    response?: { duty: DutyResume; definition?: string }
  ): Promise<{ completion: Promise<Partial<RunEnd>>; declined?: string }> {
    // Await admission so callers can observe the run immediately, never the agent's work.
    const declined = () => {
      this.live.end(run);
      const reason = this.live.faultOf(run.key) ?? "Routine admission expired before launch.";
      return { declined: reason, completion: Promise.resolve({ result: "failed", code: "turn_not_started", reason } as Partial<RunEnd>) };
    };
    if ((started.pushId && this.stopped) || this.deps.allowed?.(skill) === false) return declined();
    const definition = this.deps.definition
      ? await this.deps.definition(agent, skill.slug, skill.process?.revision).catch(() => undefined) : undefined;
    if (run.state === "ended" || (started.pushId && (this.stopped || this.holds.holdOf(run.key))) || this.deps.allowed?.(skill) === false) return declined();
    if (response && (response.duty.valid?.() === false || (response.duty.origin?.runId && this.deps.definition &&
        (!definition || definition !== response.definition)))) return declined();
    const startedAt = this.now();
    const unavailable = skill.process && !definition && this.revisions.hasChanges(run.key, agent);
    if (unavailable) start = async () => ({ result: "failed", code: "definition_unavailable", reason: "Could not verify the approved routine definition." });
    let outcome: Partial<RunEnd> = {};
    const ended = this.stalls.of(run.key);
    const conversation = routineConversation(skill.slug);
    run.conversation = conversation;
    run.routineSlug = skill.slug;
    run.previousAuthority = previousPolicy(this.records, run.key, agent);
    run.hostOutbound = this.routes.required(run.key, skill.hostOutbound);
    if (this.routes.unavailable) start = async () => ({ result: "failed", code: "definition_unavailable", reason: "Cannot verify outbound permissions. Restore the host routine ledger." });
    run.toolScope = routineOffered(skill.allowedTools);
    const original = started.retryOf ? this.live.retryOrigin(run.key, started.retryOf) : undefined;
    const candidates = started.retryOf ? original?.ids ?? [] : this.checks.assigned(run.key, started);
    const assigned = run.alertIds ?? candidates.filter(id => !this.incidents.done(run.key, id) && !this.incidents.unresolved(run.key, [id]));
    const triggerLength = prompt.length - (run.historyLength ?? 0);
    prompt += this.incidents.bind(run, agent, assigned);
    if (this.deps.requestHelp) run.requestHelp = (kind, ids, asked) => this.deps.requestHelp!(run.key, agent, kind, ids ?? assigned, {
      runId: run.id, ...(skill.process ? { process: skill.process.name } : {}),
      ...(run.trigger === "event" ? { channel: "match" in skill ? "listener" : "webhook" } : {}),
    }, asked);
    const prepared = prepareGuidance(run, agent, prompt, triggerLength, definition, skill.process, this.revisions,
      !!this.deps.requestHelp || !!assigned.length || started.deliver === "main", () => this.reviewRuns(run.key, Infinity), this.records);
    prompt = prepared.prompt;
    if (!this.record(run.key, "started", { run: run.id, agent, conversation, ...(definition ? { definition } : {}), ...(run.toolScope ? { scope: run.toolScope } : {}), trigger: run.trigger, ...(run.source ? { source: run.source } : {}),
      runnerSelection: this.runnerDecision(skill).bound ? "explicit" : "default",
      ...(prepared.process ? { process: prepared.process } : {}),
      ...(assigned.length ? { alertIds: assigned } : {}), ...started, ...this.overlap.admission(started.deferredWindow) })) return declined();
    const boot = this.executions.boot;
    run.execution = { root: run.id, id: run.id, boot };
    run.resources = new RoutineResources(run, () => this.executions.decision(run.id) === "active" && this.deps.allowed?.(skill) !== false);
    run.readFacts = bindFacts(run, skill, agent, {
      executions: this.executions, incidents: this.incidents, pushes: this.pushes, overlap: this.overlap, deps: this.deps,
    });
    run.activity = activity => {
      if (!this.record(run.key, "execution", { run: run.id, boot, activity })) throw new Error("Routine execution is no longer active.");
    };
    this.stalled({ ...skill, ...started }, agent, "started", ended);
    let launch: Promise<void | RunEnd>;
    try { launch = start(prompt); } catch (error) { launch = Promise.reject(error); }
    return { completion: launch
      .then(result => {
        if (result) outcome = result;
        if (response && run.clarifying && run.admitted && result?.said) response.duty.accept(result.said);
      })
      .catch(error => {
        // Reported. A run that failed comes round again; only a passing cause is retried before that (below).
        const reason = error instanceof Error ? error.message : String(error);
        this.log(`${skill.name}: run failed — ${reason}`);
        outcome = { result: "failed", reason };
      })
      .finally(async () => {
        const tokens = this.executions.usage(run, outcome.tokens, () => this.deps.spentSinceAgent?.(startedAt.getTime(), agent), this.log);
        if (!await run.resources!.close()) {
          const reason = "Could not confirm process exit. Reconnect the sandbox and verify isolation before retrying.";
          this.live.fault(run.key, agent, reason);
          outcome = { result: "failed", code: "isolation_unconfirmed", reason, tokens };
          this.live.end(run);
          return;
        }
        if (response && !run.admitted) outcome = { result: "failed", code: NOT_STARTED, reason: outcome.reason ?? "The answer was not admitted." };
        if (run.clarifying && (outcome.result === "done" || outcome.result === "noop")) {
          outcome = { ...outcome, result: "blocked", code: "awaiting_clarification", reason: "Waiting for clarification." };
        }
        if (this.executions.open.get(run.key)?.pendingEffects?.length) {
          outcome = { ...outcome, result: "blocked", code: "delivery_unconfirmed", reason: "Verify each unresolved action in Automations." };
        } else if (this.incidents.unresolved(run.key, assigned) && outcome.code !== "help_risk") {
          try { run.requestHelp?.("risk", assigned); } catch (error) { this.log("Unable to record delivery help: " + String(error)); }
          outcome = { result: "blocked", code: "help_risk", reason: "Delivery needs a receipt check before retrying." };
        }
        if (run.state === "ended") return;
        // Which run cannot be replayed, and whether only its outside sender can repeat it (INV-2098).
        const inspect = preserveRoutineRun(run) && (run.trigger === "event" ? "event" as const : true);
        const retrying = inspect || tookNothing(outcome.code) ? undefined : this.live.retryOwed(run.key, outcome, started.retry);
        const ids = this.checks.covered(started, assigned, outcome.result, run.declared?.alertIds);
        if (!this.record(run.key, "finished", { boot,
          ...finishedReview(run, outcome.result),
          ...(run.authority ? { authority: run.authority.stamp } : {}),
          ...(assigned.length || ids.length ? { outcomeAlerts: ids } : {}),
          run: run.id, ...(retrying !== undefined ? { retrying } : {}),
          agent, ...(run.models?.length ? { models: run.models } : {}),
          ...(outcome.result !== undefined ? { result: outcome.result } : {}),
          ...(outcome.code !== undefined ? { code: outcome.code } : {}), ...(outcome.reason !== undefined ? { reason: outcome.reason.slice(0, 300) } : {}),
          ...(outcome.said !== undefined ? { said: outcome.said } : {}),
          ms: this.now().getTime() - startedAt.getTime(), ...(tokens !== undefined ? { tokens } : {}),
        })) {
          outcome = { result: "failed", code: "journal_unavailable", tokens, reason: this.live.faultOf(run.key) ?? "Lost execution ownership." };
          return;
        }
        if (!this.live.end(run, outcome)) return;
        if (retrying !== undefined) this.live.retryLater(skill, run.key);
        else this.live.finish(skill, run.key, agent, outcome, started.deliver, original, run.id, ids, inspect);
      })
      .then(() => { void this.drain(run.key); return outcome; }) };
  }

  /** One intake for every routine event (INV-2643). A host with none loses the record and nothing else. */
  private event(event: RoutineEvent, work?: Promise<unknown>): void {
    try { this.intake?.(event, work); } catch (error) { this.log(`${event.skill.name}: its event was not taken (${error instanceof Error ? error.message : String(error)})`); }
  }

  /** An event its routine cannot take: on the one record with why, and what its caller is told (event-undelivered.ts, INV-2694). */
  private undelivered(event: RoutineEvent, why: Refused) { this.event({ ...event, refused: why }); return notRun(event.skill.name, why); }
  /** What a run is told of the time before it: the urgent events it could not take, then its own run record (INV-2641). */
  private past(skill: { slug: string; boxId?: string }, run: RunToken, extra = ""): string {
    const history = this.live.told(run, this.missed?.(skill.slug)) + runRecord(this.runs(this.key(skill))) + extra;
    run.historyLength = history.length;
    return history;
  }

  /** What a scheduled run told a person is an event like any other: its own report carried it to its chat, when it has one. */
  private found(skill: Scheduled, agent: string, end: Partial<RunEnd>): void {
    if (end.found === undefined) return;
    this.event({ source: "routine", agent, skill, subject: end.found, ...(skill.deliver !== undefined ? { replyTo: skill.deliver, carried: true as const } : {}) });
  }

  /**
   * Whether a routine's run in flight made way for an urgent event of the same routine: it is stopped, and this waits
   * for it to be written down as over. Other pushes wait in the ledger.
   */
  private async yields(skill: { slug: string; boxId?: string; urgency?: Urgency }, agent: string): Promise<boolean> {
    if (skill.urgency !== "urgent" || this.makeWay === undefined) return false;
    let over = (): void => {};
    // Even a protected run may finish on its own during the bounded wait.
    this.makeWay(agent, skill.slug, new Promise<void>(resolve => { over = resolve; }), this.key(skill));
    for (let waited = 0; this.live.running(this.key(skill)) && waited < 10_000; waited += 20) await new Promise(resolve => setTimeout(resolve, 20));
    over();
    return !this.live.running(this.key(skill));
  }

  /** Rebuilt on restart only from a listener's own durable run admission. */
  private readonly heardIds = new Set<string>();
  private readonly pushes = new RoutinePushes(push => this.record(push.key, "queued", { push }));
  private stopped = false;
  private drain(key?: string) {
    return this.pushes.drain(async push => {
      if (this.stopped || this.live.running(push.key) || this.holds.holdOf(push.key)) return;
      const skill = await this.pushes.resolve(push, this.deps, s => this.keyOf(s), s => this.runnerDecision(s).agent,
        reason => { this.record(push.key, "skipped", { pushId: push.id, agent: push.agent, code: "subscription_changed", reason }); });
      if (!skill || this.stopped) return;
      if (push.kind === "listener" && "match" in skill) await this.listen(push.message, push, skill);
      if (push.kind === "webhook" && (!push.direct || this.deps.runAndSay))
        await this.webhook(this.ledger.place(push.key), push.body, push.from, push.direct ? { wait: 0 } : {}, push, skill);
    }, this.log, key);
  }
  heard(message: ListenerMessage) { return this.listen(message); }
  private async listen(message: ListenerMessage, push?: PendingPush, resolved?: Listening): Promise<string[]> {
    const receivedAt = push?.receivedAt ?? this.now().toISOString();
    if (this.deps.listeners === undefined) return [];
    let listening: readonly Listening[];
    try {
      listening = resolved ? [resolved] : await this.deps.listeners();
    } catch (error) {
      this.log(`could not read listeners: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
    const fired: string[] = [];
    for (const skill of listening) {
      if (this.deps.allowed?.(skill) === false) continue;
      if (skill.chat !== undefined && skill.chat !== message.chatKey && !message.chatKey.startsWith(`${skill.chat}/`)) continue;
      const receipt = listenerReceipt(this.key(skill), message.chatKey, message.messageId);
      if (receipt && (this.heardIds.has(receipt) || (!push && this.pushes.duplicate(this.key(skill), receipt)))) continue;
      if (!push && !listenerMatches(skill.match, message.text, () => this.log(skill.name + ": invalid or timed-out listener pattern"))) continue;
      const agent = this.runnerFor(skill);
      if (agent === undefined) continue;
      const key = this.key(skill);
      if (push && !this.pushes.eligible(push, key, agent, skill)) continue;
      const queue = () => {
        if (receipt && this.heardIds.has(receipt)) return;
        if (!push && !this.pushes.enqueue(skill, agent, key, { kind: "listener", receivedAt, message: { text: message.text, chatKey: message.chatKey,
          ...(message.messageId ? { messageId: message.messageId } : {}), ...(message.threadKey ? { threadKey: message.threadKey } : {}),
          ...(message.senderLabel ? { senderLabel: message.senderLabel } : {}) } }, receipt)) throw new Error("Listener queue unavailable");
      };
      const deliver = message.threadKey ?? message.chatKey, heard = { source: "listener" as const, agent, skill, subject: message.text, replyTo: deliver };
      const down = standsDown(skill, this.holds.holdOf(this.key(skill)));
      if (down !== undefined) { if (!push) this.undelivered(heard, down); continue; }
      if (skill.mode === "observe") { this.observe(skill, agent, `run as ${agent} for a message in ${deliver} matching ${skill.match}`); this.undelivered(heard, OBSERVING); fired.push(skill.slug); continue; }
      if ((!push && this.pushes.count(key)) || (this.live.running(key) && (push || !(await this.yields(skill, agent))))) { queue(); continue; }
      const refused = await this.refusal(skill, agent, false, "listener");
      if (refused !== undefined || this.deps.allowed?.(skill) === false) { if (!push && refused !== undefined) this.undelivered(heard, refused); continue; }
      if (!push && (this.live.running(key) || this.pushes.count(key))) { queue(); continue; }
      // Skipped like a due window, never a failure: a chat held by an earlier request must not pause the listener.
      const busy = this.deps.busy?.({ ...skill, deliver }, agent);
      if (busy !== undefined) { if (!push) { this.skip(skill, busy, agent); this.undelivered(heard, busy); } continue; }
      // Taken here, with nothing awaited before the start: a second message that passed the checks above meanwhile finds it taken.
      if (receipt && (this.heardIds.has(receipt) || (!push && this.pushes.duplicate(this.key(skill), receipt)))) continue;
      const run = this.live.begin(this.key(skill), "event");
      if (run === undefined) { queue(); continue; }
      const record = this.past(skill, run);
      const prompt = listenerPrompt(skill.name, skill.path, { text: message.text, sender: message.senderLabel ?? "someone", chatKey: deliver }, routineOffered(skill.allowedTools)) + record;
      const launch = await this.launch(skill, agent, run, prompt, input => this.deps.run(
        agent,
        input,
        deliver,
        // No slug, as before: a listener run is not reconciled against commitments.
        undefined,
        skill.allowedTools,
        undefined,
        // But its results are its own (INV-802): keyed by the listener, and by the room it answered
        // in, so a second listener saying the same words, or this one in another room, is not
        // silenced by a result that room never heard.
        skill.slug,
        undefined,
        skill.urgency,
        run
      ), { receivedAt, deliver, ...(push ? { pushId: push.id } : {}), ...(receipt ? { listenerReceipt: receipt } : {}) });
      if (!launch.declined) fired.push(skill.slug);
      this.event({ ...heard, runId: run.id }, launch.completion);
    }
    return fired;
  }

  /** Runs whatever is due. Exposed so a test drives it directly instead of waiting on a clock. */
  async tick(): Promise<void> {
    let scheduled: readonly Scheduled[];
    try {
      scheduled = await this.deps.due();
    } catch (error) {
      // A box that is restarting should not stop the scheduler; the next tick is thirty seconds away.
      this.log(`could not read schedules: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }

    const idled: IdledRoutine[] = [];
    // A retry that was waiting when the last process stopped (INV-2843): its run is closed as the failure it was.
    const routineOf = (key: string) => scheduled.find(skill => this.key(skill) === key) ?? (place => ({ ...place, name: place.slug }))(this.ledger.place(key));
    this.live.closeOrphans(routineOf);
    // And a run that had started and not ended (INV-2850): ended as cut by the restart, once, on the record and to a person.
    await this.live.closeCut(routineOf, this.deps.scopeBox);
    await this.drain();
    const overlapped = (skill: Scheduled): void => {
      const key = this.key(skill), agent = this.runnerDecision(skill).agent;
      const reason = { code: "overlap_in_flight", text: this.live.faultOf(key) ?? "the previous run has not finished" };
      this.skip(skill, reason, agent, false, this.overlap.defer(skill, key, this.now(), agent));
      this.stalled(skill, agent);
    };
    // The windows that passed while nothing was looking (INV-2846): the host was not running, or was asleep or stuck for more than two ticks.
    const gap = this.live.gap(this.now(), this.tickMs), alive = gap?.since ?? this.stalls.aliveAt;
    if (gap !== undefined) for (const skill of scheduled) this.catchUp(skill, alive);
    for (const skill of scheduled) {
      // Held because nobody was writing, and somebody is again: the host lifts its own hold. A person's pause is not this.
      const key = this.key(skill);
      if (this.holds.holdOf(key)?.code === IDLE_OWNER && this.nobodyAround(skill) === undefined) {
        this.resume(key, "host");
        this.log(`${skill.name}: resumed — a person is writing again`);
      }
      // Paused is not due. Not logged per tick: a routine somebody switched off would fill the
      // log with the fact every thirty seconds.
      if (skill.paused === true || skill.mode === "off") this.stalled(skill, undefined, "off");
      if (this.deps.allowed?.(skill) === false || skill.paused === true || skill.mode === "off" || this.holds.holdOf(key) !== undefined || this.over(skill)) continue;
      const due = this.oneTime.due(key, skill.schedule, this.now(), this.live.lastRun(key), skill.timezone);
      const owed = this.overlap.owed(skill, key, this.runnerDecision(skill).agent);
      if (!due && (!owed || !this.overlap.ready(owed) || this.live.running(key))) continue;
      if ((this.backedOff(skill, key)?.getTime() ?? 0) > this.now().getTime()) continue; // failing: its next window waits (INV-3003)

      if (this.live.running(key)) { if (due) overlapped(skill); continue; }

      const decision = this.runnerDecision(skill), agent = this.runnerFor(skill, decision);
      if (agent === undefined) {
        if (due) { this.skip(skill, { code: RUNNER_UNAVAILABLE, text: "no agent to run it: " + decision.reason }); this.stalled(skill, undefined); }
        continue;
      }
      if (skill.mode === "observe") { this.observe(skill, agent, `run as ${agent} (${describeSchedule(skill.schedule)})${skill.deliver !== undefined ? `, report to ${skill.deliver}` : ""}`); continue; }
      const away = this.nobodyAround(skill);
      if (away !== undefined) {
        // Not run, and held until somebody writes: said once to its chat, below, and never per window.
        this.skip(skill, away);
        this.hold(skill, away);
        this.stalled(skill, agent);
        if (skill.deliver !== undefined) idled.push({ agent, boxId: skill.boxId, slug: skill.slug, name: skill.name, deliver: skill.deliver });
        continue;
      }
      if (await this.refusal(skill, agent) !== undefined) { this.stalled(skill, agent); continue; }
      const busy = this.deps.busy?.(skill, agent);
      if (busy !== undefined) {
        if (!due) continue;
        // On the run list and not held: the next window runs once the chat is free.
        this.skip(skill, busy, agent);
        this.stalled(skill, agent);
        continue;
      }

      // The routine is taken before its check is waited for (INV-2844): a run by hand meanwhile is refused as already running.
      if (this.overlap.owed(skill, key, agent) !== owed) continue;
      const run = this.live.begin(key);
      if (run === undefined) { if (due) overlapped(skill); continue; }
      // Marked before starting, so a slow first tick cannot be overtaken by the next one; the line its check leads to is what stays.
      const observed = this.now();
      this.live.taking(key, observed);
      // Its own check first (INV-2653): nothing new is its own line on the run list and no turn; a check that fails runs the turn and says so.
      const check = await this.checks.before(skill, agent, this.stalls.of(key), () => this.overlap.quiet(key, owed)).catch((error: unknown) => { this.live.end(run); throw error; });
      if (check.stop !== undefined) { this.live.end(run); this.stalled(skill, agent, check.stop[0], check.stop[1]); continue; }
      this.log(`${skill.name}: firing (${describeSchedule(skill.schedule)})`);
      if (owed) run.coalesced = owed.count;
      const facts = timerFacts(skill, observed, owed, due);
      run.window = facts.window;
      const opening = this.opening(skill, agent, run, (check.note ?? this.checks.owed(key)) + facts.note);
      void (await this.launch(skill, agent, run, opening, input => this.deps.run(
        agent, input, skill.deliver, skill.slug, skill.allowedTools, skill.deliverWhen, undefined, undefined, skill.urgency, run
      ), { ...(skill.deliver !== undefined ? { deliver: skill.deliver } : {}), ...check.started, ...facts.started })).completion.then(end => this.found(skill, agent, end));
    }
    for (const key of this.stalls.slugs()) if (!scheduled.some(skill => this.key(skill) === key)) { const gone = this.ledger.place(key); this.stalled({ ...gone, name: gone.slug }, undefined, "off"); }
    if (idled.length > 0) {
      const days = (this.deps.idle?.days ?? idleDays)();
      try { this.idleExplain?.(idled, days); this.onLifecycle?.({ kind: "idle", routines: idled, days }); } catch (error) {
        this.log(`could not say why routines paused (${error instanceof Error ? error.message : String(error)})`);
      }
    }
  }

  /**
   * Every automation and where it stands — for the web page and the chat verb.
   *
   * Reads the same state the runner uses rather than a second copy: a status view that
   * can disagree with the thing it describes is worse than none, because it is believed.
   */
  async listening(): Promise<readonly Listening[]> { return this.deps.listeners ? this.deps.listeners() : []; }

  async status({ includeListeners = false } = {}): Promise<readonly import("./routine-status.ts").RoutineStatus[]> {
    const skills = await this.deps.due().catch(() => []), k = (skill: { slug: string; boxId?: string }) => this.key(skill);
    const last = (skill: Scheduled) => this.oneTime.last(k(skill), skill.schedule, this.live.lastRun(k(skill)));
    const scheduled = skills.map(skill => {
      const runnerId = this.runnerDecision(skill).agent;
      return {
        slug: skill.slug,
        name: skill.name,
        described: describeSchedule(skill.schedule),
        schedule: skill.schedule.source,
        agent: skill.runAs, runnerId,
        ...(this.routes.required(k(skill), skill.hostOutbound) ? { hostOutbound: true } : {}), ...(skill.process ? { process: skill.process } : {}), ...(this.revisions.unavailable || this.routes.unavailable ? { historyUnavailable: true as const } : {}),
        timezone: skill.timezone,
        deliver: skill.deliver,
        deliverWhen: skill.deliverWhen,
        authoredBy: skill.authoredBy,
        because: skill.because,
        lastRun: this.live.lastRun(k(skill))?.toISOString(),
        nextRun: skill.paused === true || this.holds.holdOf(k(skill)) !== undefined || this.ended(skill) !== undefined ? undefined : laterOf(nextFire(skill.schedule, this.now(), last(skill), skill.timezone), this.backedOff(skill, k(skill)))?.toISOString(),
        running: this.live.running(k(skill)),
        paused: skill.paused === true || this.holds.holdOf(k(skill)) !== undefined, ...(skill.paused === true ? { leftOff: true as const } : {}),
        upcoming: skill.paused === true || this.holds.holdOf(k(skill)) !== undefined || this.ended(skill) !== undefined ? [] : upcomingFires(skill.schedule, this.now(), last(skill), skill.timezone).map(at => at.toISOString()),
        kind: skill.schedule.at !== undefined ? ("once" as const) : ("schedule" as const),
        ...(skill.end !== undefined ? { end: skill.end, runsCounted: this.ends.runsOf(k(skill)) } : {}), ...(this.ended(skill) !== undefined ? { ended: this.ended(skill)! } : {}),
        boxId: skill.boxId, ...this.checks.status(skill), ...this.overlap.status(skill, k(skill), runnerId),
        mode: skill.mode ?? "auto", modeDefaulted: skill.mode === undefined, observed: this.observedOf(k(skill)), hold: this.holds.holdOf(k(skill)), failures: this.holds.streakOf(k(skill)),
      };
    });
    // Webhook routines belong in the same list: to a person, "what runs by itself" is one
    // question, and a routine that is missing from the automations page is a routine nobody
    // knows is armed.
    const hooked = this.deps.hooked === undefined ? [] : await this.deps.hooked().catch(() => []);
    const listeners = includeListeners ? await this.listening().catch(() => []) : [];
    const events: ({ skill: Hooked; kind: "webhook" } | { skill: Listening; kind: "message" })[] = [
      ...hooked.map(skill => ({ skill, kind: "webhook" as const })),
      ...listeners.map(skill => ({ skill, kind: "message" as const })),
    ];
    return [
      ...scheduled,
      ...events.map(event => {
        const { skill, kind } = event;
        const hook = event.kind === "webhook" ? event.skill : undefined;
        return {
          slug: skill.slug,
          name: skill.name,
          described: event.kind === "webhook" ? "when its webhook is called" : event.skill.match,
          schedule: kind, ...this.pushes.status(k(skill), this.now()),
          agent: skill.runAs, runnerId: this.runnerDecision(skill).agent,
          ...(this.routes.required(k(skill), skill.hostOutbound) ? { hostOutbound: true } : {}), ...(skill.process ? { process: skill.process } : {}), ...(this.revisions.unavailable || this.routes.unavailable ? { historyUnavailable: true as const } : {}),
          timezone: undefined,
          deliver: hook?.deliver,
          deliverWhen: hook?.deliverWhen,
          authoredBy: hook?.authoredBy,
          because: hook?.because,
          lastRun: this.live.lastRun(k(skill))?.toISOString(),
          nextRun: undefined,
          running: this.live.running(k(skill)),
          paused: skill.paused === true || this.holds.holdOf(k(skill)) !== undefined, ...(skill.paused === true ? { leftOff: true as const } : {}),
          upcoming: [],
          kind,
          boxId: skill.boxId,
          mode: skill.mode ?? "auto", modeDefaulted: skill.mode === undefined, observed: this.observedOf(k(skill)), hold: this.holds.holdOf(k(skill)), failures: this.holds.streakOf(k(skill)),
        };
      }),
    ];
  }

  runnerDecision(skill: { slug: string; runAs?: string; boxId?: string }, display: (id: string) => string = id => id): { agent?: string; reason?: string; bound?: true } { return decideRunner(this.deps, skill, display); }

  /** Who a routine being made in this sandbox would run as, when it asks for `runAs`: no record exists for it yet. */
  runnerForNew(boxId: string | undefined, runAs?: string, display: (id: string) => string = id => id): { agent?: string; reason?: string } { return newRunner(this.deps, runAs, boxId, display); }

  /** What a timed run, or one by hand, opens with: its trigger, the windows skipped since it last ran, its own run record (INV-2641), and last time's commitments. */
  private opening(skill: Scheduled, agent: string, run: RunToken, check = this.checks.owed(this.key(skill))): string {
    const prior = this.deps.priorCommitments?.(skill.slug);
    const trigger = triggerPrompt(skill.name, skill.path, describeSchedule(skill.schedule), skill.deliver, this.deps.workDirOf?.(agent), skill.deliverWhen, routineOffered(skill.allowedTools), run.trigger);
    const desktop = this.deps.lostDesktop?.(skill, agent, ranInMain(this.records, this.key(skill))) ?? "";
    return trigger + skippedNote(this.stalls.of(this.key(skill))) + check + desktop + this.past(skill, run, prior !== undefined ? `\n\n${prior}` : "");
  }

  private runnerFor(skill: { slug: string; name: string; runAs?: string; boxId?: string }, decision = this.runnerDecision(skill)): string | undefined {
    if (decision.reason) this.log(`${skill.name}: does not run — ${decision.reason}`);
    return decision.agent;
  }

  /** Webhooks share timer execution accounting. Queued direct replies keep their delivery contract (docs/44). */
  fireWebhook(place: RoutinePlace, body: string, from?: string, options: { wait?: true | number } = {}) { return this.webhook(place, body, from, options); }
  private async webhook({ slug, boxId }: RoutinePlace, body: string, from: string | undefined, options: { wait?: true | number }, push?: PendingPush, resolved?: Hooked): Promise<WebhookReply> {
    const receivedAt = push?.receivedAt ?? this.now().toISOString();
    const hooked = resolved ? [resolved] : (await this.deps.hooked?.().catch(() => []) ?? [])
      .filter(candidate => candidate.slug === slug && (boxId === undefined || this.keyOf(candidate) === this.keyOf({ slug, boxId })));
    if (hooked.length > 1) return { ok: false, reason: `More than one box has a webhook routine "${slug}"; its URL must name the box.` };
    const skill = hooked[0];
    if (skill === undefined) return { ok: false, reason: `No webhook routine "${slug}".` };
    if (this.deps.allowed?.(skill) === false) return { ok: false, reason: "This automation entry was disabled by the operator." };
    const agent = this.runnerFor(skill);
    if (agent === undefined) return { ok: false, reason: `No agent to run ${skill.name}.` };
    const called = { source: "webhook" as const, agent, skill, subject: body.trim() !== "" ? body : `called${from !== undefined ? ` by ${from}` : ""}`, ...(skill.deliver !== undefined ? { replyTo: skill.deliver } : {}) };
    const key = this.key(skill), down = standsDown(skill, this.holds.holdOf(key));
    if (push && (down || !this.pushes.eligible(push, key, agent, skill))) return { ok: false, reason: "Subscription unavailable" };
    if (down !== undefined) return this.undelivered(called, down);
    // An urgent call does not wait behind this routine's own run: that run makes way for it.
    await this.live.closeCut(() => skill, this.deps.scopeBox, key);
    const alertId = webhookAlert(body);
    const duplicate = (): WebhookReply | undefined => {
      const ignored = this.incidents.ignored(key, alertId, this.live.activeFor(key));
      if (!ignored) return;
      this.record(key, "skipped", { agent, ...ignored, ...(push && ignored.code === "alert-done" ? { pushId: push.id } : {}) });
      if (ignored.code === "alert-done") return { ok: true };
      if (ignored.code === "in-progress") return { ok: true, pending: true };
      return { ok: false, reason: "Previous delivery is unconfirmed. Verify the receipt before retrying." };
    };
    const skip = duplicate();
    if (skip) return skip;
    const queue = (): WebhookReply => {
      try {
        const direct = options.wait !== undefined && this.deps.runAndSay !== undefined;
        if (push || this.pushes.enqueue(skill, agent, key, { kind: "webhook", receivedAt, body, ...(from ? { from } : {}), ...(direct ? { direct: true } : {}) }, alertId)) return { ok: true, pending: true };
      } catch { /* failed to commit */ }
      return { ok: false, reason: "Event not accepted: queue unavailable." };
    };
    if (skill.mode === "observe") {
      this.observe(skill, agent, `run as ${agent} for a webhook call${from !== undefined ? ` from ${from}` : ""}`);
      this.undelivered(called, OBSERVING);
      return { ok: true, said: `${skill.name} is in observe mode: recorded what it would have done, nothing ran.` };
    }
    if ((!push && this.pushes.count(key)) || (this.live.running(key) && (push || !(await this.yields(skill, agent))))) return queue();
    const refused = await this.refusal(skill, agent, false, "webhook");
    if (this.deps.allowed?.(skill) === false) return { ok: false, reason: "This automation entry was disabled by the operator." };
    if (refused !== undefined) return push ? { ok: true, pending: true } : this.undelivered(called, refused);
    if (!push && (this.live.running(key) || this.pushes.count(key))) return duplicate() ?? queue();
    // Its caller holds the routine's secret, not the conversation: told only that it is busy (`notRun`).
    const busy = this.deps.busy?.(skill, agent);
    if (busy !== undefined) return push ? { ok: true, pending: true } : this.undelivered(called, busy);
    // Taken here, with nothing awaited before the start: a racing call queues if the slot was taken.
    const late = duplicate();
    if (late) return late;
    const taken = this.live.begin(key, "event");
    if (taken === undefined) return queue();
    if (alertId) taken.alertIds = [alertId];
    this.log(`${skill.name}: fired by webhook`);
    const prompt = webhookPrompt({
      skillName: skill.name,
      path: skill.path,
      body,
      ...(from !== undefined ? { from } : {}),
      ...(skill.deliver !== undefined ? { deliver: skill.deliver } : {}),
      ...(skill.allowedTools !== undefined ? { offered: routineToolScope(skill.allowedTools) } : {}),
    }) + this.past(skill, taken);
    const deliver = { receivedAt, ...(skill.deliver !== undefined ? { deliver: skill.deliver } : {}), ...(push ? { pushId: push.id } : {}) };

    if (options.wait !== undefined && this.deps.runAndSay !== undefined) {
      const runAndSay = this.deps.runAndSay;
      let said: string | undefined;
      const { completion: run, declined } = await this.launch(skill, agent, taken, prompt, async input => {
        const got = await runAndSay(agent, input, skill.allowedTools, skill.slug, taken);
        if (typeof got === "string") { said = got; return { result: "done" as const }; }
        if (!("said" in got)) return got;
        said = got.said;
        const { said: _said, ...ended } = got;
        const line = skill.process && reportedLine(said);
        return line ? { ...ended, said: line } : ended;
      }, deliver);
      if (declined) return { ok: false, reason: declined };
      this.event({ ...called, runId: taken.id }, run);
      const result = run.then(end => webhookResult(skill.name, end, said));
      return typeof options.wait === "number" ? waitForWebhookRun(result, options.wait) : result;
    }

    const { completion, declined } = await this.launch(skill, agent, taken, prompt, input => this.deps.run(
      agent, input, skill.deliver, skill.slug, skill.allowedTools, skill.deliverWhen, undefined, undefined, skill.urgency, taken
    ), deliver);
    if (declined) return { ok: false, reason: declined };
    this.event({ ...called, runId: taken.id }, completion);
    return { ok: true };
  }

  async resumeDuty(key: string, duty: DutyResume): Promise<{ ok: boolean; repaired?: true }> {
    const { origin, agent } = duty, denied = { ok: false };
    const channel = origin?.channel;
    const candidates: readonly (Scheduled | Hooked | Listening)[] = channel === "listener" ? await this.deps.listeners?.() ?? []
      : channel === "webhook" ? await this.deps.hooked?.() ?? [] : await this.deps.due();
    const matches = candidates.filter(s => this.keyOf(s) === key), skill = matches[0];
    if (!skill || matches.length !== 1 || this.runnerFor(skill) !== agent || skill.paused || this.deps.allowed?.(skill) === false ||
      ("schedule" in skill && this.ended(skill)) || !dutyAvailable(duty, agent, skill.mode, this.live.running(key), id => this.incidents.done(key, id))) return denied;
    const held = this.holds.holdOf(key);
    if (held && (held.code !== MISSING_CREDENTIALS || duty.action !== "resume" || !this.deps.precheck)) return denied;
    const sameRun = (r: RunRecord) => r.event === "started" && r.slug === key && r.run === origin?.runId && r.agent === agent;
    const original = origin?.runId ? this.records.findLast(sameRun) ?? this.ledger.read().findLast(sameRun) : undefined;
    if (original?.process && skill.process?.revision !== original.process.revision) return denied;
    const input = original?.source && original.conversation
      ? originalTrigger(this.deps.readInput?.(agent, original.conversation) ?? [], original.source) : undefined;
    const beforeStart = channel && !origin?.runId && duty.action === "resume";
    if (channel && !beforeStart && !input) return denied;
    const deliver = "match" in skill ? original?.deliver : skill.deliver;
    if (!beforeStart && "match" in skill && (!deliver || (skill.chat && deliver !== skill.chat && !deliver.startsWith(skill.chat + "/")))) return denied;
    // A failed connection check leaves the original hold and the answer version intact.
    if (await this.deps.precheck?.(skill, agent)) return denied;
    if (this.holds.holdOf(key) !== held || this.deps.allowed?.(skill) === false || this.live.running(key) ||
        this.deps.busy?.({ ...skill, ...(deliver ? { deliver } : {}) }, agent) ||
        (duty.alertId && (this.incidents.done(key, duty.alertId) || this.incidents.unresolved(key, [duty.alertId]))) ||
        duty.valid?.() === false || (beforeStart && !duty.accept())) return denied;
    if (held) this.resume(key, duty.by);
    // A refused intake never started. Re-enable the trigger without fabricating a message or webhook.
    if (beforeStart) return { ok: true, repaired: true };
    const run = this.live.begin(key, channel ? "event" : "manual");
    if (!run) return denied;
    run.alertIds = duty.alertId ? [duty.alertId] : [];
    if (origin?.runId) run.resumedFrom = origin.runId;
    run.clarifying = duty.action === "ask";
    const opening = "schedule" in skill ? this.opening(skill, agent, run, "") : input ?? "";
    const prompt = opening + "\n" + duty.instruction;
    run.historyLength = (run.historyLength ?? 0) + prompt.length - opening.length;
    const start = (text: string) => this.deps.run(agent, text, deliver, "match" in skill ? undefined : skill.slug,
      skill.allowedTools, "match" in skill ? undefined : skill.deliverWhen, "match" in skill ? skill.slug : undefined, undefined, skill.urgency, run);
    const admission = dutyAdmission(run, duty);
    const definition = original?.source?.definition ?? original?.process?.definition;
    void (await this.launch(skill, agent, run, prompt, start, { manual: true, ...(deliver ? { deliver } : {}) }, {
      duty: { ...duty, accept: admission.accept }, ...(definition ? { definition } : {}),
    })).completion.then(end => {
      admission.refused();
      if ("schedule" in skill && end.result) this.found(skill, agent, end);
    }, admission.refused);
    return { ok: await admission.admitted };
  }

  /** By hand, the routine a key names (`keyOf`): what the exception list's Retry holds (INV-2784). */
  runKey(key: string): ReturnType<Scheduler["runNow"]> { const { slug, boxId } = this.ledger.place(key); return this.runNow(slug, boxId ?? this.deps.homeBox?.()); }

  /** The page identifies the exact series of skipped windows it saw. A catch-up never resumes a paused schedule. */
  rerunMissed(slug: string, boxId: string | undefined, window: Pick<RoutineStall, "since" | "count">) {
    return this.runNow(slug, boxId, undefined, undefined, window);
  }

  /**
   * Fires one automation now, as if its window had come round.
   *
   * The same path as a timed fire — same prompt, same overlap rule, same record — so
   * "run it now" tests the thing that will run at 06:30 rather than something adjacent
   * to it. `lastRun` is deliberately *not* advanced: a manual run is a rehearsal, and
   * skipping tomorrow's real one because somebody tried it today would be a surprise.
   * By hand, or (`retry`) the host's automatic retry of a run that failed on a passing cause. `boxId` says which box's
   * routine of the slug (INV-2756); without it, the one of that slug, and two are refused rather than one of them guessed.
   */
  async runNow(slug: string, boxId?: string, retry?: number, retryOf?: string, window?: Pick<RoutineStall, "since" | "count">): Promise<{ ok: true } | { ok: false; reason: string }> {
    const skills = (await this.deps.due().catch(() => [])).filter(candidate => candidate.slug === slug && (boxId === undefined || this.keyOf(candidate) === this.keyOf({ slug, boxId })));
    if (skills.length > 1) return { ok: false, reason: `More than one box has a routine "${slug}"; say which box.` };
    const skill = skills[0], key = this.key({ slug, boxId: skill?.boxId });
    if (skill === undefined) return { ok: false, reason: `No scheduled skill "${slug}".` };
    if (this.deps.allowed?.(skill) === false) return { ok: false, reason: "This automation entry was disabled by the operator." };
    if (skill.mode === "observe") return { ok: false, reason: `${skill.name} is recording only. Select “Run normally again” in Automations before running it.` };
    if (skill.paused === true) return { ok: false, reason: `${skill.name} is paused. In Automations, select Turn on beside this routine, then select Run now again.` };
    const held = this.holds.holdOf(key);
    if (held !== undefined) return { ok: false, reason: `${skill.name} is paused (${held.reason}); resume it first.` };
    const going = { ok: false as const, reason: `${skill.name} is already running.` };
    if (this.live.running(key)) return { ...going, reason: this.live.faultOf(key) ?? going.reason };
    // An ended routine is closed to a run by hand too, and to a retry, but for the retry of the run that was its last by count: that is that run still.
    const ended = this.ended(skill);
    if (ended !== undefined && ended.code !== MISSED && (retry === undefined || ended.code !== "max_runs")) return { ok: false, reason: `${skill.name} has ended: ${ended.reason}. Change the end in its file to run it again.` };
    const agent = this.runnerFor(skill);
    if (agent === undefined) return { ok: false, reason: `No agent to run ${skill.name}.` };
    const refused = await this.refusal(skill, agent, retry === undefined);
    if (this.deps.allowed?.(skill) === false) return { ok: false, reason: "This automation entry was disabled by the operator." };
    if (refused !== undefined) return { ok: false, reason: `${skill.name} did not run and is paused: ${refused.text}` };
    const busy = this.deps.busy?.(skill, agent);
    if (busy !== undefined) return { ok: false, reason: `${skill.name} did not run: ${busy.text}` };
    // Taken here, with nothing awaited before the start: a window that was waiting for its check has it, or this run does.
    // A retry is its failed run's (INV-2850): one whose run another run has replaced while this waited starts nothing.
    if (retryOf !== undefined && !this.live.awaits(key, retryOf)) return { ok: false, reason: `${skill.name} has run again since; this retry is no longer its own.` };
    if (window !== undefined) {
      const stall = this.stalls.of(key);
      if (!stall || window.since !== stall.since || window.count !== stall.count || this.holds.holdOf(key) || skill.mode === "off") {
        return { ok: false, reason: "This missed window is no longer available. Check the schedule before running it." };
      }
    }
    if (this.incidents.waiting(key).length) return { ok: false, reason: "Verify the pending delivery before rerunning this routine." };
    const run = this.live.begin(key, retry === undefined ? "manual" : "retry");
    if (run === undefined) return going;
    this.log(`${skill.name}: firing now, ${retry !== undefined ? `retry ${retry}` : "by hand"}`);
    // By hand is still this routine running (INV-534): same slug, same opening with last
    // time's commitments, same reconcile afterwards. Without them "run it now" was a
    // different code path that skipped the very thing a person clicks it to test.
    const opening = this.opening(skill, agent, run);
    const start = (input: string) => this.deps.run(agent, input, skill.deliver, skill.slug, skill.allowedTools, skill.deliverWhen, undefined, undefined, skill.urgency, run);
    const { completion, declined } = await this.launch(skill, agent, run, opening, start, {
      ...(skill.deliver !== undefined ? { deliver: skill.deliver } : {}),
      ...(retry !== undefined ? { retry, ...(retryOf !== undefined ? { retryOf } : {}) } : { manual: true }),
    });
    void completion.then(end => this.found(skill, agent, end));
    if (declined) return { ok: false, reason: declined };
    return { ok: true };
  }

  /**
   * One run no skill file describes — a reminder a member set for itself (reminders.ts, INV-1878) —
   * through the same `run` as a routine's, so what it says takes the same resolve step and the same
   * chat door. It is not a routine: nothing here holds, retries or pauses it, the caller fires it once,
   * and `origin` marks its prompt as the host's, since the words are the member's own and not a person's.
   */
  async once(input: { agent: string; prompt: string; deliver: string; identity: string; origin: string }): Promise<void> {
    await this.deps.run(input.agent, input.prompt, input.deliver, undefined, undefined, undefined, input.identity, input.origin);
  }

  /** The live Run currently executing in `conversation`, if any (INV-2958). */
  liveRunIn(conversation: string, workId?: string): RunToken | undefined {
    return this.executions.current ? this.live.activeIn(conversation, workId) : undefined;
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.stopped = false;
    this.timer = setInterval(() => { void this.tick(); }, this.tickMs);
    this.timer.unref?.(); // Unref'd: a scheduler must not be the reason a process refuses to exit.
  }

  stop(): void { this.stopped = true; if (this.timer !== undefined) clearInterval(this.timer); this.timer = undefined; }
}
