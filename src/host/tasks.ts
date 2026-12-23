import { constraintFields } from "./request-controls.ts";
import { missingDelivery, type WorkBrief } from "./work-brief.ts";
import { TaskWorkRoots, type TaskWorkRoot } from "./work-root-store.ts";
/**
 * The task board: work as an object, not a message.
 *
 * A turn is fine for "do this now", useless for "who is doing what, what is blocked, what waits for review". A Task is
 * the smallest object that answers those: title, assignee, status with a history of who moved it, an optional reviewer
 * whose acceptance is "done". Runs are linked by the turn id on every change; the transcript is the evidence.
 *
 * Work roots are durable before admission; acceptance remains independently gated.
 *   1. **A named reviewer means the assignee cannot accept its own work.** Refusal leaves the task unchanged with a
 *      note saying so; a gate the worker can wave itself through is decoration.
 *   2. **Somebody the task is not about cannot end it.** Chat acceptance is keyed by conversation, so a colleague
 *      in a shared room could type 可以 and close work that was never theirs; their attempt is refused.
 *
 * Deliberately *not* enforced (docs/16): a task with no reviewer still closes when its turn finishes; every one-shot
 * chat request waiting for a person to say 可以 would answer "what needs somebody" wrong the other way.
 *
 * Storage is a jsonl of task snapshots, latest line per id wins (replay-and-compact like every durable log here);
 * history rides inside the task, bounded. Ids are small numbers ("t12") because people say them in chat; a counter
 * marker survives compaction so an id is never reused.
 */

import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentboxHome, envNumber } from "../config.ts";
import { deliveredFollowUp, type FollowUp, type HandBackResult, handBack as handBackFollowUp } from "./follow-up.ts";
import { conversationOfTask, type Pursuit, pursuitControlsCard, taskStatusFor } from "./goal-mode.ts";
import { AGING_ACTOR, GOAL_GATE_ACTOR, mayDeliverOn, type TaskChangeOrigin } from "./task-actors.ts";
import { settleDoneCard } from "./request-settlement.ts"; import { blockedFor, type TaskMeaning } from "./task-meaning.ts"; import { heldForReview, reviewOnDelivery } from "./review-settle.ts";
import { HISTORY_LIMIT, type Refusal, type TaskCleared, type TaskMove, type TaskUpdate, transition } from "./task-transition.ts";
import { appendLine, appendLineDurably, type LedgerKind } from "./jsonl.ts"; import { controlText } from "./control-store.ts"; import { withChange } from "./task-history.ts";
import { applyFlag, type FlagOutcome, type TaskFlag } from "./task-flag.ts"; import { applyDeliverable, type TaskDeliverable } from "./task-deliverables.ts"; import { applyReply } from "./task-reply.ts";
import { applyRevalidation, grantMandate, type Mandate, type MandateWorld, type RevalidationResult } from "./mandate.ts";
import { Receipts } from "./receipts.ts"; import { TaskListeners } from "./task-listeners.ts";
import { deliverTask, type DeliveryAction, type DeliveryOptions, type DeliveryRecord, type DeliveryResult } from "./task-delivery.ts";
import { clampDescription, dueOf, type TaskContract } from "./task-fields.ts";
import { refuseUnknownAgents, type TaskAgents } from "./task-agents.ts"; import { notReady, openBlockers, refuseBlockers } from "./task-deps.ts"; import { defaultLevel, type Level } from "./autonomy-level.ts"; import type { Discovery } from "./discovery.ts";

import { alignTaskProgress, type TaskProgressState, TaskProgressReceiver } from "./task-progress.ts";
import { checkpointTasks, retireClosed } from "./task-progress-storage.ts";
import { COMPACT_BYTES, expireTemporaryCards, temporaryFields } from "./task-temporary.ts";
import { ageingArchivable, ageingClockAt, GOAL_QUIET_FACTOR, idleAfterSnooze, TASK_IDLE_MS, TASK_NUDGE_GAP_MS, TASK_NUDGES_BEFORE_ARCHIVE } from "./task-ageing.ts";
export { CLOSE_PROPOSAL_MIN_AGE_MS, CLOSE_PROPOSAL_MS, type TaskUpdate } from "./task-transition.ts";
export { GOAL_QUIET_FACTOR, TASK_IDLE_MS, TASK_NUDGE_GAP_MS, TASK_NUDGES_BEFORE_ARCHIVE } from "./task-ageing.ts";
export { AGING_ACTOR, type TaskChangeOrigin } from "./task-actors.ts";
export { clampContract, clampDescription, DESCRIPTION_LIMIT, dueOf, type TaskContract } from "./task-fields.ts";

/** What each task is now, plus a grace period on closed ones so a person asking about something just finished still gets an answer. */
export const LEDGER_KIND: LedgerKind = "state";

export function tasksPath(): string {
  return process.env.AGENTBOX_TASKS_LOG ?? join(agentboxHome(), "tasks.jsonl");
}

export const TASK_STATUSES = ["open", "doing", "blocked", "review", "done", "dropped"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export function isTaskStatus(value: string): value is TaskStatus {
  return (TASK_STATUSES as readonly string[]).includes(value);
}

export function isLive(status: TaskStatus): boolean {
  return status !== "done" && status !== "dropped";
}

export interface TaskChange {
  delivery?: DeliveryRecord;
  /** Which line this is, among this task's (INV-2851): given by `withChange`; absent on lines written before it. */
  id?: string;
  at: string;
  /** Who moved it: an agent id, a principal id, or "web". */
  by: string;
  /** Semantic origin: person's own words, agent update, or system bookkeeping. */
  origin?: TaskChangeOrigin;
  status?: TaskStatus;
  /**
   * The answers a blocked task can be unblocked with, when the note is a question. A
   * chat renders them as buttons under the question; a pressed one speaks as a reply.
   * Kept on the change, not the task: the next move is a different question or none.
   */
  options?: string[];
  assigneeId?: string;
  note?: string;
  /** The turn (run) an agent made this change in, when it was an agent. */
  run?: string; reply?: true; // reply: the note is the agent's final reply to a side-door task (INV-1676), task-reply.ts
  closed?: "delivery" | "lapsed"; decide?: true; // INV-1904, review-settle.ts: ended without a person's word (never an acceptance); a check that could not settle it, so a person decides
  heard?: true; // the note is what the person typed in the conversation: the member has it (INV-2384)
  operator?: string; // the signed-in person who did this, when they acted as the operator's page ("web"): an Admin ending work nobody is responsible for (INV-3434)
  putOff?: true; // the person put the work off until later (snoozeUntil): a decision about when, never an answer (INV-2398)
  cleared?: TaskCleared; // what this move took off the task as its status moved: a lapsed close proposal, an ended card's waits (INV-2851)
  /**
   * The review gate redirected this move: the assignee tried to accept its own work.
   *
   * Recorded as a field rather than left to be recognised from the note's wording,
   * because a listener that string-matches a sentence breaks the day the sentence is
   * reworded — and this one is read by the pitfall writer, which must not fire on an
   * ordinary move to review. Additive and optional: records written before it read fine.
   */
  coerced?: true;
  /**
   * What the reviewer did this turn before accepting: one line per tool call. The record
   * of a verdict is the verdict and what it rested on; without this a "done" from a
   * reviewer is a name on the assignee's summary.
   */
  checked?: string[];
  /**
   * What the assignee points at when submitting for review: a URL, a path, a command's
   * output — each with a word on what it shows. Never a secret-bearing path. The reviewer
   * reads these before the summary.
   */
  evidence?: string[];
}

export interface Task extends TaskMeaning {
  delivery?: DeliveryRecord;
  progress?: TaskProgressState; workRoot?: TaskWorkRoot;
  id: string;
  title: string;
  description?: string;
  status: TaskStatus;
  /** Who asked for it. */
  requester: string;
  temporary?: true; createdBy?: string;
  /** The immutable admitted-message record containing the original request. */
  sourceMessageId?: string; origin?: import("./task-audience.ts").TaskOrigin;
  assigneeId?: string;
  /** Named, "done" means this identity accepted it — the assignee cannot self-accept. */
  reviewerId?: string;
  /** What finished looks like, in the requester's words: what comes out, the bounds, what must not be done, how
   * "done" is judged and how it was checked — what a reviewer needs and a title cannot carry. */
  contract?: TaskContract;
  /** Who may have this done, on what footing and under which rules (INV-1457); see mandate.ts. */
  mandate?: Mandate;
  followUp?: FollowUp; // The person's last thread message handed to this task's agent (INV-1462); see follow-up.ts.
  /**
   * Set while an agent's proposal waits for a person: the agent may describe work, a person
   * commits it before anyone starts. Cleared by `commit`. An agent cannot take or start a
   * proposed task, which is the whole point of the field.
   */
  proposedBy?: string;
  /** Constraints from the original instruction, independent of later edits to the description. */
  offline?: true; brief?: WorkBrief;
  comparisons?: import("./artifact-check.ts").ArtifactCheck[];
  /** How far the AI may take it on its own, 1–5, and who set it: "rule" or a person (INV-1650). */
  level?: Level; levelBy?: string; discovery?: Discovery; // discovery (INV-1652): what a sensing routine found — kind, source, evidence, and the fingerprint that stops a repeat
  conversation?: string;
  /** When it is due, as an ISO date or instant (INV-527). Absent means no date was given. */
  due?: string;
  /**
   * What this is waiting for, when it is not waiting for us (INV-532): a supplier, a
   * deploy window, a person on leave. Named, the task is still nudged about — somebody
   * should know it is still open — but it is never archived for not moving, because not
   * moving is what waiting looks like.
   */
  waitingOn?: string; blockedBy?: string[]; // blockedBy: the tasks this one waits on (INV-1740), task-deps.ts — ready when none of them is live
  /**
   * Set when this task is a goal the person stated (INV-757): the area it belongs to and what
   * they committed to. The board is the one home — `due` is the next follow-up, the aging sweep
   * is the follow-up machinery, and one open goal per area is what stops a second intake.
   */
  goal?: { area: string; commitment?: string };
  /** What the agent pursues until a gate it does not own says it is met (docs/74, INV-769); `status` follows it. Not `goal`, the person's own. */
  pursuit?: Pursuit;
  signOff?: true; flag?: TaskFlag; deliverables?: TaskDeliverable[]; // flag: a supervisor's raised attention (INV-1509), holds until the status moves, task-flag.ts; deliverables: the files marked as what it produced, snapshotted off the box (INV-1663), task-deliverables.ts; signOff: the person asked to look at the result before it counts as done (INV-1904, review-settle.ts)
  /** Leave it alone until this instant: the answer to a nudge that is "not now" (INV-532). */
  snoozeUntil?: string;
  /** How often the requester has been nudged about an overdue or idle task, and when last. */
  aging?: { nudges: number; lastNudgedAt: string; reason: "overdue" | "idle" };
  /**
   * An assignee's proposal to close (INV-529): the requester has until `decideBy` to
   * object; silence closes it, and the closing says whose proposal it was.
   */
  closeProposal?: { by: string; at: string; reason: string; decideBy: string; saw?: string };
  createdAt: string;
  updatedAt: string;
  history: TaskChange[];
  /** Recovery attempts are part of this task, never replacement tasks. */
  recoveries?: TaskRecovery[];
}

export interface TaskRecovery {
  operationId: string;
  attempt: number;
  epoch: number;
  at: string;
  status: "prepared" | "running" | "completed" | "failed";
}

/** What a nudge offers; the answers are ordinary board moves or a reply in the thread. */
export const NUDGE_OPTIONS = ["close", "downgrade", "continue"] as const;

export type AgingEvent =
  | { kind: "nudge"; task: Task; reason: "overdue" | "idle"; nudge: number; text: string }
  | { kind: "archived"; task: Task; text: string }
  | { kind: "closed"; task: Task; text: string };


const COMPACT_AT = envNumber("AGENTBOX_TASKS_COMPACT_AT", 5_000);
/** Done and dropped tasks older than this are let go on compaction. */
const RETAIN_CLOSED_MS = envNumber("AGENTBOX_TASKS_RETAIN_DAYS", 30) * 24 * 3_600_000;

type TaskLine = { kind: "task"; task: Task } | { kind: "counter"; value: number };

export class TaskStore {
  readonly progress = new TaskProgressReceiver({ get: id => this.get(id), save: task => { this.saveTask(task, true); this.told.tell(task); } });
  private checkpointBytes = 0;
  private sizeMark = 0;
  private readonly tasks = new Map<string, Task>();
  private counter = 0;
  private lines = 0;
  /** Who may be named assignee or reviewer, set by the orchestrator; unset takes any id (INV-1542). */
  agents: TaskAgents | undefined;
  /** Whether a kept id and a writer's id name one person, set by the host from its roster; unset, only the same id does (INV-3422). */
  sameActor: import("./task-meaning.ts").SameActor | undefined;
  /** Whether a kept name can be shown to be nobody's (INV-3434). Set with `sameActor`, by whoever holds the roster. */
  unowned: ((kept: string) => boolean) | undefined;
  /** The result checks, set by the orchestrator: whether one was authorized for a task decides if its result is reviewed (review-settle.ts `reviewOnDelivery`). */
  resultChecks?: import("./review-settle.ts").ChecksRecord;
  /** Whether the turn of this id is in flight, as the bus holds it. Absent, nothing is known of any turn, and nothing is concluded from that. */
  turnRunning?: (turnId: string) => boolean;
  /** Whether this work goes into review when delivered (review-settle.ts `reviewOnDelivery`): the one answer for a submission and for a turn that ends without one. */
  reviewsOnDelivery(task: Task): boolean { return reviewOnDelivery(task, { isAgent: who => this.agents?.has(who) === true, ...(this.resultChecks ? { checks: this.resultChecks } : {}) }); }
  private readonly told = new TaskListeners(message => this.onWarn(message)); // told after the save, each listener on its own (INV-2848)
  evalMode = false;

  /**
   * A person commits a proposed task: from then on it is ordinary work anyone may take.
   * Returns undefined for an unknown id, false when there was nothing to commit.
   */
  commit(id: string, by: string, now: Date = new Date()): boolean | undefined {
    const task = this.tasks.get(id);
    if (task === undefined) return undefined;
    if (task.proposedBy === undefined) return false;
    const at = now.toISOString();
    const history = withChange(task.history, { at, by, origin: "system", note: `committed by ${by}` }, HISTORY_LIMIT);
    const next: Task = { ...task, ...(!this.agents?.has(by) ? {origin:{kind:"user" as const}} : {}), updatedAt: at, history };
    delete next.proposedBy;
    this.record(next);
    return true;
  }

  // A status the card took by following its work root is a change like any other: told to the same listeners, once the root's own write is over (INV-2851).
  readonly workRoots = new TaskWorkRoots(() => this.list(), input => this.create(input), task => this.saveRoot(task), id => this.get(id));
  recordBrief(before: Task, brief: WorkBrief): void {
    const latest = this.get(before.id);
    if (!latest?.workRoot || latest.assigneeId !== before.assigneeId || latest.workRoot.state.status === "cancelled"
      || latest.workRoot.state.generation !== before.workRoot?.state.generation || latest.workRoot.state.epoch !== before.workRoot?.state.epoch)
      throw new Error("The work changed while its constraints were being read.");
    const requests = latest.workRoot.requests?.map(row => {
      if (!brief.requests.includes(row.id)) return row;
      const { pendingBrief: _, ...done } = row;
      return done;
    });
    this.saveRoot({ ...latest, ...constraintFields(latest, brief), workRoot: { ...latest.workRoot, ...(requests ? { requests } : {}) } });
  }
  recordComparison(task: Task, receipt: import("./artifact-check.ts").ArtifactCheck): void {
    this.saveRoot({ ...task, comparisons: [...(task.comparisons ?? []), receipt].slice(-16) });
  }
  private saveRoot(task: Task): void {
    const was = this.tasks.get(task.id)?.status;
    this.saveTask(task, false, true); this.told.work.notify(task);
    if (was !== undefined && was !== task.status) this.told.later(task.id, () => this.get(task.id));
  }
  /** Every change of a status, or of what rides with it, is decided by `transition`, saved, then told (INV-2851). Undefined for an unknown task. */
  private move(id: string, move: TaskMove, by: string, now: Date): { task: Task; rule?: string } | Refusal | undefined {
    const task = this.tasks.get(id);
    if (task === undefined) return undefined;
    const next = transition(task, move, by, now, { tasks: this.tasks, agents: this.agents, sameActor: this.sameActor, unowned: this.unowned });
    if ("refused" in next) return next;
    this.saveTask((task.status !== "done" ? this.doneRequest(next.task) : undefined) ?? next.task); this.told.tell(this.get(id)!);
    return next;
  }
  /** A line or a record added beside the status comes through the same function, so what its line means is kept too (INV-2851). */
  private record(next: Task, tell = true): void {
    const kept = transition(this.tasks.get(next.id)!, { door: "record", next }, "host", new Date(next.updatedAt), { agents: this.agents, sameActor: this.sameActor, unowned: this.unowned });
    const task = "refused" in kept ? next : kept.task;
    this.saveTask(task);
    if (tell) this.told.tell(task);
  }
  /**
   * A turn that failed leaves its task blocked for that reason, which the next turn's end may close (`turnFinished`). A card
   * already blocked keeps its own reason: the failure is a note, and a question the member asked is not closed by a later turn (INV-2815).
   */
  turnFailed(id: string, note: string | undefined, now: Date = new Date()): void {
    const blocked = this.tasks.get(id)?.status === "blocked";
    this.update(id, { ...(blocked ? {} : { status: "blocked" as const, blockedFor: "channel-failure" as const }), note: `failed: ${note ?? "unknown"}` }, "channel", undefined, now);
  }
  /**
   * A turn that was given a person's answer has ended, and how (INV-3423). Written on the answer itself, so "the person answered
   * and the member has not run" and "the member ran on the answer and stopped" are two records. Only for the answer that still
   * stands: a member that asked again has a new wait, and the old answer's turn says nothing about it. Nothing else moves: whether
   * the block is over is the member's to say — a person's message taken as the answer may have been a question of their own.
   */
  answerTaken(id: string, answer: string, turn: string, outcome: string, now: Date = new Date()): void {
    const task = this.tasks.get(id), stands = task?.wait?.answer;
    if (task === undefined || task.wait === undefined || stands === undefined || stands.id !== answer || stands.taken?.turn === turn) return;
    // Once: a turn started again on the same message (a resumption) is a later turn of the work, below.
    const how = { turn, outcome, at: now.toISOString() };
    const next = { ...task, wait: { ...task.wait, answer: { ...stands, ...(stands.taken === undefined ? { taken: how } : { since: how }) } } };
    this.saveTask(next); this.told.tell(next);
  }
  /**
   * A later turn of the same task ended while the card still stands where the answered question put it: the work given the answer
   * went on, and this is how it last ended. Known by the task the turn was for, never by what anybody wrote; it says nothing
   * about having been given the answer, and leaves the turn that was (`taken`) as written.
   */
  workWentOn(id: string, turn: string, outcome: string, now: Date = new Date()): void {
    const task = this.tasks.get(id), stands = task?.wait?.answer;
    if (task === undefined || task.wait === undefined || stands?.taken === undefined || stands.taken.turn === turn || task.wait.left !== undefined) return;
    const next = { ...task, wait: { ...task.wait, answer: { ...stands, since: { turn, outcome, at: now.toISOString() } } } };
    this.saveTask(next); this.told.tell(next);
  }
  /** Whether related work is still owed to a request, as the host counts it (work-owed.ts `owesOf`). Unset, nobody can say, and a done card's request is left as it is. */
  owes?: (work: import("../agents/work-attention.ts").CurrentWork) => boolean;
  private doneRequest(task: Task): Task | undefined {
    const state = task.workRoot?.state;
    return this.owes !== undefined && state !== undefined ? settleDoneCard(task, this.owes(state)) : undefined;
  }
  /** A done card's own request, settled where it is not yet (request-settlement.ts `settleDoneCard`): asked when work it was owed ends, and at start. */
  endDoneRequest(id: string): boolean {
    const task = this.tasks.get(id), next = task && this.doneRequest(task);
    if (next === undefined) return false;
    this.saveTask(next); this.told.tell(next);
    return true;
  }
  onWorkChange(listener: (task: Task) => void): void { this.told.work.on(listener); }
  onChange(listener: (task: Task) => void): () => void { return this.told.changed.on(listener); }
  onCreate(listener: (task: Task) => void): void { this.told.created.on(listener); }

  constructor(
    readonly path: string | null = tasksPath(),
    private readonly onWarn: (message: string) => void = () => {},
    /**
     * Where a judgement about a task is written down when it is made (INV-551).
     *
     * The board's own history is capped at the last changes and shaped for reading a
     * story; "why was this closed" has to survive past that, and has to be findable by
     * subject rather than by scrolling.
     */
    private readonly receipts: Receipts = new Receipts(path === null ? null : join(dirname(path), "receipts.jsonl"))
  ) {
    this.replay();
    for (const task of this.tasks.values()) if (task.pursuit && !task.progress) {
      try { this.saveTask({ ...task }); } catch { this.onWarn("tasks: progress scope unavailable until its durable state can be saved"); }
    }
  }

  list(filter: { status?: TaskStatus; assigneeId?: string } = {}): Task[] {
    return [...this.tasks.values()]
      .filter(task => filter.status === undefined || task.status === filter.status)
      .filter(task => filter.assigneeId === undefined || task.assigneeId === filter.assigneeId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  byFingerprint(fingerprint: string): Task | undefined { return [...this.tasks.values()].find(task => task.discovery?.fingerprint === fingerprint); } /* the task, live or closed, that already carries this finding (INV-1652): proposed once, a dismissed one stays dismissed */ get(id: string): Task | undefined {
    const task = this.tasks.get(id);
    return task === undefined ? undefined : {
      ...task,
      history: [...task.history],
      ...(task.recoveries !== undefined ? { recoveries: task.recoveries.map(item => ({ ...item })) } : {}),
    };
  }

  /** The live tasks on an agent's plate, for its prompt. Oldest first: finish before starting. */
  forAgent(agentId: string): Task[] {
    return [...this.tasks.values()]
      .filter(task => task.assigneeId === agentId && isLive(task.status))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  create(input: {
    title: string;
    description?: string;
    requester: string;
    sourceMessageId?: string; origin?: import("./task-audience.ts").TaskOrigin;
    assigneeId?: string;
    reviewerId?: string;
    conversation?: string;
    contract?: TaskContract;
    /** The agent proposing, when a person has yet to commit the work. */
    proposedBy?: string;
    due?: string;
    goal?: { area: string; commitment?: string };
    pursuit?: Pursuit;
    blockedBy?: string[]; level?: Level; discovery?: Discovery; // blockedBy: what it waits on (INV-1740); level: a person's own setting (INV-1650), otherwise the sandbox default applies; discovery: from a sensing routine (INV-1652), always a proposal
    now?: Date; durable?: boolean; workRoot?: TaskWorkRoot; brief?: WorkBrief; offline?: boolean; signOff?: boolean; temporary?: boolean;
  }): Task | undefined {
    const title = input.title.replace(/\s+/g, " ").trim().slice(0, 200);
    if (title === "") return undefined;
    refuseUnknownAgents(this.agents, input); if (input.blockedBy !== undefined) refuseBlockers(this.tasks, undefined, input.blockedBy);
    const at = (input.now ?? new Date()).toISOString();
    const fallback = defaultLevel(this.evalMode === true);
    this.counter += 1;
    const task: Task = {
      id: `t${this.counter}`,
      ...(input.brief ? { brief: input.brief } : {}),
      ...(input.offline === true ? { offline: true as const } : {}),
      title,
      ...(input.description !== undefined && input.description.trim() !== ""
        ? { description: clampDescription(input.description) }
        : {}),
      status: input.pursuit !== undefined ? taskStatusFor(input.pursuit) : "open", kept: 1,
      requester: input.requester, ...(input.workRoot?{workRoot:{...input.workRoot,state:{...input.workRoot.state,taskId:`t${this.counter}`}}}:{}),
      ...(input.sourceMessageId !== undefined ? { sourceMessageId: input.sourceMessageId } : {}), ...(input.origin ? {origin: structuredClone(input.origin)} : {}),
      ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
      ...(input.reviewerId !== undefined ? { reviewerId: input.reviewerId } : {}),
      ...(input.conversation !== undefined ? { conversation: input.conversation } : {}),
      ...(input.contract !== undefined ? { contract: input.contract } : {}),
      ...(input.proposedBy !== undefined ? { proposedBy: input.proposedBy } : {}), ...(input.discovery !== undefined ? { discovery: input.discovery } : {}), ...(input.blockedBy !== undefined && input.blockedBy.length > 0 ? { blockedBy: [...input.blockedBy] } : {}),
      mandate: grantMandate({ by: input.requester, ...(input.proposedBy !== undefined ? { proposedBy: input.proposedBy } : {}), now: input.now ?? new Date() }),
      ...(dueOf(input.due) !== undefined ? { due: dueOf(input.due)! } : {}),
      ...(input.goal !== undefined && input.goal.area.trim() !== ""
        ? { goal: { area: input.goal.area.trim().slice(0, 80), ...(input.goal.commitment?.trim() ? { commitment: input.goal.commitment.trim().slice(0, 500) } : {}) } }
        : {}),
      ...(input.pursuit !== undefined ? { pursuit: input.pursuit } : {}), ...(input.signOff === true ? { signOff: true as const } : {}),
      ...(temporaryFields({ temporary: input.temporary, requester: input.requester }) ?? {}),
      level: input.level ?? fallback.level, levelBy: input.level !== undefined ? input.requester : "rule", createdAt: at,
      updatedAt: at,
      history: withChange([], { at, by: input.requester, origin: "system", status: input.pursuit !== undefined ? taskStatusFor(input.pursuit) : "open", note: `${input.proposedBy !== undefined ? "proposed, awaiting a person's commit" : input.pursuit !== undefined ? "goal set by the person" : "created"} · L${input.level ?? fallback.level}${input.level !== undefined ? " set by the requester" : ` by rule: ${fallback.reasons.join("; ")}`}` }),
    };
    this.saveTask(task,false,input.durable); this.told.created.notify(task);
    return this.get(task.id);
  }

  /** Whether the task's mandate still holds for a wake by `principalId` (INV-1457); see mandate.ts. */
  revalidate(id: string, principalId: string, world: MandateWorld, now: Date = new Date()): RevalidationResult {
    const task = this.tasks.get(id);
    if (task === undefined) return { status: "unknown" };
    const { result, task: updated } = applyRevalidation(task, principalId, world, now);
    if (updated !== undefined) this.record(updated, false);
    return result;
  }

  /** A person's stop withdraws the mandate for good (INV-1457): dropped by the host on their behalf, never woken again. */
  withdraw(id: string, by: string, reason: string, now: Date = new Date()): Task | undefined {
    this.move(id, { door: "withdraw", reason }, by, now);
    return this.get(id);
  }

  /** A person's thread message is this task's agent's to decide (INV-1462). */
  followUpDelivered(id: string, messageId: string, now: Date = new Date()): void {
    const task = this.tasks.get(id);
    if (task === undefined) return;
    this.saveTask({ ...task, followUp: deliveredFollowUp(messageId, now) });
  }

  /** The task's agent hands its follow-up back as beyond the task, once; it is then routed as new work. */
  handBack(id: string, by: string, reason: string, now: Date = new Date()): HandBackResult {
    const task = this.tasks.get(id);
    if (task === undefined) return "none";
    const { result, followUp } = handBackFollowUp(task.followUp, by, reason, now);
    if (followUp !== undefined) this.update(id, { note: `handed back: ${followUp.handedBack!.reason}` }, by, undefined, now), this.saveTask({ ...this.tasks.get(id)!, followUp });
    return result;
  }

  /** Prepare one idempotent recovery attempt on the existing task. */
  prepareRecovery(id: string, operationId: string, epoch: number, by: string, now = new Date()): TaskRecovery | undefined {
    const task = this.tasks.get(id);
    if (task === undefined) return undefined;
    const existing = task.recoveries?.find(item => item.operationId === operationId);
    if (existing !== undefined) return existing;
    const recovery: TaskRecovery = {
      operationId,
      attempt: (task.recoveries?.at(-1)?.attempt ?? 0) + 1,
      epoch,
      at: now.toISOString(),
      status: "prepared",
    };
    const history = withChange(task.history, { at: recovery.at, by, origin: "system", note: `recovery attempt ${recovery.attempt} prepared in context ${epoch}` }, HISTORY_LIMIT);
    const next: Task = {
      ...task,
      recoveries: [...(task.recoveries ?? []), recovery].slice(-20),
      updatedAt: recovery.at,
      history,
    };
    this.record(next);
    return recovery;
  }

  setRecoveryStatus(id: string, operationId: string, status: TaskRecovery["status"], by: string, now = new Date()): TaskRecovery | undefined {
    const current = this.tasks.get(id)?.recoveries?.find(item => item.operationId === operationId);
    if (current?.status === status) return current;
    const moved = this.move(id, { door: "recovery", operationId, status }, by, now);
    return moved === undefined || "refused" in moved ? undefined : moved.task.recoveries!.find(item => item.operationId === operationId);
  }

  /**
   * What the end of a turn means for the task that turn was working.
   *
   * Not "done". A turn ending is a fact about a process; done is a judgement about work,
   * and the two were conflated: the channel marked every chat-initiated task done the
   * moment its turn returned. Found in production on t51 — the agent produced the answer,
   * moved the task to `review`, and told the person it was waiting for their next step;
   * five seconds later the card said Done. Two surfaces contradicting each other about one
   * task, and the person only looks at one of them.
   *
   * Two rules, both of which this path used to break:
   *
   * - **A status the agent chose survives.** `review`, `blocked` and `dropped` are all more
   *   specific than "the turn ended", and an agent that set one meant it.
   * - **The review gate applies.** It is the one enforced rule in this file, and moving the
   *   task as "channel" rather than as its assignee walked straight past it: an agent could
   *   not accept its own work, and the harness closing the turn behind it could.
   */
  turnFinished(id: string, now: Date = new Date()): { task: Task; coerced?: string } | undefined {
    const task = this.tasks.get(id);
    if (task === undefined) return undefined;
    if (task.status !== "open" && task.status !== "doing" && blockedFor(task) !== "channel-failure") return { task };
    // A turn ending says nothing about a goal (docs/74 §7 R1): the gate does.
    // Except a request the host carried across turn budgets (INV-1823): answered, it is an ordinary request again.
    if (pursuitControlsCard(task.pursuit) || openBlockers(task, this.tasks).length > 0) return { task }; // nor about a task still waiting on others (INV-1740): it stays where it is until they finish
    // Attributed to whoever the work belongs to, so the gate sees the same thing it sees
    // when that agent marks its own task done — because that is what is happening.
    const by = task.assigneeId ?? "channel";
    // The one-shot chat ask ends with its turn as a submitted one does: on delivery, never
    // accepted (docs/121 §5). A date, an outside dependency or criteria were written down to be
    // checked, and "stopped" is not "checked" (INV-817): it goes to review.
    const missing = missingDelivery(task);
    if (missing) return this.deliveryCommand(id, "handoff", by, { note: missing }, undefined, now);
    const held = heldForReview(task);
    if (held !== undefined || this.reviewsOnDelivery(task)) {
      // Submitted for whoever is to look at it; where nobody is, the submission is a fact and the turn's end ends the task (INV-3282).
      const submitted = this.deliveryCommand(id, "submit", by, { note: `turn ended; result submitted; stopped, not verified${held ? `: ${held}` : ""}` }, undefined, now);
      if (submitted?.task.status !== "doing" && submitted?.task.status !== "open") return submitted;
    }
    return this.update(id, { status: "done", closed: "delivery" }, by, undefined, now);
  }

  mayDeliver(task: Task, by: string, action: DeliveryAction): boolean { return mayDeliverOn(task, by, action, this.agents); }
  deliveryCommand(id: string, action: DeliveryAction, by: string, options?: DeliveryOptions, run?: string, now?: Date): DeliveryResult | undefined { return deliverTask(this, id, action, by, options, run, now); }
  refuseDelivery(task: Task, by: string, reason: string, now = new Date()): void { this.receipts.write({ at: now.toISOString(), by, subject: `task:${task.id}`, decision: "delivery refused", because: reason }); }

  update(id: string, changes: TaskUpdate, by: string, run?: string, now: Date = new Date()): { task: Task; coerced?: string } | undefined {
    const task = this.tasks.get(id);
    if (task === undefined) return undefined;
    refuseUnknownAgents(this.agents, changes); if (changes.blockedBy !== undefined) refuseBlockers(this.tasks, id, changes.blockedBy);
    const moved = this.move(id, { door: "update", changes, ...(run !== undefined ? { run } : {}) }, by, now);
    if (moved === undefined) return undefined;
    // A move a gate refused leaves the task as it was, with a receipt saying who asked and why not.
    if ("refused" in moved) { this.refuseDelivery(task, by, moved.refused, now); return { task, coerced: moved.refused }; }
    if (this.lines > COMPACT_AT) this.compact(now);
    return { task: this.get(id)! };
  }

  expireTemporary(now = new Date()): number { return expireTemporaryCards(this, now); }
  compactNow(now = new Date()): void { this.compact(now); }

  /**
   * The ageing sweep (INV-527): a live task past its due date, or idle for a week, gets
   * its requester nudged — close, downgrade, or continue — at most once per gap; after
   * two nudges with no movement it is archived as dropped, with the history saying why.
   * Movement by anyone resets the count. Run daily by the host; idempotent within a gap.
   *
   * A nudge here is a *proposal to say something*, not a fact: the count advances only
   * when the caller confirms with `recordNudge` that the line reached a person (INV-530).
   * The first version counted before delivery, and the delivery it counted was routed by
   * string equality to an address that never matched a Feishu room — so two nudges nobody
   * received archived the work, silently, which is the exact failure the sweep exists to
   * prevent. Undeliverable means uncounted; the sweep proposes it again next hour.
   */
  age(now: Date = new Date(), hold?: (task: Task) => boolean): AgingEvent[] {
    this.expireTemporary(now);
    const events: AgingEvent[] = [];
    const t = now.getTime();
    for (const task of [...this.tasks.values()]) {
      if (!isLive(task.status) || task.proposedBy !== undefined || openBlockers(task, this.tasks).length > 0) continue; // waiting on another task is not sitting still (INV-1740)
      // A pursuit has its own clocks and stops (docs/74 §3.5); the sweep is not one of them.
      if (pursuitControlsCard(task.pursuit)) continue; // one that ended as an answer is an ordinary card again (INV-3423)
      // Asked to come back later, and told when. Until then there is nothing to say.
      if (task.snoozeUntil !== undefined && Date.parse(task.snoozeUntil) > t) continue;
      // A close proposal is already a clock with a person's answer at the end of it;
      // nudging in parallel asks the same question twice in two voices (INV-532).
      if (task.closeProposal !== undefined) continue;
      const overdue = task.due !== undefined && Date.parse(task.due) < t;
      const idleMs = t - Date.parse(task.updatedAt), postponed = idleAfterSnooze(task);
      const idle = idleMs >= TASK_IDLE_MS || postponed;
      if (!overdue && !idle) continue;
      const since = t - ageingClockAt(task);
      // A goal past the cap is asked about less often, not never (INV-768).
      const quiet = task.goal !== undefined && (task.aging?.nudges ?? 0) >= TASK_NUDGES_BEFORE_ARCHIVE;
      if (since < TASK_NUDGE_GAP_MS * (quiet ? GOAL_QUIET_FACTOR : 1) || hold?.(task) === true) continue; // hold: the caller's, e.g. its agent is paused
      const reason: "overdue" | "idle" = overdue ? "overdue" : "idle";
      const nudges = (task.aging?.nudges ?? 0) + 1;
      // What may be archived for not moving, and what may only be asked about (INV-532).
      // `blocked` and `review` are somebody else's turn; `waitingOn` names an outside
      // party; a date still ahead means nothing is late. Archiving those reads a person's
      // holiday, a supplier's month-end, or a reviewer's queue as an abandoned request —
      // which contradicts the rule the sweep is written under: silence is never consent
      // to close work. They are nudged up to the cap and then go quiet, still open.
      // A goal is closed by the person's word — done, or let go — never by the sweep (INV-768).
      const archivable = ageingArchivable(task, t);
      if (nudges > TASK_NUDGES_BEFORE_ARCHIVE && !archivable && task.goal === undefined) continue;
      if (nudges > TASK_NUDGES_BEFORE_ARCHIVE && archivable) {
        const text = `${task.id} "${task.title}" was archived: ${reason} and no movement after ${TASK_NUDGES_BEFORE_ARCHIVE} nudges. Reopen it on the board if it still matters.`;
        const moved = this.update(task.id, { status: "dropped", note: `archived by ageing: ${reason}, no answer to ${TASK_NUDGES_BEFORE_ARCHIVE} nudges` }, AGING_ACTOR, undefined, now);
        if (moved !== undefined) {
          events.push({ kind: "archived", task: moved.task, text });
          this.receipts.write({
            at: now.toISOString(),
            by: AGING_ACTOR,
            subject: `task:${task.id}`,
            decision: `archived "${task.title}"`,
            because: `${reason} and no movement after ${TASK_NUDGES_BEFORE_ARCHIVE} delivered nudges`,
            evidence: [`requester:${task.requester}`, ...(task.due !== undefined ? [`due:${task.due}`] : [])],
          });
        }
        continue;
      }
      const waiting = task.waitingOn !== undefined ? ` (waiting on ${task.waitingOn})` : task.status === "blocked" || task.status === "review" ? ` (${task.status})` : "";
      const text =
        `${task.id} "${task.title}"${waiting} is ${reason === "overdue" ? `overdue (due ${task.due})` : postponed ? "still idle after being put off" : `idle: nothing has moved for ${Math.round(idleMs / 86_400_000)} days`}` +
        (task.goal !== undefined
          ? ` — check-in ${nudges}. How is it going? A goal stays open until you say it is done or let it go; say when to look again and it goes quiet until then.`
          : ` — nudge ${nudges} of ${TASK_NUDGES_BEFORE_ARCHIVE}. ${NUDGE_OPTIONS.join(" / ")}? Move it on the board or answer here; ` +
            (archivable
              ? `with no answer it is archived after the next nudge.`
              : `it stays open either way — say when to look again and it goes quiet until then.`));
      events.push({ kind: "nudge", task, reason, nudge: nudges, text });
    }
    return events;
  }

  /**
   * The nudge reached somebody: count it (INV-530). Called after the line was delivered —
   * pushed to the chat the task came from, or shown on the board for a task that came
   * from no chat. Refuses a second count within the gap, so a double delivery is one
   * nudge, and refuses anything the task has moved past.
   */
  recordNudge(id: string, reason: "overdue" | "idle", now: Date = new Date()): Task | undefined {
    const moved = this.move(id, { door: "nudge", reason }, AGING_ACTOR, now);
    return moved === undefined || "refused" in moved ? undefined : this.get(id)!;
  }

  /**
   * An assignee proposes closing (INV-529): the requester has CLOSE_PROPOSAL_MS to object;
   * their silence closes it. The one who asked for the work is not asked to do the
   * bookkeeping, and the one who can judge it is not made to wait for a verdict nobody gives.
   */
  proposeClose(id: string, by: string, reason: string, now: Date = new Date()): { task: Task } | { refused: string } {
    const moved = this.move(id, { door: "propose-close", reason }, by, now);
    if (moved === undefined) return { refused: `No task ${id}.` };
    if ("refused" in moved) return { refused: moved.refused };
    const proposal = moved.task.closeProposal!;
    this.receipts.write({ at: proposal.at, by, subject: `task:${id}`, decision: `proposed to close "${moved.task.title}"`, because: proposal.reason, evidence: [`decideBy:${proposal.decideBy}`, `requester:${moved.task.requester}`] });
    return { task: this.get(id)! };
  }

  /** The requester (or a harness actor for them) says no: the proposal is gone, the task stays. */
  opposeClose(id: string, by: string, note?: string, now: Date = new Date()): { task: Task } | { refused: string } {
    const moved = this.move(id, { door: "oppose-close", ...(note !== undefined ? { note } : {}) }, by, now);
    if (moved === undefined) return { refused: `No task ${id}.` };
    return "refused" in moved ? { refused: moved.refused } : { task: this.get(id)! };
  }

  /** Close proposals whose window passed with no objection: closed as dropped, saying whose proposal it was. */
  settleCloseProposals(now: Date = new Date()): AgingEvent[] {
    const events: AgingEvent[] = [];
    for (const task of [...this.tasks.values()]) {
      const proposal = task.closeProposal;
      // The task changed since, or it is a goal: the proposal goes and the task stays. Nobody objected: it is closed as proposed.
      const moved = proposal === undefined ? undefined : this.move(task.id, { door: "close-lapsed" }, AGING_ACTOR, now);
      if (proposal === undefined || moved === undefined || "refused" in moved || moved.rule !== "silence-closes") continue;
      events.push({ kind: "closed", task: this.get(task.id)!, text: `${task.id} "${task.title}" closed as ${proposal.by} proposed: ${proposal.reason}. ${task.requester} did not object in time; reopen it on the board if that was wrong.` });
      this.receipts.write({
        at: now.toISOString(),
        by: AGING_ACTOR,
        subject: `task:${task.id}`,
        decision: `closed "${task.title}" on ${proposal.by}'s proposal`,
        because: `${proposal.reason}; ${task.requester} did not object by ${proposal.decideBy}`,
        evidence: [`proposedBy:${proposal.by}`, `decideBy:${proposal.decideBy}`],
      });
    }
    return events;
  }

  private saveTask(task: Task, progressWrite = false, durable = false): void {
    const previous = this.tasks.get(task.id)?.progress;
    const progress = alignTaskProgress(task, progressWrite ? task.progress : previous ?? task.progress);
    const next = { ...task, ...(progress ? { progress } : {}) };
    this.append({ kind: "task", task: next }, durable || !!task.workRoot || progressWrite || previous !== progress);
    if (progress) task.progress = progress;
    this.tasks.set(task.id, task);
  }

  private append(line: TaskLine, durable = false): void {
    if (this.path === null) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const bytes = existsSync(this.path) ? statSync(this.path).size : 0;
      if (bytes > COMPACT_BYTES && bytes > this.sizeMark) {
        this.compact(new Date());
        this.sizeMark = this.checkpointBytes + COMPACT_BYTES;
      } else if (bytes > this.checkpointBytes + 4_194_304) {
        checkpointTasks(this.path, this.counter, this.tasks.values());
        this.checkpointBytes = statSync(this.path).size;
        this.lines = this.tasks.size + 1;
      }
      if (durable) appendLineDurably(this.path, JSON.stringify(line)); else appendLine(this.path, JSON.stringify(line));
      this.lines += 1;
    } catch (error) {
      if (durable) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`tasks: cannot write ${this.path} (${detail})`);
    }
  }

  private replay(): void {
    const stored = this.path === null ? undefined : controlText(this.path);
    if (this.path === null || (stored === undefined && !existsSync(this.path))) return;
    try {
      let lines = 0;
      for (const raw of (stored ?? readFileSync(this.path, "utf8")).split("\n")) {
        if (raw.trim() === "") continue;
        lines += 1;
        try {
          const line = JSON.parse(raw) as TaskLine;
          if (line.kind === "counter" && typeof line.value === "number") {
            this.counter = Math.max(this.counter, line.value);
          } else if (line.kind === "task" && typeof line.task?.id === "string") {
            this.tasks.set(line.task.id, line.task);
            const numeric = Number(line.task.id.slice(1));
            if (Number.isFinite(numeric)) this.counter = Math.max(this.counter, numeric);
          }
        } catch {
          // A torn last line costs one snapshot, not the board.
        }
      }
      this.lines = lines;
      this.checkpointBytes = statSync(this.path).size;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`tasks: cannot read ${this.path} (${detail})`);
    }
  }

  /** The pursuit on a conversation that is not over — active, verifying or paused. At most one. */
  pursuitIn(conversation: string): Task | undefined {
    return [...this.tasks.values()].find(
      task => task.pursuit !== undefined && conversationOfTask(task) === conversation &&
        (task.pursuit.status === "active" || task.pursuit.status === "verifying" || task.pursuit.status === "paused")
    );
  }

  /** The pursuit a channel message already created, so a resent `/goal` is one goal (docs/74 §7 R8). */
  pursuitFromMessage(messageId: string): Task | undefined {
    return [...this.tasks.values()].find(task => task.pursuit?.sourceMessageId === messageId);
  }

  /** A supervisor raises attention on a task (INV-1509): a line, an item for a person, nothing about the work. */
  flag(id: string, by: string, note: string, now: Date = new Date()): FlagOutcome {
    const result = applyFlag(this.tasks.get(id), by, note, now, HISTORY_LIMIT);
    if (result.task !== undefined) this.record(result.task);
    return result.outcome;
  } /** Records a deliverable whose snapshot is already written (INV-1663); undefined for an unknown task. */ deliver(id: string, item: Omit<TaskDeliverable, "id">): TaskDeliverable | undefined { const result = applyDeliverable(this.tasks.get(id), item, HISTORY_LIMIT); if (result !== undefined) this.record(result.task); return result?.item; } /** Records an agent's final reply on a task (INV-1676); false for an unknown task or an empty reply. */ recordReply(id: string, by: string, text: string, now: Date = new Date()): boolean { const task = applyReply(this.tasks.get(id), by, text, now, HISTORY_LIMIT); if (task === undefined) return false; this.record(task); return true; }

  /** Change a pursuit: the board status follows it (docs/74 §7 R7), recorded under the gate's name — the one path a pursuit moves through. */
  setPursuit(
    id: string,
    change: (pursuit: Pursuit) => Pursuit,
    note: string,
    by: string = GOAL_GATE_ACTOR,
    now: Date = new Date(),
    initial?: Pursuit, // for a live task that has none: the host's, when a request outgrows its turn (INV-1823)
    origin?: TaskChangeOrigin // whose word the write carries out, when not who writes it (INV-2851)
  ): { task: Task } | undefined {
    const moved = this.move(id, { door: "pursuit", change, note, ...(initial !== undefined ? { initial } : {}), ...(origin !== undefined ? { origin } : {}) }, by, now);
    // A write the rules refuse (a cleared goal, a person's pause, a card that ended) changes nothing and is said in the log, not thrown at a background caller.
    if (moved !== undefined && "refused" in moved) this.onWarn(`tasks: goal write refused (${moved.rule}): ${moved.refused} [${note.trim().slice(0, 120)}]`);
    return moved === undefined || "refused" in moved ? undefined : { task: this.get(id)! };
  }

  /** The live goal in an area, if there is one: what a second "I want to…" should follow up rather than restart. */
  openGoalIn(area: string): Task | undefined {
    const wanted = area.trim().toLowerCase();
    return [...this.tasks.values()].find(task => task.goal !== undefined && isLive(task.status) && task.goal.area.toLowerCase() === wanted);
  }

  /**
   * Every task that mentions a phrase, with the phrase replaced wherever it appears — title,
   * description, contract, history (INV-757). Then the file is rewritten as one snapshot per task,
   * so the earlier snapshots that held the wording go too. Returns how many tasks changed.
   */
  scrub(phrase: string, replacement = "[forgotten]", now = new Date()): number {
    const pattern = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    const scrubValue = (value: unknown): unknown => {
      if (typeof value === "string") return value.replace(pattern, replacement);
      if (Array.isArray(value)) return value.map(scrubValue);
      if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, scrubValue(inner)]));
      }
      return value;
    };
    let changed = 0;
    for (const [id, task] of this.tasks) {
      const before = JSON.stringify(task);
      if (!before.toLowerCase().includes(phrase.toLowerCase())) continue;
      const scrubbed = scrubValue(task) as Task;
      this.tasks.set(id, { ...scrubbed, ...(scrubbed.progress ? { progress: alignTaskProgress(scrubbed, scrubbed.progress) } : {}) });
      changed += 1;
    }
    // Compacted whenever the file still holds the phrase, not only when a current task did: an
    // earlier snapshot of a task since renamed is exactly where old wording survives.
    const fileHolds = this.path !== null && existsSync(this.path) && readFileSync(this.path, "utf8").toLowerCase().includes(phrase.toLowerCase());
    if (changed > 0 || fileHolds) this.compact(now, [...this.tasks.values()].some(task => !!task.progress));
    return changed;
  }

  /** Whether the board's file still holds a phrase anywhere, snapshots included: the verification's check. */
  fileMentions(phrase: string): boolean {
    return this.path !== null && existsSync(this.path) && readFileSync(this.path, "utf8").toLowerCase().includes(phrase.toLowerCase());
  }

  /** How many tasks mention a phrase, current wording only: the plan's count. */
  mentioning(phrase: string): number {
    const needle = phrase.toLowerCase();
    return [...this.tasks.values()].filter(task => JSON.stringify(task).toLowerCase().includes(needle)).length;
  }

  /**
   * Rewrites the file as one snapshot per task, letting go of closed tasks past the
   * retention window. The counter marker goes first, so an id from a dropped task is
   * never reused — "t12" must mean one thing forever.
   */
  relocate(leave: readonly string[], back: readonly Task[] = [], now = new Date()): void { for (const id of leave) this.tasks.delete(id); for (const task of back) this.tasks.set(task.id, task); this.compact(now, true); } // task-archive.ts
  private compact(now: Date, durable = false): void {
    if (this.path === null) return;
    try {
      const cutoff = now.getTime() - RETAIN_CLOSED_MS;
      retireClosed(this.path, this.tasks, cutoff, now);
      checkpointTasks(this.path, this.counter, this.tasks.values());
      this.lines = this.tasks.size + 1;
      this.checkpointBytes = statSync(this.path).size;
    } catch (error) {
      if (durable) throw error;
      this.onWarn(`tasks: cannot compact ${this.path} (${error instanceof Error ? error.message : String(error)})`);
    }
  }
}
export { describeTask } from "./task-description.ts";
