import { notStarted, type GoalRefusal, type NotStarted } from "../agents/turn-outcome.ts";
import { automaticAnswer, continuationClaim, type ContinuationClaim, dispatchablePursuit, requestWait, sameContinuation } from "./request-settlement.ts";
import { progressScope } from "./task-progress.ts";
/**
 * The continuation loop of goal mode (docs/74 §3.3, §3.5–3.8, §7 R4–R6 and R10–R11; INV-770).
 *
 * A pursuit that is `active` is kept moving by the host: whenever its conversation goes quiet,
 * one continuation wake is started — never queued behind a person, never more than one at a
 * time — and the turn it opens runs under the pursuit's `workId`. Four stops bound it: three
 * continuations in a row that used only bookkeeping (anti-spin), plan + todos + workspace + tool receipts
 * unchanged across continuations (stalled), a count of continuations, and active time. At a
 * count or time limit the last turn is one round with no tools that reports where things
 * stand, and that report is the one continuation text the person is sent. A continuation
 * that fails is retried with backoff, then the goal pauses and says so. A continuation that
 * could not start — the conversation is held, the mandate lapsed, the wake gate refused — is
 * held, not dropped (INV-2659): the loop looks again by itself, and past a limit the person is
 * told what the goal is waiting on. An active goal always has a turn running or one arranged.
 *
 * What this file does not do: decide that a goal is finished. That is the gate (INV-771),
 * which the executor asks for through the Goal tool; the loop only keeps the work moving
 * until something else stops it.
 *
 * Shape: one class with injected deps, so the whole loop runs in a unit test with a fake bus
 * and a fake clock. The orchestrator owns the real one and feeds it three facts — a turn
 * finished, a task changed, a turn is starting — and one report per continuation turn.
 */
import { accountedGoalCost, ModelRetries } from "./model-retries.ts";
import { MAIN_CONVERSATION } from "../agents/registry.ts";
import type { AgentBus, InboundMessage } from "../agents/bus.ts";
import type { Admission as SendFromUserOptions } from "../agents/execution-ref.ts";
import type { Task, TaskStore } from "./tasks.ts";
import { continueAcrossBudget, runLimit, type BudgetSlice, type LongRequestLimits } from "./long-request.ts";
import { appendExperiment, continuationNotice, type Experiment, experimentPrompt, finishOnlyNotice, GOAL_BOOKKEEPING_TOOLS, parseExperiment, matchesVerification, type GoalMarker, type PausedReason, type Pursuit, stopNotice } from "./goal-mode.ts";
import { stateHashOf } from "./progress.ts";
import type { DurableState } from "./durable.ts";
import { createHash } from "node:crypto";
import type { AgentRegistry } from "../agents/registry.ts";
import type { PolicyGate } from "./policy.ts";
import type { HostSink } from "./turn-events.ts";
import { hostTokens } from "../config.ts";
import { outboundRedactor } from "./redact-outbound.ts";
import type { Vault } from "./vault.ts";

/** Continuations in a row that did no work before the goal pauses (Grok Bot: 3). */
export const ANTI_SPIN_LIMIT = 3;
/** Continuations in a row that changed nothing (plan, todos, workspace) before the goal pauses. */
export const STALL_LIMIT = 2;
/** Failed continuation turns in a row before the goal pauses. */
export const MAX_CONTINUATION_RETRIES = 2;
/** How long the conversation must stay quiet before a continuation starts. */
export const CONTINUATION_DELAY_MS = 1_500;
/** Backoff after a failed continuation turn: this × 2^(failures-1). */
export const RETRY_BACKOFF_MS = 30_000;
/** A continuation that could not start is looked at again after this long, doubling up to the cap (INV-2659). */
export const HELD_RECHECK_MS = 30_000;
export const HELD_RECHECK_MAX_MS = 5 * 60_000;
/** Held this long, the person is told what the goal is waiting on: once per wait. */
export const HELD_NOTICE_MS = 30 * 60_000;

/** What the person is told when an active goal has waited past the limit to take its next step. */
export function heldNotice(task: Pick<Task, "id">, reasons: readonly string[], waitedMs: number): string {
  return `目标 ${task.id} 的下一步已等待 ${Math.round(waitedMs / 60_000)} 分钟：${reasons.join("；")}。系统会自动复查，条件允许后才继续；/goal 查看，/goal pause 暂停。`;
}

export function goalWakeGate(policy: PolicyGate, agentId: string, name: string, paused: boolean): ReturnType<GoalLoopDeps["wakeGate"]> {
  const decision = policy.check({ kind: "wake", agentId, agentName: name, targetId: agentId, targetName: name, goal: true });
  if (!decision.allow) return { allowed: false, reason: decision.reason, stopped: policy.isStopped(agentId) };
  return paused ? { allowed: false, reason: "agent 已暂停，需要先恢复 agent" } : { allowed: true };
}

/** Why a paused goal is not picked up again when a person asks. */
export type ResumeProblem = "not-for-you" | "not-resumable" | "stopped" | "not-authorized" | "continuations" | "deadline" | "budget" | "other-work";

export async function notifyGoal(task: Task, text: string, registry: AgentRegistry, options: {
  vault?: Vault;
  onTurnEvent?: HostSink;
  chatKeyFor?: (conversation: string) => string | undefined;
  deliverToChat?: (chat: string, text: string, agentId: string, exempt: boolean) => Promise<unknown>;
}): Promise<void> {
  const { assigneeId, conversation } = task;
  const agent = assigneeId === undefined ? undefined : registry.tryGet(assigneeId);
  if (!agent || !conversation) return;
  text = outboundRedactor([...(options.vault?.heldValues() ?? []), ...hostTokens()])(text);
  const chatKey = task.pursuit?.chatKey ?? options.chatKeyFor?.(conversation);
  // Check cross-box delivery against the previous transcript, not the notice itself.
  const push = chatKey === undefined ? undefined : options.deliverToChat?.(chatKey, text, agent.id, true);
  const at = new Date().toISOString();
  registry.appendTranscript(agent.id, { role: "assistant", text, at, host: true }, conversation);
  options.onTurnEvent?.({ type: "told", agentId: agent.id, agentName: agent.profile.name, conversation, scope: "conversation", text, at });
  await push;
}

export interface GoalTurnReport {
  marker: GoalMarker;
  turnId?: string;
  conversation?: string;
  how: string;
  /** A bounded execution slice ending normally, distinct from an execution failure. */
  stopReason?: "turn_budget" | "goal_budget" | "rounds" | "spend_limit" | "person";
  yieldedToPerson?: true;
  /** Digest of unique operations and execution statuses, excluding rendered output. */
  activity?: string;
  /** Whether a tool outside host bookkeeping ran. Independent of the activity digest. */
  worked: boolean;
  /** The turn's final text, when it had one. Delivered only for a finish-only turn. */
  finalText?: string;
  /** What the turn cost, in input-token equivalents (INV-772), weighted by its provider. */
  cost?: number;
}

export interface GoalLoopDeps {
  tasks: TaskStore;
  /** Shared with runTurn; failed unreported requests retain their conservative cost on restart. */
  modelRecoveryRoot?: string;
  /** Which agent pursues a task: its assignee. Absent means the loop cannot wake anyone. */
  agentName: (agentId: string) => string | undefined;
  bus: Pick<AgentBus, "isActive" | "queuedCount" | "wake"> & Partial<Pick<AgentBus, "workAttention">> & {
    sendFromUser(agentId: string, text: string, options: SendFromUserOptions): number | undefined;
  };
  /**
   * Anything else that holds the conversation: an open turn in the ledger, a question, an approval a turn here is parked on.
   * Each is a phrase the person can read: a wait past `HELD_NOTICE_MS` is reported in these words.
   */
  busy: (agentId: string, conversation: string) => string[];
  /** The wake gate (policy): a stopped agent or one over its wake rate is refused. */
  wakeGate: (agentId: string) => { allowed: boolean; reason?: string; stopped?: boolean };
  isStopped?: (agentId: string) => boolean;
  /** Whether a Goal past this limit only alerts and goes on (INV-3001, INV-3002, continuous-work.ts). Absent: the limit stops it. */
  onlyAlerts?: (task: Task, limit: "continuations" | "deadline" | "budget", budget?: number) => boolean;
  /** Whether the task's mandate still holds (INV-1457); false leaves the continuation to a person. Absent means always. */
  revalidate?: (task: Task) => boolean;
  /** The roster person a task's requester names, or undefined when it is nobody on the roster; absent, the requester itself. Read by roster id, never as a sign-in (INV-3420). */
  person?: (requester: string) => string | undefined;
  /** Plan and todos as the prompt sees them, for the stall hash. */
  durableState: (agentId: string, conversation: string) => DurableState | undefined;
  /** The workspace as path→hash, when there is a box to ask. */
  manifest?: () => Promise<Map<string, string> | undefined>;
  /** What the host has on record about the task's objects, as lines for the continuation wake (INV-1823). */
  progress?: (task: Task) => string[];
  /** Tell the person, in their chat. */
  notify: (task: Task, text: string) => Promise<void>;
  /** A Goal paused for making no progress, as the host's `stuck` event: on the notification path like any stuck turn. */
  stuck?: (event: { agentId: string; conversation: string; turnId: string; reason: string }) => void;
  /** The cheap profile, for the one experiment question a continuation gets (INV-1475). Absent: no ledger, the hash stall stands. */
  judgeExperiment?: (prompt: string, agentId: string) => Promise<string | undefined>;
  log: (line: string) => void;
  now?: () => Date;
  /** Injectable for tests; defaults to the real timers. */
  schedule?: (fn: () => void, ms: number) => { cancel: () => void };
}

interface Key extends ContinuationClaim {
  agentId: string;
  conversation: string;
}

interface Pending {
  key: Key;
  seq: number;
  wait: () => Promise<void>;
  cancel: () => void;
}

export class GoalLoop {
  /** How many person-opened turns this conversation has seen; a wake scheduled before one is stale. */
  private readonly personSeq = new Map<string, number>();
  private readonly pending = new Map<string, Pending>();
  private readonly running = new Map<string, { seq: number; startedAt: number; agentId: string; conversation: string }>();
  /** Pursuits whose continuation could not start: what the person has waited since (unset while only the conversation's own turn is in the way), and the look that is arranged. */
  private readonly held = new Map<string, { since?: number; checks: number; told: boolean; announced?: string; cancel: () => void }>();
  private seq = 0;

  constructor(private readonly deps: GoalLoopDeps) {
    // A dependency drain can restore a plan without changing the card's board status.
    deps.tasks.onWorkChange(task => {
      if (task.workRoot?.state.wait === "plan" && automaticAnswer(task)) this.consider(task);
    });
  }

  private now(): number {
    return (this.deps.now?.() ?? new Date()).getTime();
  }

  private schedule(fn: () => void, ms: number): { cancel: () => void; ref?: () => void } {
    if (this.deps.schedule !== undefined) return this.deps.schedule(fn, ms);
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return { cancel: () => clearTimeout(timer), ref: () => timer.ref() };
  }

  private keyOf(task: Task): Key | undefined {
    if (!task.pursuit || task.assigneeId === undefined || task.conversation === undefined) return undefined;
    return { ...continuationClaim(task), agentId: task.assigneeId, conversation: task.conversation };
  }

  private convKey(agentId: string, conversation: string): string {
    return `${agentId}/${conversation}`;
  }

  /** Every pursuit that is running, keyed for the loop. */
  private activePursuits(): Task[] {
    return this.deps.tasks.list().filter(task => dispatchablePursuit(task) && this.keyOf(task) !== undefined);
  }

  // ── The three facts the orchestrator feeds ────────────────────────────────────────────

  /** A turn ended for this agent; whichever of its conversations has a running pursuit is reconsidered. */
  onTurnFinished(agentId: string): void {
    for (const task of this.activePursuits()) {
      if (task.assigneeId === agentId) this.consider(task);
    }
  }

  /** The board changed; a pursuit that just became active (created, resumed) is reconsidered. */
  onTaskChanged(task: Task): void {
    if (task.pursuit === undefined) return;
    if (task.pursuit.status === "active") this.consider(task);
    else { this.cancelPending(task.id); this.release(task.id); }
  }

  /**
   * A turn is starting. A person's message bumps the conversation's sequence, which makes any
   * continuation scheduled before it stale (review R6: a queued wake must not overtake a person).
   * Returns whether a goal-marked inbound should run at all.
   */
  turnStarting(agentId: string, conversation: string, inbound: readonly InboundMessage[]): boolean {
    return this.admits(agentId, conversation, inbound) === undefined;
  }

  /** The same, as the reason a goal-marked inbound is not run: undefined when the turn may start (INV-2850). */
  admits(agentId: string, conversation: string, inbound: readonly InboundMessage[]): GoalRefusal | undefined {
    const key = this.convKey(agentId, conversation);
    const person = inbound.some(message => message.fromId === "user" && message.synthetic !== true);
    if (person) {
      this.personSeq.set(key, (this.personSeq.get(key) ?? 0) + 1);
      // A wake still waiting for its delay is abandoned: the person's turn ends first, and
      // its ending reconsiders the goal.
      for (const task of this.activePursuits()) {
        if (task.assigneeId === agentId && task.conversation === conversation) this.cancelPending(task.id);
      }
    }
    const marker = inbound.find(message => message.goal !== undefined)?.goal;
    if (marker === undefined) return undefined;
    // A verification wake belongs to the gate (INV-771): it runs while the goal is verifying,
    // and the gate decides whether this attempt is still the one it wants.
    if (marker.verify !== undefined) {
      const task = this.deps.tasks.get(marker.taskId);
      const wanted = matchesVerification(task, marker, agentId, conversation);
      return wanted ? undefined : "goal-verification-stale";
    }
    const task = this.deps.tasks.get(marker.taskId);
    const stillActive = task?.pursuit !== undefined && dispatchablePursuit(task) && sameContinuation(task, marker) && task.assigneeId === agentId && task.conversation === conversation;
    const current = (this.personSeq.get(key) ?? 0) === marker.personSeq;
    const latest = this.pending.get(marker.taskId) === undefined && !this.running.has(marker.taskId);
    if (!stillActive || !current || !latest) {
      this.deps.log(`goal ${marker.taskId}: continuation ${marker.seq} not run (${!stillActive ? "goal no longer active" : !current ? "a person spoke first" : "superseded"})`);
      return "goal-continuation-stale";
    }
    if (this.deps.isStopped?.(agentId)) { this.pauseForStop(task); return "goal-stopped"; }
    this.running.set(marker.taskId, { seq: marker.seq, startedAt: this.now(), agentId, conversation });
    return undefined;
  }

  /** Rebuild Goal ownership from current authority, never from an old summary. */
  resumeGoal(turn: { agentId: string; conversation?: string; workId?: string; goal?: GoalMarker }): GoalMarker | false | undefined {
    if (turn.goal === undefined && turn.workId === undefined) return undefined;
    const task = turn.goal === undefined ? this.deps.tasks.list().find(t => t.pursuit !== undefined && t.pursuit.workId === turn.workId) : this.deps.tasks.get(turn.goal.taskId);
    if (task === undefined) return turn.goal === undefined ? undefined : false;
    const key = this.keyOf(task), pursuit = task.pursuit;
    if (key === undefined || !pursuit || !dispatchablePursuit(task) || pursuit.workId !== turn.workId || key.agentId !== turn.agentId || key.conversation !== (turn.conversation ?? MAIN_CONVERSATION)) return false;
    if (turn.goal ? !sameContinuation(task, turn.goal) : automaticAnswer(task)) return false;
    this.cancelPending(task.id);
    const reason = this.limitReached(task);
    return { ...continuationClaim(task), progressScope: progressScope(task), seq: ++this.seq, personSeq: this.personSeq.get(this.convKey(key.agentId, key.conversation)) ?? 0, ...(reason === undefined ? {} : { finishOnly: true, reason }) };
  }

  /** On startup: every active pursuit is looked at again (its counters live on the board). */
  rearm(): number {
    const tasks = this.activePursuits();
    for (const task of tasks) this.consider(task);
    return tasks.length;
  }

  /**
   * Why this person cannot pick this paused conversation work up again now; undefined when they can. Asking changes
   * nothing, so the page is told "this can be resumed" by the rule the press itself is held to (INV-2853). The one
   * thing left to the press is the mandate: looking at it again records what it found.
   */
  resumeProblem(id: string, requester: string): Exclude<ResumeProblem, "not-authorized"> | undefined {
    const task = this.deps.tasks.get(id), pursuit = task?.pursuit;
    if (task?.requester !== requester) return "not-for-you";
    const key = this.keyOf(task);
    if (!key || pursuit?.completion !== "answer") return "not-resumable";
    if (task.workRoot?.cancellation || task.mandate?.withdrawn || pursuit.pausedReason === "person" || this.deps.isStopped?.(key.agentId)) return "stopped";
    if (pursuit.status !== "paused" || pursuit.pausedReason === "needs_person") return "not-resumable";
    return this.limitReached(task) ?? (this.canResumeIn(key, pursuit) ? undefined : "other-work");
  }

  /** A person's request to resume paused conversation work, without starting a new work or clearing Stop. */
  resumeAnswerGoal(id: string, requester: string): ResumeProblem | undefined {
    // The mandate is looked at once everything that would refuse the press anyway has not, and before other work is: the order the refusals were always given in.
    const problem = this.resumeProblem(id, requester), task = this.deps.tasks.get(id);
    if (problem !== undefined && problem !== "other-work") return problem;
    if (task !== undefined && this.deps.revalidate?.(task) === false) return "not-authorized";
    if (problem !== undefined) return problem;
    const resumed = this.deps.tasks.setPursuit(id, p => ({ ...p, status: "active", pausedReason: undefined, spent: { ...p.spent, errorStreak: 0 } }), "resumed by the original requester", requester);
    if (!resumed) return "not-resumable";
    if (automaticAnswer(resumed.task)) {
      const state = resumed.task.workRoot.state;
      const attention = this.deps.bus.workAttention;
      let registered = false;
      try {
        if (!sameContinuation(resumed.task, continuationClaim(resumed.task)) || !attention?.resumePlan(state)) return "not-resumable";
        const current = this.deps.tasks.get(id);
        if (!current || !dispatchablePursuit(current)) return "not-resumable";
        registered = true;
        this.consider(current);
      } finally {
        if (!registered) this.deps.tasks.setPursuit(id, () => task!.pursuit!, "resume could not reclaim this request");
      }
    }
    return undefined;
  }

  // ── Scheduling ───────────────────────────────────────────────────────────────────────

  private cancelPending(taskId: string): void {
    const pending = this.pending.get(taskId);
    if (pending === undefined) return;
    pending.cancel();
    this.pending.delete(taskId);
  }

  private release(taskId: string): void {
    this.held.get(taskId)?.cancel();
    this.held.delete(taskId);
  }

  /**
   * The continuation cannot start now. It is held, not dropped (INV-2659): the loop looks again
   * after a delay that doubles up to a cap, whether or not anything else reconsiders the goal
   * first — an approval that expires, a wake window that rolls and a mandate a person restores
   * end no turn. `reasons` are what the person would have to know; none means only the
   * conversation's own turn or queue is in the way, which is not a wait worth reporting.
   */
  private hold(task: Task, reasons: readonly string[], announce?: string): void {
    const earlier = this.held.get(task.id);
    earlier?.cancel();
    const now = this.now();
    const since = reasons.length === 0 ? undefined : earlier?.since ?? now;
    const checks = (earlier?.checks ?? 0) + 1;
    const told = since !== undefined && earlier?.told === true;
    const delay = Math.min(HELD_RECHECK_MS * 2 ** (checks - 1), HELD_RECHECK_MAX_MS);
    const notice = announce !== undefined && announce !== earlier?.announced ? announce
      : !told && since !== undefined && now - since >= HELD_NOTICE_MS ? heldNotice(task, reasons, now - since) : undefined;
    if (notice !== undefined) {
      this.deps.log(`goal ${task.id}: held (${reasons.join("; ")}); telling the person`);
      void this.tell(task, notice);
    }
    const timer = this.schedule(() => {
      const current = this.deps.tasks.get(task.id);
      if (current === undefined) this.release(task.id);
      else this.consider(current);
    }, delay);
    const announced = since === undefined ? undefined : announce ?? earlier?.announced;
    this.held.set(task.id, { since, checks, told: told || notice !== undefined, announced, cancel: timer.cancel });
  }

  private canResumeIn(key: Key, pursuit: Pursuit): boolean {
    return this.deps.bus.workAttention?.canResumeIn(key.agentId, key.conversation, pursuit.workId, key.taskId) !== false;
  }

  /** What stands in the way of a continuation right now: undefined when nothing does, empty when only the conversation's own turn or queue. */
  private inTheWay(key: Key, pursuit: Pursuit): string[] | undefined {
    if (!this.canResumeIn(key, pursuit)) return ["当前会话有另一项未完成的任务 / another task in this conversation is unfinished"];
    if (this.deps.bus.isActive(key.agentId, key.conversation) || this.deps.bus.queuedCount(key.agentId, key.conversation) > 0) return [];
    const reasons = this.deps.busy(key.agentId, key.conversation);
    return reasons.length > 0 ? reasons : undefined;
  }

  /** Decide whether this pursuit should get a continuation now, and arm one if so. */
  consider(task: Task): void {
    const key = this.keyOf(task);
    const pursuit = task.pursuit;
    if (key === undefined || pursuit === undefined || !dispatchablePursuit(task)) { this.cancelPending(task.id); this.release(task.id); return; }
    const pending = this.pending.get(task.id);
    if (pending && !sameContinuation(task, pending.key)) this.cancelPending(task.id);
    if (this.pending.has(task.id) || this.running.has(task.id)) return;
    const blocked = this.inTheWay(key, pursuit);
    if (blocked !== undefined) { this.hold(task, blocked); return; }
    this.arm(key, CONTINUATION_DELAY_MS);
  }

  /** A scheduled continuation can outlive an idle bus. Do not wait for held work
   * (a person, a grant, or a busy conversation). Drain the bus again after the wake. */
  scheduledWake(): Promise<void> | undefined {
    return this.pending.values().next().value?.wait();
  }

  private arm(key: Key, delay: number): void {
    const seq = ++this.seq;
    const personSeq = this.personSeq.get(this.convKey(key.agentId, key.conversation)) ?? 0;
    let resolve!: () => void;
    const settled = new Promise<void>(done => { resolve = done; });
    const timer = this.schedule(() => {
      try { this.start(key, seq, personSeq); }
      finally { resolve(); }
    }, delay);
    this.pending.set(key.taskId, {
      key, seq,
      wait: () => { timer.ref?.(); return settled; },
      cancel: () => { timer.cancel(); resolve(); },
    });
  }

  registerContinuation(slice: BudgetSlice, limits: LongRequestLimits): boolean {
    return continueAcrossBudget(this.deps.tasks, slice, limits, this.deps.onlyAlerts);
  }

  private limitReached(task: Task): "continuations" | "deadline" | "budget" | undefined {
    const pursuit = task.pursuit!;
    const limit = runLimit(task, pursuit.limits, pursuit.spent, this.deps.onlyAlerts);
    if (limit) return limit;
    let held = 0, known = 0;
    if (pursuit.limits.budget !== undefined && this.deps.modelRecoveryRoot !== undefined) {
      try { const budget = new ModelRetries(this.deps.modelRecoveryRoot, pursuit.workId); held = budget.heldCost; known = budget.knownCost; }
      catch { this.deps.log("goal recovery allowance could not be reconciled; holding the budget closed"); if (!this.deps.onlyAlerts?.(task, "budget", pursuit.limits.budget)) return "budget"; }
    }
    if (pursuit.limits.budget !== undefined && Math.max(pursuit.spent.cost, known) + held >= pursuit.limits.budget && !this.deps.onlyAlerts?.(task, "budget", pursuit.limits.budget)) return "budget";
    return undefined;
  }

  /**
   * The arranged continuation's delay is over. It stays the arranged one until its wake is in the
   * queue (INV-2835): counting it on the board and admitting its wake are board changes like any
   * other, the board's listeners hear them before the wake is queued, and a `consider` that found
   * nothing arranged there would arm a second continuation whose presence refuses this one's turn.
   */
  private start(key: Key, seq: number, personSeq: number): void {
    if (this.pending.get(key.taskId)?.seq !== seq) return;
    const current = this.deps.tasks.get(key.taskId);
    if (current && !sameContinuation(current, key)) {
      this.cancelPending(key.taskId);
      this.consider(current);
      return;
    }
    let sent = false;
    try {
      sent = this.send(key, seq, personSeq);
    } finally {
      if (this.pending.get(key.taskId)?.seq === seq) this.pending.delete(key.taskId);
    }
    if (sent) void this.deps.bus.wake(key.agentId);
  }

  /** Decide at the moment of starting whether the continuation goes; count it and queue its wake if so. False when it is held or dropped. */
  private send(key: Key, seq: number, personSeq: number): boolean {
    const task = this.deps.tasks.get(key.taskId);
    const pursuit = task?.pursuit;
    if (task === undefined || pursuit === undefined || !dispatchablePursuit(task)) { this.release(key.taskId); return false; }
    // Re-checked at the moment of starting, not only when scheduled: a person may have spoken
    // during the delay (then the sequence moved and this wake is dropped at turnStarting; their
    // turn's end reconsiders the goal), or a turn may have begun.
    if ((this.personSeq.get(this.convKey(key.agentId, key.conversation)) ?? 0) !== personSeq) return false;
    const blocked = this.inTheWay(key, pursuit);
    if (blocked !== undefined) { this.hold(task, blocked); return false; }
    if (this.deps.revalidate?.(task) === false) {
      this.deps.log(`goal ${task.id}: continuation held, the mandate no longer holds; waiting for the person`);
      this.hold(task, ["授权已失效"], `目标 ${task.id} 正在等待授权，进度已保存。请有权限的人恢复原任务的授权；系统会自动复查，但在授权恢复前不会继续。`);
      return false;
    }
    const limit = this.limitReached(task); // recheck durable holds and a person's changed limits at the actual wake
    const gate = this.deps.wakeGate(key.agentId);
    if (!gate.allowed) {
      const reason = gate.reason ?? "下一轮暂时无法启动";
      if (gate.stopped) this.pauseForStop(task);
      else if (limit !== undefined) {
        this.deps.log(`goal ${task.id}: finish-only turn refused by the wake gate (${reason}); needs a person`);
        this.deps.tasks.setPursuit(task.id, p => ({ ...p, status: "paused", pausedReason: limit }), `finish-only turn refused by the wake gate: ${reason}`);
        void this.tell(task, stopNotice(task, limit, `收尾回合被唤醒限制拦下：${reason}`));
      }
      else {
        this.deps.log(`goal ${task.id}: continuation held by the wake gate (${reason}); will retry`);
        this.hold(task, [reason], `目标 ${task.id} 的下一轮还没开始：${reason}。进度已保存，系统会重试，不需要重新发任务。`);
      }
      return false;
    }
    const marker: GoalMarker = {
      taskId: key.taskId, workId: key.workId, ...(key.request ? { request: key.request } : {}), progressScope: progressScope(task),
      seq,
      personSeq,
      ...(limit !== undefined ? { finishOnly: true as const, reason: limit } : {}),
    };
    const nth = pursuit.spent.continuations + 1;
    const text = limit === undefined ? continuationNotice(task, nth, this.deps.progress?.(task) ?? []) : finishOnlyNotice(task, limit);
    try {
      const principalId = task.requester === "web" || task.requester === "host" ? undefined : task.requester;
      // The work goes on for the person its record names, by the roster id written on it; never for whoever holds a sign-in of that spelling today (INV-3420).
      const personId = principalId === undefined ? undefined : this.deps.person === undefined ? principalId : this.deps.person(principalId);
      this.deps.bus.sendFromUser(key.agentId, text, {
        execution: { kind: "derived", source: "goal", id: marker.workId }, conversation: key.conversation, synthetic: true, steerable: false,
        lane: "background", goal: marker, ...(principalId === undefined ? {} : { principalId, ...(personId === undefined ? {} : { personId }) }),
      }); // model-text: goal
    } catch (error) {
      this.deps.log(`goal ${task.id}: could not enqueue the next turn: ${error instanceof Error ? error.message : String(error)}`);
      this.hold(task, ["下一轮未能入队"], `目标 ${task.id} 的下一轮未能入队。进度已保存，系统会重试，不需要重新发任务。`);
      return false;
    }
    this.release(task.id);
    this.deps.tasks.setPursuit(task.id, current => ({ ...current, spent: { ...current.spent, continuations: nth } }), limit === undefined ? `continuation ${nth} started` : `finish-only turn started: ${limit}`);
    this.deps.log(`goal ${task.id}: ${limit === undefined ? `continuation ${nth}` : `finish-only turn (${limit})`} for ${this.deps.agentName(key.agentId) ?? key.agentId} (workId ${pursuit.workId})`);
    return true;
  }

  // ── The report ───────────────────────────────────────────────────────────────────────

  private pauseForStop(task: Task, elapsed = 0, cost = 0): void {
    this.deps.tasks.setPursuit(task.id, p => ({
      ...p, status: "paused", pausedReason: "person",
      spent: { ...p.spent, activeMs: p.spent.activeMs + elapsed, cost: Math.max(p.spent.cost, cost) },
    }), "paused: a person pressed Stop");
    void this.tell(task, stopNotice(task, "person"));
  }

  /** A continuation turn ended; account for it and decide what happens next. */
  async turnEnded(report: GoalTurnReport): Promise<void> {
    const { marker } = report;
    const run = this.running.get(marker.taskId);
    if (run !== undefined && run.seq !== marker.seq) return;
    this.running.delete(marker.taskId);
    const task = this.deps.tasks.get(marker.taskId);
    const pursuit = task?.pursuit;
    if (task === undefined || pursuit === undefined || pursuit.workId !== marker.workId) return;
    const elapsed = run === undefined ? 0 : Math.max(0, this.now() - run.startedAt);
    let budget: ModelRetries | undefined;
    try { if (this.deps.modelRecoveryRoot !== undefined) budget = new ModelRetries(this.deps.modelRecoveryRoot, pursuit.workId); }
    catch { this.deps.tasks.setPursuit(task.id, p => ({ ...p, status: "paused", pausedReason: "error" }), "Goal cost could not be reconciled"); await this.tell(task, "The Goal is paused because its recorded model cost could not be reconciled. Inspect the recovery ledger before resuming."); return; }
    const cost = accountedGoalCost(pursuit.spent.cost, report.cost ?? 0, budget);
    // Recheck after asynchronous judgement too. Only the original work can inherit the charge.
    const moved = (current: Task | undefined) => {
      if (current?.pursuit?.workId !== marker.workId) return true;
      if (current.pursuit.status === "active" && sameContinuation(current, marker) &&
          current.assigneeId === (run?.agentId ?? task.assigneeId) && current.conversation === (run?.conversation ?? task.conversation)) return false;
      this.deps.tasks.setPursuit(task.id, p => ({ ...p, spent: { ...p.spent, cost: Math.max(p.spent.cost, cost), activeMs: p.spent.activeMs + elapsed } }),
        current.pursuit.status === "complete" ? "request completed; recorded slice cost and time" : "slice no longer active; recorded cost and time");
      return true;
    };
    if (moved(task)) return;

    if (report.yieldedToPerson) {
      this.deps.tasks.setPursuit(task.id, current => ({
        ...current, spent: { ...current.spent, activeMs: current.spent.activeMs + elapsed, cost: Math.max(current.spent.cost, cost) },
      }), "continuation yielded to a person's Send now");
      return;
    }

    if (report.stopReason === "person") { this.pauseForStop(task, elapsed, cost); return; }

    if (marker.finishOnly === true || report.stopReason === "spend_limit") {
      const reason = marker.finishOnly ? marker.reason ?? "continuations" : "spend_limit";
      this.deps.tasks.setPursuit(task.id, current => ({ ...current, status: "paused", pausedReason: reason, spent: { ...current.spent, activeMs: current.spent.activeMs + elapsed, cost: Math.max(current.spent.cost, cost) } }), `paused: ${reason}`);
      this.deps.log(`goal ${task.id}: paused (${reason}) after ${pursuit.spent.continuations} continuations`);
      await this.tell(task, `${report.finalText?.trim() ? `${report.finalText.trim()}\n\n` : ""}${stopNotice(this.deps.tasks.get(task.id)!, reason)}`);
      return;
    }

    if (report.how === "waiting_confirmation" || report.stopReason === "goal_budget") {
      this.deps.tasks.setPursuit(task.id, current => ({
        ...current, spent: { ...current.spent, activeMs: current.spent.activeMs + elapsed, cost: Math.max(current.spent.cost, cost) },
      }), report.stopReason === "goal_budget" ? "goal budget reached; only the progress report remains" : "continuation waiting for confirmation");
      return;
    }

    const budgetSlice = report.how === "incomplete" && report.stopReason === "turn_budget";
    if (report.how !== "done" && report.how !== "silent" && !budgetSlice) {
      const failures = (pursuit.spent.errorStreak ?? 0) + 1;
      if (failures > MAX_CONTINUATION_RETRIES) {
        this.deps.tasks.setPursuit(task.id, current => ({ ...current, status: "paused", pausedReason: "error", spent: { ...current.spent, errorStreak: failures, activeMs: current.spent.activeMs + elapsed, cost: Math.max(current.spent.cost, cost) } }), `paused: ${failures} continuation turns failed in a row (last: ${report.how})`);
        this.deps.log(`goal ${task.id}: paused (error) after ${failures} failed continuations`);
        await this.tell(task, stopNotice(this.deps.tasks.get(task.id)!, "error", `最近一次：${report.how}`));
        return;
      }
      const delay = RETRY_BACKOFF_MS * 2 ** (failures - 1);
      this.deps.log(`goal ${task.id}: continuation ${report.how}; retrying in ${Math.round(delay / 1000)}s`);
      // Arm before writing the streak so the board change cannot schedule a second wake (INV-2835).
      this.arm(this.keyOf(task)!, delay);
      this.deps.tasks.setPursuit(task.id, current => ({ ...current, spent: { ...current.spent, errorStreak: failures, activeMs: current.spent.activeMs + elapsed, cost: Math.max(current.spent.cost, cost) } }), `continuation turn ${report.how}; retry ${failures} of ${MAX_CONTINUATION_RETRIES} after backoff`);
      if (failures === 1) await this.tell(task, `目标 ${task.id} 的续跑没能完成。进度已保存，系统会在约 ${delay / 1000} 秒后重试，不需要重新发任务。`);
      return;
    }

    // A request carried across turn budgets ends the way any request does: the agent answered (INV-1823).
    const nextSlice = requestWait(task) === "plan";
    if (automaticAnswer(task) && !nextSlice && !budgetSlice) {
      // The root transition owns completion. Account for a slice waiting on another event.
      this.deps.tasks.setPursuit(task.id, current => ({
        ...current, spent: { ...current.spent, errorStreak: 0, activeMs: current.spent.activeMs + elapsed, cost: Math.max(current.spent.cost, cost) },
      }), "slice ended awaiting the request's next event");
      return;
    }
    if (pursuit.completion === "answer" && !budgetSlice && !nextSlice) {
      this.deps.tasks.setPursuit(task.id, current => ({ ...current, status: "complete", spent: { ...current.spent, errorStreak: 0, idleStreak: 0, activeMs: current.spent.activeMs + elapsed, cost: Math.max(current.spent.cost, cost) } }), `answered after ${pursuit.spent.continuations} continuation(s)`);
      this.deps.log(`goal ${task.id}: the request was answered after ${pursuit.spent.continuations} continuation(s)`);
      // Its work is settled unless the turn left something open — a question, a plan, a peer's result. Which block a turn's end
      // keeps is turnFinished's rule, the same as a chat turn's (INV-2815).
      if (this.deps.tasks.get(task.id)?.workRoot?.state.status === "answered") this.deps.tasks.turnFinished(task.id);
      return;
    }

    const idleStreak = report.worked ? 0 : pursuit.spent.idleStreak + 1;
    const stateHash = await this.stateHash(task, report.activity);
    const stallStreak = stateHash !== undefined && stateHash === pursuit.spent.lastStateHash ? (pursuit.spent.stallStreak ?? 0) + 1 : 0;
    // Experiment labels explain observed work. They cannot veto or manufacture progress.
    const experiment = await this.judgeExperiment(task, pursuit, report);
    if (moved(this.deps.tasks.get(task.id))) return;
    const repeatStreak = experiment?.kind === "repeat" ? (pursuit.spent.repeatStreak ?? 0) + 1 : 0;
    const stop: PausedReason | undefined = idleStreak >= ANTI_SPIN_LIMIT ? "anti_spin" : stallStreak >= STALL_LIMIT ? "stalled" : undefined;
    this.deps.tasks.setPursuit(
      task.id,
      current => ({
        ...current,
        ...(stop !== undefined ? { status: "paused" as const, pausedReason: stop } : {}),
        ...(experiment !== undefined ? { experiments: appendExperiment(current.experiments ?? [], experiment) } : {}),
        spent: { ...current.spent, idleStreak, stallStreak, repeatStreak, errorStreak: 0, activeMs: current.spent.activeMs + elapsed, cost: Math.max(current.spent.cost, cost), ...(stateHash !== undefined ? { lastStateHash: stateHash } : {}) },
      }),
      stop !== undefined
        ? `paused: ${stop} after continuation ${pursuit.spent.continuations}`
        : `continuation ${pursuit.spent.continuations} ended (${report.worked ? "worked" : "no working tool call"}${stateHash !== undefined ? `, state ${stateHash.slice(0, 8)}` : ""}${experiment !== undefined ? `, experiment ${experiment.kind}` : ""})`
    );
    if (stop !== undefined) {
      this.deps.log(`goal ${task.id}: paused (${stop}) after ${pursuit.spent.continuations} continuations`);
      const said = stopNotice(this.deps.tasks.get(task.id)!, stop);
      // The same agent.stuck as a stuck turn (INV-3002), attributed to the turn that ended the Goal's progress.
      if (task.assigneeId !== undefined) this.deps.stuck?.({ agentId: task.assigneeId, conversation: report.conversation ?? task.conversation ?? "main", turnId: report.turnId ?? `goal:${task.id}`, reason: said });
      await this.tell(task, said);
      return;
    }
    // The next continuation is considered by the turn_finished fact that follows this report.
  }

  /** One cheap question about the round that ended; undefined when no judge is wired, the round said nothing, or the answer could not be read. */
  private async judgeExperiment(task: Task, pursuit: Pursuit, report: { finalText?: string }): Promise<Experiment | undefined> {
    const key = this.keyOf(task);
    if (this.deps.judgeExperiment === undefined || key === undefined || report.finalText === undefined || report.finalText.trim() === "") return undefined;
    const n = pursuit.spent.continuations;
    const at = (this.deps.now ?? (() => new Date()))().toISOString();
    try {
      return parseExperiment(await this.deps.judgeExperiment(experimentPrompt(pursuit.objective, pursuit.experiments ?? [], report.finalText, n), key.agentId), n, at);
    } catch (error) {
      this.deps.log(`goal ${task.id}: the experiment judge failed (${error instanceof Error ? error.message : String(error)}); the ledger gets no entry for continuation ${n}`);
      return undefined;
    }
  }

  /** Plan, todos, workspace and tool receipts. Missing state is never invented. */
  private async stateHash(task: Task, activity?: string): Promise<string | undefined> {
    const key = this.keyOf(task);
    if (key === undefined) return undefined;
    const durable = this.deps.durableState(key.agentId, key.conversation);
    const manifest = this.deps.manifest === undefined ? undefined : await this.deps.manifest();
    if (durable === undefined && manifest === undefined && activity === undefined) return undefined;
    const hash = createHash("sha256");
    hash.update(stateHashOf(durable ?? {}));
    if (activity !== undefined) hash.update("\nactivity=" + activity);
    if (manifest !== undefined) for (const [path, digest] of [...manifest.entries()].sort()) hash.update(`\n${path}\t${digest}`);
    return hash.digest("hex").slice(0, 16);
  }

  private async tell(task: Task, text: string): Promise<void> {
    try {
      await this.deps.notify(task, text);
    } catch (error) {
      this.deps.log(`goal ${task.id}: could not tell the person: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/**
 * Runs one turn the bus opened, as goal mode sees it. A continuation that a person's message
 * overtook, or whose goal stopped meanwhile, is not run (INV-770): the loop reconsiders when the
 * person's turn ends. One that is let in has its end reported exactly once (INV-2836). The turn
 * reports it itself when it got far enough to know how it ended, what it cost and what it said.
 * When it left before that — something threw while it was opening, or it returned early — the end
 * is reported from here as a failed continuation, under the loop's retry and pause rules, so the
 * loop never goes on counting a turn as running that no longer exists.
 */
export async function runGoalTurn<T>(
  loop: Pick<GoalLoop, "admits" | "turnEnded"> | undefined,
  gate: { verifierEnded(report: GoalTurnReport): Promise<void> } | undefined,
  agentId: string,
  conversation: string,
  inbound: readonly InboundMessage[],
  run: (onGoalTurn: (report: GoalTurnReport) => void) => Promise<T>,
): Promise<T | NotStarted> {
  // Refused before it started: said as a value, with the code, so the bus ends the turn as not started (INV-2850).
  const refusal = loop?.admits(agentId, conversation, inbound);
  if (refusal !== undefined) return notStarted(refusal, GOAL_REFUSED[refusal]);
  const marker = inbound.find(message => message.goal !== undefined)?.goal;
  let reported = false;
  const onGoalTurn = (report: GoalTurnReport): void => {
    if (reported) return;
    reported = true;
    if (report.marker.verify !== undefined) void gate?.verifierEnded(report);
    else void loop?.turnEnded(report);
  };
  try {
    return await run(onGoalTurn);
  } finally {
    // A verification turn's end is the gate's to judge; only a continuation is closed from here.
    if (marker !== undefined && marker.verify === undefined) onGoalTurn({ marker, conversation, how: "failed", worked: false });
  }
}

const GOAL_REFUSED: Record<GoalRefusal, string> = {
  "goal-continuation-stale": "the goal stopped, a person spoke first, or a newer continuation replaced this one",
  "goal-verification-stale": "the verification this was for is no longer the one awaited",
  "goal-stopped": "a person pressed Stop before the continuation began",
};

/** For the turn: whether a call is work as far as the loop is concerned. */
export function isWorkingTool(name: string): boolean {
  return !GOAL_BOOKKEEPING_TOOLS.has(name);
}
