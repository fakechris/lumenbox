/**
 * The one place a task's status changes (INV-2851).
 *
 * A task has a status and several things that ride with it: a pursuit (a goal), what it waits on, a
 * date it is put off until, a proposal to close it, how often it was nudged, its recovery attempts,
 * its mandate. The board used to change these from a dozen methods, and each applied the rules it
 * remembered: a late cost line moved an accepted goal back to review, a recovery set `doing` over
 * work that had ended, a person's stop could not drop a goal. A rule fixed in one writer stayed
 * broken in its siblings.
 *
 * So every writer comes through `transition`. It is given the task as it stands, what is asked
 * (`TaskMove`, one shape per door), who asks and when, and returns the next task or a refusal that
 * names the rule. It saves nothing and tells nobody: the board saves what it returns and then tells
 * its listeners, the same way for every door.
 *
 * The rules are data where they can be: `STATUS_GATES` (who may move a card through `update`),
 * `PURSUIT_RULES` (what a write to a goal does to its card), `RECOVERY_START` and `ROOT_FOLLOWS`
 * (what a recovery and a work root do to each status), and `DOORS` (what each door does to every
 * dimension). `transitionTable` prints them; task-transition.test.ts runs every door over every
 * state and holds the result to them.
 */
import { missingDelivery } from "./work-brief.ts";
import { envNumber } from "../config.ts";
import { WORK_WAITS } from "../agents/work-attention.ts";
import { automaticAnswer, ownsRequest } from "./request-settlement.ts";
import { type Pursuit, pursuitControlsCard, taskStatusFor } from "./goal-mode.ts";
import { applyWithdrawal, mandateHeld } from "./mandate.ts";
import { AGING_ACTOR, GOAL_GATE_ACTOR, HARNESS_ACTORS, isBookkeeper, mayDeliverOn, resolveOrigin, type TaskChangeOrigin } from "./task-actors.ts";
import { snoozesNudge, TASK_NUDGE_GAP_MS, TASK_NUDGES_BEFORE_ARCHIVE } from "./task-ageing.ts";
import type { TaskAgents } from "./task-agents.ts";
import { describeAge, fingerprint } from "./task-close-words.ts";
import type { DeliveryRecord } from "./task-delivery.ts";
import { notReady } from "./task-deps.ts";
import { clampDescription, dueOf } from "./task-fields.ts";
import { type NewTaskChange, withChange } from "./task-history.ts";
import type { Level } from "./autonomy-level.ts";
import { answersWait, type BlockedFor, blockedFor, keepMeaning, openWait, type SameActor } from "./task-meaning.ts";
import type { Task, TaskChange, TaskRecovery, TaskStatus } from "./tasks.ts";

/** Kept on each task so a snapshot stays one line, not a graph; a note holds a delivery and a request to the person in full (INV-1923). */
export const HISTORY_LIMIT = 30;
export const NOTE_LIMIT = 1500;
/** How long a requester has to object to an assignee's close proposal. */
export const CLOSE_PROPOSAL_MS = envNumber("AGENTBOX_TASKS_CLOSE_PROPOSAL_HOURS", 48) * 3_600_000;
/** How long a task must have existed before its assignee may put a close clock on it. */
export const CLOSE_PROPOSAL_MIN_AGE_MS = 24 * 3_600_000;

/** What `update` may be asked to change. */
export interface TaskUpdate {
  delivery?: DeliveryRecord;
  status?: TaskStatus;
  /** A person's own level (INV-1650): recorded with who set it. */
  level?: Level;
  assigneeId?: string | null;
  reviewerId?: string | null;
  note?: string;
  title?: string;
  description?: string;
  options?: string[];
  checked?: string[];
  evidence?: string[];
  /** A due date, or null to clear it. */
  due?: string | null;
  /** What it is waiting for outside this box, or null to say it no longer is. */
  waitingOn?: string | null;
  /** What it waits on, the whole set (INV-1740); empty clears it. */
  blockedBy?: string[];
  /** Leave it alone until this date or instant, or null to look again now. */
  snoozeUntil?: string | null;
  closed?: TaskChange["closed"];
  decide?: true;
  signOff?: boolean; offline?: true;
  heard?: true;
  /** The signed-in person behind a write made as the operator's page; kept on the line (tasks.ts `TaskChange.operator`). */
  operator?: string;
  origin?: TaskChangeOrigin;
  /** With `status: "blocked"`: the reason, when the host itself acts on it (task-meaning.ts). Never read back out of the note. */
  blockedFor?: BlockedFor;
}

/** What is asked of a task: one shape per door. */
export type TaskMove =
  | { door: "update"; changes: TaskUpdate; run?: string }
  /** A write to the goal; `initial` is the host's pursuit for a live task that has none (INV-1823). */
  /** `origin`: whose word the write carries out, when that is not who writes it (a continuation the person's message started). */
  | { door: "pursuit"; change: (pursuit: Pursuit) => Pursuit; note: string; initial?: Pursuit; origin?: TaskChangeOrigin }
  | { door: "recovery"; operationId: string; status: TaskRecovery["status"] }
  /** The card follows its work root: `phase` is where the root now stands. */
  | { door: "root"; phase: string | undefined }
  /** A plan nobody is behind is let go. */
  | { door: "release"; note: string }
  /** A person's stop: the mandate is withdrawn for good and the work ends. */
  | { door: "withdraw"; reason: string }
  | { door: "nudge"; reason: "overdue" | "idle" }
  | { door: "propose-close"; reason: string }
  | { door: "oppose-close"; note?: string }
  /** A close proposal's window passed: the task changed since, it is a goal, or nobody objected. */
  | { door: "close-lapsed" }
  /** A writer that only adds a line or a record (a flag, a reply, a deliverable, a mandate check) hands over the task it made. */
  | { door: "record"; next: Task };

export type Door = TaskMove["door"];

/** What `transition` reads beside the task: the other tasks (for what it waits on) and who is an agent. */
export interface TransitionWorld {
  tasks?: { get(id: string): Task | undefined };
  agents?: TaskAgents | undefined;
  /** Whether a kept id and a writer's id name one person; absent, only the same id does (task-meaning.ts). */
  sameActor?: SameActor | undefined;
  /** Whether a kept name is no member's, no agent's and not the host's: a record whose person cannot be found (turn-principal.ts `recordUnowned`). */
  unowned?: ((kept: string) => boolean) | undefined;
}

/** A move that was not made: the sentence for whoever asked, and the rule that refused it. */
export interface Refusal { refused: string; rule: string }
export type Transition = { task: Task; rule?: string } | Refusal;

const refuse = (rule: string, refused: string): Refusal => ({ refused, rule });
const ended = (status: TaskStatus): boolean => status === "done" || status === "dropped";
const NO_TASKS = { get: () => undefined };

/** Whose word `by` is on this task, as the gates read it. */
export type ActorKind = "requester" | "reviewer" | "assignee" | "goal-gate" | "ageing" | "harness" | "agent" | "person";
export function actorKind(task: Pick<Task, "requester" | "reviewerId" | "assigneeId">, by: string, agents?: TaskAgents): ActorKind {
  if (by === task.requester) return "requester";
  if (by === task.reviewerId) return "reviewer";
  if (by === task.assigneeId) return "assignee";
  if (by === GOAL_GATE_ACTOR) return "goal-gate";
  if (by === AGING_ACTOR) return "ageing";
  if (HARNESS_ACTORS.has(by) || isBookkeeper(by)) return "harness";
  return agents?.has(by) === true ? "agent" : "person";
}

// ── update: who may move a card ────────────────────────────────────────────────────────────────────────────────────

interface GateInput { task: Task; status: TaskStatus; changes: TaskUpdate; by: string; world: TransitionWorld }

// A turn limit changes how the host schedules a request, not how its result is delivered.
function endsContinuation(task: Task, changes: TaskUpdate, status: TaskStatus | undefined): boolean {
  return task.pursuit?.completion === "answer" && task.pursuit.status === "active" &&
    ((changes.delivery?.action === "submit" && (status === "review" || status === undefined)) ||
     (changes.delivery?.action === "handoff" && status === "blocked"));
}

/**
 * A person can end a request paused by the continuation gate or held for authorization. This retires the continuation,
 * not the authorization check. An agent's word is not enough: it delivers, or hands off.
 */
function personEndsPaused(task: Task, status: TaskStatus | undefined, by: string, world: TransitionWorld): boolean {
  if (task.pursuit?.completion !== "answer" || (status !== "done" && status !== "dropped")) return false;
  const authorizationHeld = task.pursuit.status === "active" && mandateHeld(task) !== undefined;
  if (task.pursuit.status !== "paused" && !authorizationHeld) return false;
  // The page's own actor ("web") is a person here: it is who a personal installation's owner is at the page.
  return world.agents !== undefined && resolveOrigin(by, task.assigneeId, world.agents.has(by)) === "person";
}

/**
 * The gates a status asked for through `update` passes, in order; the first that refuses is the answer and the task
 * does not move. `update` has no table of from → to: any status may follow any other, and what is refused is who asks
 * for which status on which kind of task.
 */
/** What is said of a proposal somebody tries to start, deliver or finish: the one wording, for a status move and for a delivery (task-delivery.ts). */
export const proposalNotCommitted = (task: Pick<Task, "id">): string =>
  `${task.id} is a proposal awaiting a person's commit, so it cannot be started or finished ` +
  `yet. Ask the person to commit it (the board has a Commit button), then take it.`;

export const STATUS_GATES: readonly { rule: string; says: string; refuses?: (input: GateInput) => string | undefined; becomes?: (input: GateInput) => TaskStatus }[] = [
  {
    rule: "cancelled-work",
    says: "work whose root was cancelled takes no status but dropped",
    refuses: ({ task, status }) => task.workRoot?.state.status === "cancelled" && status !== "dropped" ? "This work was cancelled; a late task update cannot restart or accept it." : undefined,
  },
  {
    rule: "requested-file",
    says: "a requested file must be registered before submission or closure unless the requester decides",
    refuses: ({ task, status, by }) => (status === "review" || status === "done") && by !== task.requester ? missingDelivery(task) : undefined,
  },
  {
    rule: "review-is-a-delivery",
    says: "review is reached by submit or request_check, or by the harness",
    refuses: ({ status, changes, by }) => status === "review" && changes.delivery === undefined && !HARNESS_ACTORS.has(by)
      ? "Use submit to deliver a result, or request_check for an existing submission. The task has not moved." : undefined,
  },
  {
    // A pursuit's status is derived from the goal's state and moves only through the gate (docs/74 §7 R1). The
    // requester keeps two words: accepting a completed goal, and clearing it. An answered request is ordinary again.
    rule: "goal-moves-by-its-gate",
    says: "a goal's card moves for the goal gate, for its requester (review → done, or dropped), on delivery of an ordinary request and thereafter, or when a person ends an ordinary request whose continuation is paused",
    refuses: ({ task, status, by, changes, world }) => {
      const pursuit = task.pursuit;
      if (pursuit === undefined || status === task.status) return undefined;
      if (by === GOAL_GATE_ACTOR || !pursuitControlsCard(pursuit)) return undefined;
      if (by === task.requester && ((status === "done" && task.status === "review") || status === "dropped")) return undefined;
      if (pursuit.completion === "answer") {
        if (endsContinuation(task, changes, status)) return undefined;
        if (personEndsPaused(task, status, by, world)) return undefined;
        return pursuit.status === "active"
          ? `${task.id} is an ordinary request. Use Tasks submit to deliver the result or handoff to explain a blocker.`
          : `${task.id} is an ordinary request whose continuation is ${pursuit.status}. Its status has not changed.`;
      }
      return `${task.id} is a goal the person set (${pursuit.status}); its status moves only through the goal gate, ` +
        `or when ${task.requester} accepts or clears it. It has not moved — put what you found in a note, ` +
        `or claim completion with the Goal tool.`;
    },
  },
  {
    // A proposal is not work yet: nobody starts it until a person commits it.
    rule: "proposal-not-committed",
    says: "a proposal is not started, delivered or finished before a person commits it (the harness excepted)",
    refuses: ({ task, status, by }) => task.proposedBy !== undefined && (status === "doing" || status === "review" || status === "done") && !HARNESS_ACTORS.has(by)
      ? proposalNotCommitted(task) : undefined,
  },
  {
    // Ready means nothing it waits on is open (INV-1740).
    rule: "waits-on-open-tasks",
    says: "a task is not started while a task it waits on is open (the harness excepted)",
    refuses: ({ task, status, changes, by, world }) => status === "doing" && task.status !== "doing" && !HARNESS_ACTORS.has(by)
      ? notReady({ ...task, ...(changes.blockedBy !== undefined ? { blockedBy: changes.blockedBy } : {}) }, world.tasks ?? NO_TASKS) : undefined,
  },
  {
    // A card made for the moment is let go, not accepted, when whoever made it ends it.
    rule: "temporary-card-is-let-go",
    says: "a temporary card its maker marks done or dropped is dropped",
    becomes: ({ task, status, by }) =>
      task.temporary && !task.pursuit && task.goal === undefined && (status === "done" || status === "dropped") && by === (task.createdBy ?? task.requester) ? "dropped" : status,
  },
  {
    // Rule one of the board: a named reviewer means the assignee cannot accept its own work.
    rule: "reviewer-accepts",
    says: "with a reviewer named, the assignee cannot mark its own work done",
    refuses: ({ task, status, by }) => status === "done" && task.reviewerId !== undefined && task.reviewerId !== by && by === task.assigneeId
      ? `This task names ${task.reviewerId} as its reviewer, so its assignee cannot mark it done. ` +
        `It has not moved. Use submit to deliver the result for checking; acceptance belongs to the authorized requester or reviewer.`
      : undefined,
  },
  {
    // Dropping ends the work too (INV-531). A proposal is not work yet: anyone may dismiss it (INV-1652).
    rule: "owner-drops",
    says: "only the requester, the reviewer, the ageing sweep or the harness drops committed work",
    refuses: ({ task, status, by }) =>
      status === "dropped" && task.proposedBy === undefined && by !== task.requester && by !== task.reviewerId && by !== AGING_ACTOR && !HARNESS_ACTORS.has(by)
        ? `Only ${task.requester}${task.reviewerId !== undefined ? ` or ${task.reviewerId}` : ""} can drop this task, so it has not moved. ` +
          `If you believe it should close, propose it with a reason — ${task.requester} has ${Math.round(CLOSE_PROPOSAL_MS / 3_600_000)} hours to object and silence closes it.`
        : undefined,
  },
  {
    // Somebody the task is not about cannot accept it: the one delivery gate every door reads (task-actors.ts).
    rule: "may-accept",
    says: "done is said by whoever may accept the task (mayDeliverOn)",
    refuses: ({ task, status, by, world }) => status === "done" && !mayDeliverOn(task, by, "accept", world.agents)
      ? `Only ${task.requester}${task.reviewerId !== undefined ? ` or ${task.reviewerId}` : ""} can accept this task, so it has not moved. Put what you found in a note instead — ` +
        `a verdict from somebody the work was not for is a remark.`
      : undefined,
  },
];

/**
 * The delivery record after a write that is not itself a delivery (INV-3282).
 *
 * What was delivered, by whom and when stays on the task for good. Its standing to end the work when its turn ends
 * (`deliveredTurn`) does not: it stands only until something is said, after it, of where the work stands or whose it is.
 * - A status is written, the same one included: blocked again with a new reason is a new statement, and so is a result
 *   sent back or work opened again. Done and dropped end the work themselves, and review keeps the turn it must not be
 *   ended under.
 * - The work is given to someone else. The turn that delivered it has lost the task (derived-execution.ts), and must
 *   not end it for its new owner; given back later, the old delivery does not stand again.
 * The recorded stop is current only until the next status write, as it was.
 */
function afterWrite(delivery: DeliveryRecord, status: TaskStatus | undefined, reassigned: boolean): DeliveryRecord {
  const { stopReason, deliveredTurn, ...kept } = delivery;
  const stands = !reassigned && (status === undefined || status === "done" || status === "dropped" || status === "review");
  return { ...kept, ...(status === undefined && stopReason !== undefined ? { stopReason } : {}), ...(stands && deliveredTurn !== undefined ? { deliveredTurn } : {}) };
}

function update(task: Task, changes: TaskUpdate, by: string, run: string | undefined, now: Date, world: TransitionWorld): Transition {
  let status = changes.status;
  for (const gate of status === undefined ? [] : STATUS_GATES) {
    const input: GateInput = { task, status: status!, changes, by, world };
    status = gate.becomes?.(input) ?? status;
    const reason = gate.refuses?.(input);
    if (reason !== undefined) return refuse(gate.rule, reason);
  }
  // A card has one holder from the moment it has one. Nobody asked for a card to change hands, every reader of "whose is
  // it" would have to know it could, and no status says a card was never started: one that is open now may have been
  // worked on. Someone else is given the work as a card of their own (INV-3290). A card nobody holds is taken as before.
  if (changes.assigneeId !== undefined && task.assigneeId !== undefined && (changes.assigneeId ?? undefined) !== task.assigneeId)
    return refuse("held", `${task.id} is ${task.assigneeId}'s and stays theirs. To have someone else do this work, end or drop it and create a task for them.`);
  const at = now.toISOString();
  const origin: TaskChangeOrigin = changes.origin ?? resolveOrigin(by, task.assigneeId, world.agents?.has(by) === true);
  if (origin === "agent" && changes.level !== undefined && changes.level > (task.level ?? 4))
    return refuse("scope", "Only a person may widen the task scope.");
  // A request put to one person is theirs to put off or to move on from (INV-3422): somebody else setting it aside, or taking the
  // card off "blocked", would take it off their list unseen. Ending it has its own gate above, and so has a review: who may
  // accept or send back is the reviewer's and the requester's, decided there.
  const waits = (changes.snoozeUntil || status !== undefined) && origin === "person" ? openWait(task, id => world.agents?.has(id) === true) : undefined;
  // A request waiting on a name no member holds is nobody's to answer, to put off or to move. It can be ended, by the operator's
  // page (INV-3434): otherwise nothing could take it off the lists, and it would stand there for ever.
  const nobodys = status === "dropped" && waits?.on !== undefined && HARNESS_ACTORS.has(by) && world.unowned?.(waits.on) === true;
  if (waits?.for === "blocked" && !nobodys && !answersWait(waits, by, world.sameActor))
    return refuse("wait-is-its-person's", `${task.id} waits on ${waits.on}: only they can answer it, put it off or move it. What you write on it stays on the work as a remark.`);
  const said = changes.note !== undefined && changes.note.trim() !== "";
  const change: NewTaskChange = {
    ...(changes.delivery ? { delivery: changes.delivery } : {}),
    at,
    by,
    origin,
    ...(status !== undefined ? { status } : {}),
    ...(changes.assigneeId !== undefined && changes.assigneeId !== null ? { assigneeId: changes.assigneeId } : {}),
    ...(said ? { note: changes.note!.trim().slice(0, NOTE_LIMIT) } : {}),
    // Options ride only on a blocked move with a note to answer: anywhere else they would be buttons under nothing.
    ...(status === "blocked" && changes.options !== undefined && changes.options.length > 0 && said
      ? { options: changes.options.map(option => option.trim().slice(0, 80)).filter(option => option !== "").slice(0, 6) }
      : {}),
    ...(changes.evidence !== undefined && changes.evidence.length > 0 ? { evidence: changes.evidence.map(line => line.trim().slice(0, 300)).filter(line => line !== "").slice(0, 6) } : {}),
    ...(status === "done" && changes.checked !== undefined && changes.checked.length > 0 ? { checked: changes.checked.map(line => line.slice(0, 120)).slice(0, 12) } : {}),
    ...(run !== undefined ? { run } : {}),
    ...(status === "done" && changes.closed !== undefined ? { closed: changes.closed } : {}),
    ...(changes.decide ? { decide: true as const } : {}),
    ...(changes.heard ? { heard: true as const } : {}),
    ...(changes.operator !== undefined && HARNESS_ACTORS.has(by) ? { operator: changes.operator } : {}),
    ...(changes.snoozeUntil ? { putOff: true as const } : {}),
  };
  if (change.note === undefined) {
    // A snooze or a waiting-on with nothing else said is still a decision about the work, and the history is where a
    // person looks to see who decided it (INV-532).
    if (changes.level !== undefined) change.note = `level L${task.level ?? "?"} → L${changes.level}, set by ${by}`;
    else if (changes.snoozeUntil !== undefined && changes.snoozeUntil !== null) change.note = `not now: look again after ${dueOf(changes.snoozeUntil) ?? changes.snoozeUntil}`;
    else if (changes.waitingOn !== undefined && changes.waitingOn !== null && changes.waitingOn.trim() !== "") change.note = `waiting on ${changes.waitingOn.trim().slice(0, 120)}`;
    else if (changes.offline) change.note = "Restricted to offline execution";
    else if (changes.blockedBy !== undefined) change.note = changes.blockedBy.length > 0 ? `waits on ${changes.blockedBy.join(", ")}` : "waits on nothing";
    if (change.note !== undefined && changes.origin === undefined) change.origin = "system";
  }
  const dated = (value: string | null | undefined): string | undefined | null => value === undefined ? null : value === null ? undefined : dueOf(value) ?? null; // null: leave it
  const due = dated(changes.due), snoozeUntil = dated(changes.snoozeUntil);
  const postponed = snoozesNudge(task, changes);
  const reassigned = changes.assigneeId !== undefined && (changes.assigneeId ?? undefined) !== task.assigneeId;
  const updated: Task = {
    ...task,
    // Notes can roll out of history. The recorded stop remains current only
    // until the next status write. Keep delivery identity for idempotency.
    ...(changes.delivery ? { delivery: changes.delivery } :
      task.delivery && (status !== undefined || reassigned) ? { delivery: afterWrite(task.delivery, status, reassigned) } : {}),
    ...(changes.title !== undefined && changes.title.trim() !== "" ? { title: changes.title.replace(/\s+/g, " ").trim().slice(0, 200) } : {}),
    ...(changes.description !== undefined ? { description: clampDescription(changes.description) } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(changes.assigneeId !== undefined ? { assigneeId: changes.assigneeId ?? undefined } : {}),
    ...(changes.reviewerId !== undefined ? { reviewerId: changes.reviewerId ?? undefined } : {}),
    ...(due !== null ? { due } : {}),
    ...(changes.level !== undefined ? { level: changes.level, levelBy: by } : {}), // INV-1650
    ...(changes.waitingOn !== undefined
      ? { waitingOn: changes.waitingOn === null || changes.waitingOn.trim() === "" ? undefined : changes.waitingOn.replace(/\s+/g, " ").trim().slice(0, 120) }
      : {}),
    ...(changes.blockedBy !== undefined ? { blockedBy: changes.blockedBy.length > 0 ? [...changes.blockedBy] : undefined } : {}),
    ...(snoozeUntil !== null ? { snoozeUntil } : {}),
    ...(changes.offline ? { offline: true as const } : {}),
    ...(changes.signOff !== undefined && (!task.signOff || origin === "person") ? { signOff: changes.signOff ? true as const : undefined } : {}),
    updatedAt: at,
    history: withChange(task.history, change, HISTORY_LIMIT),
  };
  // Movement by anyone but the ageing sweep answers the nudge: the count starts over — and so does the clock (INV-535).
  // Deleting the whole record let a person who typed "continue" on an overdue card be nudged again an hour later,
  // because the card was still overdue and nothing remembered that they had just answered. Putting a nudged task off
  // is not an answer to the nudge, so that alone leaves the count (INV-2870).
  if (by !== AGING_ACTOR && updated.aging !== undefined && !postponed) updated.aging = { nudges: 0, lastNudgedAt: at, reason: updated.aging.reason };
  // Any move by the requester while a close is proposed is their answer to it.
  if (updated.closeProposal !== undefined && by === task.requester) delete updated.closeProposal;
  // Stop scheduling in the same write as the accepted delivery. A handoff still leaves the task blocked.
  if (updated.pursuit && endsContinuation(task, changes, status)) updated.pursuit = { ...updated.pursuit, status: "complete" };
  // The requester clearing a goal is the goal ending; the pursuit record says so too.
  if (updated.pursuit !== undefined && status === "dropped" && by === task.requester) updated.pursuit = { ...updated.pursuit, status: "cleared", pausedReason: "person" };
  // A person ending a paused request ends its continuation with it: nothing is left for a later press to resume.
  else if (updated.pursuit !== undefined && personEndsPaused(task, status, by, world)) updated.pursuit = { ...updated.pursuit, status: "cleared", pausedReason: "person" };
  return { task: updated };
}

// ── pursuit: what a write to a goal does to its card ───────────────────────────────────────────────────────────────

interface PursuitWrite { task: Task; before: Pursuit | undefined; after: Pursuit; background: boolean }

/** What a rule does: refuse the write; keep the card's status and record the pursuit; or let the card follow the pursuit. */
export type PursuitVerdict = "refuses" | "keeps" | "follows";

/**
 * What a write to a pursuit does to the card, by where the goal and the card stand; the first row that matches decides.
 * `background` is a write by the host's own bookkeeping, a harness actor or an agent: not a person's word.
 */
export const PURSUIT_RULES: readonly { rule: string; says: string; verdict: PursuitVerdict; matches: (write: PursuitWrite) => boolean }[] = [
  {
    // Checked before bookkeeping: paused → paused leaves the status where it was, and the reason is the person's.
    rule: "a-persons-pause-keeps-its-reason",
    says: "a pause a person set keeps its reason until a person changes it",
    verdict: "refuses",
    matches: ({ before, after, background }) => before?.status === "paused" && before.pausedReason === "person" && after.status === "paused" && after.pausedReason !== "person" && background,
  },
  {
    // A cost line, a counter, a checklist item: the goal is where it was, so the card is too. This is what moved an
    // accepted goal from done back to review when its executor's turn ended late.
    rule: "bookkeeping-keeps-the-card",
    says: "a write that leaves the pursuit's status where it was never moves the card, whatever the card says",
    verdict: "keeps",
    matches: ({ before, after }) => before !== undefined && before.status === after.status,
  },
  {
    rule: "cleared-is-final",
    says: "a cleared goal takes no other status from anyone",
    verdict: "refuses",
    matches: ({ before }) => before?.status === "cleared",
  },
  {
    // The gate's claim reads "active", waits for the box, and writes "verifying" or "active" from what it read; the
    // person may have paused in between. Their pause is theirs to end.
    rule: "a-persons-pause-is-theirs",
    says: "a goal a person paused is set going again (active, verifying) only by a person",
    verdict: "refuses",
    matches: ({ before, after, background }) => before?.status === "paused" && before.pausedReason === "person" && (after.status === "active" || after.status === "verifying") && background,
  },
  {
    rule: "ended-card-records-the-clearing",
    says: "clearing the goal of a card that is done or dropped is recorded on the pursuit; the card stays as it ended",
    verdict: "keeps",
    matches: ({ task, after }) => ended(task.status) && after.status === "cleared",
  },
  {
    // A request that was answered and taken up again (long-request.ts): only the person's own word reopens what ended.
    rule: "answered-request-taken-up-again",
    says: "an answered request whose card ended, made active again on the person's own word, has its card follow (doing)",
    verdict: "follows",
    matches: ({ task, before, after, background }) => ended(task.status) && before?.completion === "answer" && before.status === "complete" && after.status === "active" && !background,
  },
  {
    rule: "ended-card-stays-ended",
    says: "no other pursuit status is written on a card that is done or dropped: a late pause, claim or verdict does not reopen it",
    verdict: "refuses",
    matches: ({ task }) => ended(task.status),
  },
  {
    // An answered request that parked itself on the person stays parked when its turn ends (74f1f8dd).
    rule: "blocked-survives-the-answer",
    says: "a blocked card stays blocked when its answered request completes",
    verdict: "keeps",
    matches: ({ task, after }) => task.status === "blocked" && after.completion === "answer" && after.status === "complete",
  },
  { rule: "card-follows-the-goal", says: "otherwise the card follows the pursuit (taskStatusFor)", verdict: "follows", matches: () => true },
];

function pursue(task: Task, move: Extract<TaskMove, { door: "pursuit" }>, by: string, now: Date, world: TransitionWorld): Transition {
  const before = task.pursuit ?? (ended(task.status) ? undefined : move.initial);
  if (before === undefined) return refuse("no-pursuit", `${task.id} has no goal to change.`);
  const after = move.change(before);
  const background = (move.origin ?? resolveOrigin(by, task.assigneeId, world.agents?.has(by) === true)) !== "person";
  const rule = PURSUIT_RULES.find(row => row.matches({ task, before: task.pursuit, after, background }))!;
  if (rule.verdict === "refuses") return refuse(rule.rule, `${task.id} is ${task.status} and its goal is ${before.status}; ${rule.says}. Nothing changed.`);
  const status = rule.verdict === "keeps" ? task.status : taskStatusFor(after);
  const at = now.toISOString();
  const line: NewTaskChange = { at, by, origin: "system", ...(status !== task.status ? { status } : {}), note: move.note.trim().slice(0, 500) };
  return { task: { ...task, pursuit: after, status, updatedAt: at, history: withChange(task.history, line, HISTORY_LIMIT) }, rule: rule.rule };
}

// ── recovery, the work root, withdrawal ────────────────────────────────────────────────────────────────────────────

/** Where a card stands for a recovery: a blocked card is either one whose turn failed or one that waits (on a person, a sign-in, other work). */
export type RecoveryCard = Exclude<TaskStatus, "blocked"> | "blocked, turn failed" | "blocked, waiting";
export const recoveryCard = (task: Task): RecoveryCard =>
  task.status !== "blocked" ? task.status : blockedFor(task) === "channel-failure" ? "blocked, turn failed" : "blocked, waiting";

/**
 * What a recovery attempt that starts running does to a card without a goal. Work that ended stays ended and a
 * delivered result stays delivered: redoing the request is not reopening the card. A card blocked because its turn
 * failed is what a recovery is for; one parked on a person still waits for their answer (INV-2851). A goal's card
 * follows its pursuit and work whose root was cancelled is not revived, whatever this says.
 */
export const RECOVERY_START: Record<RecoveryCard, TaskStatus> = {
  open: "doing",
  doing: "doing",
  "blocked, turn failed": "doing",
  "blocked, waiting": "blocked",
  review: "review",
  done: "done",
  dropped: "dropped",
};

const RECOVERY_NEXT: Record<TaskRecovery["status"], readonly TaskRecovery["status"][]> = { prepared: ["running", "failed"], running: ["completed", "failed"], completed: [], failed: [] };

function recover(task: Task, move: Extract<TaskMove, { door: "recovery" }>, by: string, now: Date): Transition {
  const current = task.recoveries?.find(item => item.operationId === move.operationId);
  if (current === undefined) return refuse("no-recovery", `${task.id} has no recovery ${move.operationId}.`);
  if (current.status === move.status) return refuse("recovery-unchanged", `Recovery attempt ${current.attempt} is already ${move.status}.`);
  if (!RECOVERY_NEXT[current.status].includes(move.status)) return refuse("recovery-order", `Recovery attempt ${current.attempt} is ${current.status}; it cannot become ${move.status}.`);
  const holds = move.status !== "running" || task.pursuit !== undefined || task.workRoot?.state.status === "cancelled";
  const status = holds ? task.status : RECOVERY_START[recoveryCard(task)];
  const at = now.toISOString();
  const line: NewTaskChange = { at, by, origin: "system", ...(status !== task.status ? { status } : {}), note: `recovery attempt ${current.attempt} ${move.status}` };
  const recoveries = task.recoveries!.map(item => item.operationId === move.operationId ? { ...current, status: move.status } : item);
  return { task: { ...task, status, recoveries, updatedAt: at, history: withChange(task.history, line, HISTORY_LIMIT) } };
}

/**
 * The board status a root's phase requires (docs/99 §4), by the card's status: a request that started is not "open",
 * and one a person stopped is not still on the board. What somebody said of the card — blocked, in review, done —
 * stands, and a goal's card follows its pursuit.
 */
export const ROOT_FOLLOWS: Partial<Record<TaskStatus, Record<string, TaskStatus>>> = {
  open: { cancelled: "dropped", running: "doing", waiting: "doing", interrupted: "doing" },
  doing: { cancelled: "dropped" },
};

function followRoot(task: Task, phase: string | undefined, by: string, now: Date, world: TransitionWorld): Transition {
  // An ordinary continuation belongs to its request. Save both in the same task snapshot.
  // Independent goals and a pause imposed by a person or a limit keep their own gate.
  const root = task.workRoot, p = task.pursuit;
  if (automaticAnswer(task) && p && root && p.workId === root.state.id && ownsRequest(task, root.state)) {
    const project = (status: Pursuit["status"], note: string, pausedReason?: Pursuit["pausedReason"]) => pursue(task, {
      door: "pursuit", note, change: current => ({
        ...current, status, pausedReason,
      }),
    }, by, now, world);
    if (p.status === "active" && phase === "waiting") {
      const wait = root.state.wait, policy = wait && WORK_WAITS[wait];
      if (policy && "pause" in policy) return project("paused", "request waiting: " + wait, policy.pause);
    }
    if (p.status === "paused" && p.pausedReason === "needs_person" && phase === "running")
      return project("active", "request taken up again");
    if (p.status === "active" && phase === "answered")
      return project("complete", "request answered");
  }
  const status = task.pursuit !== undefined || phase === undefined ? undefined : ROOT_FOLLOWS[task.status]?.[phase];
  if (status === undefined) return refuse("root-leaves-the-card", `${task.id} is ${task.status}; its work root being ${phase ?? "absent"} does not move it.`);
  const at = now.toISOString();
  const line: NewTaskChange = { at, by, origin: "system", status, note: status === "dropped" ? "stopped" : "started" };
  return { task: { ...task, status, updatedAt: at, history: withChange(task.history, line, HISTORY_LIMIT) } };
}

function release(task: Task, note: string, by: string, now: Date): Transition {
  if (task.status !== "open" && task.status !== "doing") return refuse("release-leaves-the-card", `${task.id} is ${task.status}; letting its plan go does not move it.`);
  const at = now.toISOString();
  return { task: { ...task, status: "done", updatedAt: at, history: withChange(task.history, { at, by, origin: "system", status: "done", note }, HISTORY_LIMIT) } };
}

/**
 * A person's stop (INV-1457): the mandate is withdrawn, which is final, and live work is dropped in the same write —
 * a goal too, with its pursuit cleared, so its loop has nothing left to hold. The line is the host's, on their behalf.
 */
function withdraw(task: Task, reason: string, by: string, now: Date): Transition {
  const withdrawn = applyWithdrawal(task, by, reason, now);
  if (withdrawn === undefined) return refuse("already-withdrawn", `${task.id} was already stopped.`);
  if (ended(task.status)) return { task: withdrawn };
  const at = now.toISOString();
  const line: NewTaskChange = { at, by: "host", origin: "system", status: "dropped", note: `stopped by ${by}: ${reason}`.slice(0, NOTE_LIMIT) };
  const pursuit: Pursuit | undefined = withdrawn.pursuit === undefined ? undefined : { ...withdrawn.pursuit, status: "cleared", pausedReason: "person" };
  return { task: { ...withdrawn, status: "dropped", ...(pursuit !== undefined ? { pursuit } : {}), updatedAt: at, history: withChange(task.history, line, HISTORY_LIMIT) } };
}

// ── the ageing sweep and close proposals ───────────────────────────────────────────────────────────────────────────

function nudge(task: Task, reason: "overdue" | "idle", now: Date): Transition {
  if (ended(task.status)) return refuse("ended", `${task.id} is already ${task.status}.`);
  if (task.aging !== undefined && now.getTime() - Date.parse(task.aging.lastNudgedAt) < TASK_NUDGE_GAP_MS) return refuse("one-nudge-per-gap", `${task.id} was nudged inside the gap.`);
  const at = now.toISOString(), nudges = (task.aging?.nudges ?? 0) + 1;
  const line: NewTaskChange = { at, by: AGING_ACTOR, origin: "system", note: `nudge ${nudges}/${TASK_NUDGES_BEFORE_ARCHIVE}: ${reason}` };
  return { task: { ...task, aging: { nudges, lastNudgedAt: at, reason }, history: withChange(task.history, line, HISTORY_LIMIT) } };
}

function proposeClose(task: Task, reason: string, by: string, now: Date): Transition {
  const id = task.id;
  if (ended(task.status)) return refuse("ended", `${id} is already ${task.status}.`);
  if (by === task.requester) return refuse("own-request", `${id} is your own request; drop it directly instead of proposing.`);
  // Only the one doing the work may propose that it stop (INV-531). The first version refused the requester and nobody
  // else, so any agent on the box could put a 48-hour clock on somebody else's task and close it by their silence.
  if (!HARNESS_ACTORS.has(by) && by !== task.assigneeId) {
    return refuse("assignee-proposes", `${id} is ${task.assigneeId === undefined ? "nobody's" : `${task.assigneeId}'s`} work; only whoever is doing it can propose closing it.`);
  }
  // And not before the requester has plausibly seen it. A card proposed for closing hours after it was asked for closes
  // on the silence of somebody who has not looked at the board yet, which is not the silence this rule was written about.
  const age = now.getTime() - Date.parse(task.createdAt);
  if (age < CLOSE_PROPOSAL_MIN_AGE_MS) return refuse("too-new", `${id} was only asked for ${describeAge(age)} ago; say what you found and let ${task.requester} answer before proposing to close it.`);
  const why = reason.trim().slice(0, 300);
  if (why === "") return refuse("needs-a-reason", "A close proposal needs a reason the requester can read.");
  const at = now.toISOString(), decideBy = new Date(now.getTime() + CLOSE_PROPOSAL_MS).toISOString();
  const line: NewTaskChange = { at, by, origin: "system", note: `proposed to close: ${why} (closes ${decideBy} unless ${task.requester} objects)` };
  const next: Task = { ...task, closeProposal: { by, at, reason: why, decideBy, saw: fingerprint(task) }, updatedAt: at, history: withChange(task.history, line, HISTORY_LIMIT) };
  delete next.aging;
  return { task: next };
}

function opposeClose(task: Task, note: string | undefined, by: string, now: Date, world: TransitionWorld): Transition {
  if (task.closeProposal === undefined) return refuse("no-proposal", `${task.id} has no close proposal to object to.`);
  if (by !== task.requester && !HARNESS_ACTORS.has(by) && by !== task.reviewerId) {
    return refuse("owner-objects", `Only ${task.requester}${task.reviewerId !== undefined ? ` or ${task.reviewerId}` : ""} can object to closing ${task.id}.`);
  }
  const at = now.toISOString(), said = note?.trim().slice(0, 300) ?? "";
  // Words written with the objection are whoever wrote them speaking (INV-2815): a person's answer the request that waits on
  // them, and reach the member. A bare press is the host recording a decision.
  const origin = said === "" ? "system" : resolveOrigin(by, task.assigneeId, world.agents?.has(by) === true);
  const line: NewTaskChange = { at, by, origin, note: `objected to closing${said !== "" ? `: ${said}` : ""}` };
  const next: Task = { ...task, updatedAt: at, history: withChange(task.history, line, HISTORY_LIMIT) };
  delete next.closeProposal;
  return { task: next };
}

/** How a lapsed close proposal ends: `rule` on the result says which. */
function closeLapsed(task: Task, now: Date, world: TransitionWorld): Transition {
  const proposal = task.closeProposal;
  if (proposal === undefined || ended(task.status) || Date.parse(proposal.decideBy) > now.getTime()) return refuse("no-lapsed-proposal", `${task.id} has no close proposal whose window passed.`);
  const at = now.toISOString();
  const without = (note: string): Task => {
    const next: Task = { ...task, updatedAt: at, history: withChange(task.history, { at, by: AGING_ACTOR, origin: "system", note }, HISTORY_LIMIT) };
    delete next.closeProposal;
    return next;
  };
  // The proposal was about the task as it stood. Anyone moving the due date, handing it to somebody else, or rewriting
  // what it is has answered it — by changing the question (INV-531).
  if (proposal.saw !== undefined && proposal.saw !== fingerprint(task)) return { task: without(`close proposal dropped: ${task.id} changed after ${proposal.by} proposed it`), rule: "task-changed-since" };
  // Silence is not the person's word on a goal (INV-768): the proposal expires, the goal stays, and the check-ins resume.
  if (task.goal !== undefined || task.pursuit !== undefined) {
    return { task: without(`close proposal by ${proposal.by} expired: a goal closes only on ${task.requester}'s word`), rule: "goal-needs-a-word" };
  }
  const note = `closed as ${proposal.by} proposed (${proposal.reason}); ${task.requester} did not object by ${proposal.decideBy}`;
  const dropped = update(task, { status: "dropped", note }, AGING_ACTOR, undefined, now, world);
  if ("refused" in dropped) return dropped;
  delete dropped.task.closeProposal;
  return { task: dropped.task, rule: "silence-closes" };
}

// ── the one function ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The next task for a move, or why it was not made. Pure: it saves nothing and tells nobody. Whatever the door, the
 * fields that say what the task's lines meant are brought up to the lines this move added (task-meaning.ts).
 */
export function transition(task: Task, move: TaskMove, by: string, now: Date, world: TransitionWorld = {}): Transition {
  const moved = through(task, move, by, now, world);
  if ("refused" in moved) return moved;
  const blocked = move.door === "update" && moved.task.status === "blocked" && move.changes.status === "blocked" ? move.changes.blockedFor : undefined;
  return { ...moved, task: keepMeaning(task, settle(task, moved.task), id => world.agents?.has(id) === true, blocked, world.sameActor) };
}

/** What a move that changed the status took off the card, kept on the line that moved it (INV-2851). */
export interface TaskCleared { waitingOn?: string; blockedBy?: string[]; snoozeUntil?: string; closeProposal?: Task["closeProposal"] }
const ENDING_CLEARS = ["waitingOn", "blockedBy", "snoozeUntil"] as const;

/**
 * Whatever the door, a move of the status answers a close proposal: it was about the card as it stood. A card that
 * ends (done, dropped) waits on nothing and is put off until nothing, so nobody is nudged or told about work that is
 * over. signOff stays: it is the person's condition on the work, read only while a result is in review, not a request
 * still pending. The line that moved the card keeps what was taken, so the history still says it.
 */
function settle(before: Task, after: Task): Task {
  if (after.status === before.status) return after;
  const proposal = after.closeProposal ?? before.closeProposal;
  const cleared: TaskCleared = { ...(proposal !== undefined ? { closeProposal: proposal } : {}) };
  for (const name of ended(after.status) ? ENDING_CLEARS : []) if (after[name] !== undefined) Object.assign(cleared, { [name]: after[name] });
  if (Object.keys(cleared).length === 0) return after;
  const next: Task = { ...after, history: after.history.map((line, index) => index === after.history.length - 1 ? { ...line, cleared } : line) };
  for (const name of Object.keys(cleared) as (keyof TaskCleared)[]) delete next[name];
  return next;
}

/** A line or a record added beside the status: the status and the goal are as they were, or it is refused. */
function record(task: Task, next: Task): Transition {
  if (next.status !== task.status || next.pursuit?.status !== task.pursuit?.status) return refuse("record-moves-nothing", `${task.id}: a line or a record does not move the status.`);
  return { task: next };
}

function through(task: Task, move: TaskMove, by: string, now: Date, world: TransitionWorld): Transition {
  switch (move.door) {
    case "record": return record(task, move.next);
    case "update": return update(task, move.changes, by, move.run, now, world);
    case "pursuit": return pursue(task, move, by, now, world);
    case "recovery": return recover(task, move, by, now);
    case "root": return followRoot(task, move.phase, by, now, world);
    case "release": return release(task, move.note, by, now);
    case "withdraw": return withdraw(task, move.reason, by, now);
    case "nudge": return nudge(task, move.reason, now);
    case "propose-close": return proposeClose(task, move.reason, by, now);
    case "oppose-close": return opposeClose(task, move.note, by, now, world);
    case "close-lapsed": return closeLapsed(task, now, world);
  }
}

// ── what each door does to every dimension ─────────────────────────────────────────────────────────────────────────

/** What rides with a task's status. */
export const DIMENSIONS = ["status", "pursuit", "waitingOn", "blockedBy", "snoozeUntil", "closeProposal", "aging", "recoveries", "delivery", "signOff", "flag", "mandate"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** `kept`: the door never changes it. `named`: only when the move names it, and it then survives every status, an ending included. Anything else is the rule, in words. */
type DimensionRule = "kept" | "named" | (string & {});

export interface DoorRules {
  /** The board methods and callers that come through this door. */
  writers: string;
  /** What it reads of the task before writing. */
  reads: string;
  /** Who may, and from which status to which. */
  gates: string;
  does: Record<Dimension, DimensionRule>;
}

const KEPT: Record<Dimension, DimensionRule> = { ...(Object.fromEntries(DIMENSIONS.map(name => [name, "kept"])) as Record<Dimension, DimensionRule>), flag: "kept; marked moved once the status moves" };
/** What every door that moves the status does beside it (`settle`): a close proposal lapses, and a card that ends waits on nothing. */
const ENDS = "kept; cleared when the card ends", LAPSES = "lapses when the status moves; otherwise kept";
const MOVES: Partial<Record<Dimension, DimensionRule>> = { waitingOn: ENDS, blockedBy: ENDS, snoozeUntil: ENDS, closeProposal: LAPSES };

export const DOORS: Record<Door, DoorRules> = {
  update: {
    writers: "TaskStore.update; through it turnFinished, deliveryCommand (submit, request_check, accept, handoff), age (archive), review-settle, the task tools and routes",
    reads: "status, pursuit, proposedBy, reviewerId, blockedBy, workRoot, temporary, aging, closeProposal",
    gates: "any status → any status; who and which status: STATUS_GATES, the first refusal wins. Whether the people a task is put to can reach its box is " +
      "checked before, at the web route (updateRefusal): it needs to look at the box, and transition is pure",
    does: {
      ...KEPT,
      status: "the status asked for, once every gate passes; a temporary card ended by whoever made it is dropped",
      pursuit: "cleared on requester drop; automatic continuation completed on submission or handoff; otherwise kept",
      waitingOn: "named; cleared when the card ends", blockedBy: "named; cleared when the card ends", snoozeUntil: "named; cleared when the card ends", delivery: "named",
      signOff: "named; kept when the card ends (a condition on the work, read only in review)",
      closeProposal: "cleared by any change its requester makes, and when anyone moves the status; otherwise kept",
      aging: "count and clock start over, unless the ageing sweep wrote it or the change only puts a nudged task off",
    },
  },
  pursuit: {
    writers: "TaskStore.setPursuit: goal loop, goal gate, /goal commands, the side door, long requests, work control, the Goal tool",
    reads: "status, pursuit (status, pausedReason, completion), assigneeId",
    gates: "PURSUIT_RULES, the first row that matches",
    does: { ...KEPT, ...MOVES, status: "kept or follows the pursuit, by PURSUIT_RULES", pursuit: "written, unless the write is refused" },
  },
  recovery: {
    writers: "TaskStore.setRecoveryStatus (/recover started and finished)",
    reads: "status, pursuit, workRoot, recoveries",
    gates: "prepared → running or failed; running → completed or failed. Running moves the card by RECOVERY_START; a goal's card and cancelled work stay",
    does: { ...KEPT, closeProposal: LAPSES, status: "RECOVERY_START when the attempt starts running; otherwise kept", recoveries: "the attempt's status" },
  },
  root: {
    writers: "followRoot (work-root-store.ts), on every write of a work root",
    reads: "status, pursuit",
    gates: "ROOT_FOLLOWS: open → doing when the root runs or waits, open or doing → dropped when it is cancelled; a goal's card and every other status stay",
    does: { ...KEPT, ...MOVES, status: "ROOT_FOLLOWS" },
  },
  release: {
    writers: "TaskWorkRoots.release (a stranded plan, at start)",
    reads: "status",
    gates: "open or doing → done; every other status stays",
    does: { ...KEPT, ...MOVES, status: "done from open or doing" },
  },
  withdraw: {
    writers: "TaskStore.withdraw (a person's stop from the chat or the work panel)",
    reads: "status, pursuit, mandate",
    gates: "once: a mandate already withdrawn refuses. Live work is dropped, a goal too",
    does: { ...KEPT, ...MOVES, status: "dropped when live; kept when ended", pursuit: "cleared when the card is dropped", mandate: "withdrawn" },
  },
  nudge: {
    writers: "TaskStore.recordNudge (a nudge that reached somebody)",
    reads: "status, aging",
    gates: "live tasks only; once per nudge gap",
    does: { ...KEPT, aging: "counted, clock set" },
  },
  "propose-close": {
    writers: "TaskStore.proposeClose",
    reads: "status, requester, assigneeId, createdAt",
    gates: "live tasks; the assignee or the harness, never the requester; not in the first day; with a reason",
    does: { ...KEPT, closeProposal: "written", aging: "cleared" },
  },
  "oppose-close": {
    writers: "TaskStore.opposeClose",
    reads: "closeProposal, requester, reviewerId",
    gates: "the requester, the reviewer or the harness",
    does: { ...KEPT, closeProposal: "cleared" },
  },
  record: {
    writers: `TaskStore: ${["commit", "revalidate", "prepareRecovery", "flag", "deliver", "recordReply"].join(", ")}`,
    reads: "status, pursuit",
    gates: "the status and the goal's status must be as they were",
    does: { ...KEPT, recoveries: "an attempt added by prepareRecovery", flag: "raised by flag", mandate: "marked stale or renewed by revalidate" },
  },
  "close-lapsed": {
    writers: "TaskStore.settleCloseProposals",
    reads: "status, closeProposal, goal, pursuit, and what the proposal saw",
    gates: "a live task whose proposal's window passed",
    does: {
      ...KEPT,
      ...MOVES,
      status: "dropped when nobody objected; kept when the task changed since or is a goal",
      closeProposal: "cleared",
    },
  },
};

/** Board methods that add a line or a record and leave the status alone: they come through the `record` door, so their lines are read for meaning like any other. */
export const NOTE_ONLY_WRITERS = ["commit", "revalidate (mandate stale or renewed)", "prepareRecovery (adds an attempt)", "flag (raises one)", "deliver", "recordReply"] as const;

/** The fields that say what a task's lines meant (task-meaning.ts): kept by `transition` for every door, each with the one legacy fallback an old record is read by. */
export const FIELDS: readonly { field: string; written: string; ends: string; legacy: string }[] = [
  { field: "closed", written: "a status move records whether it closed on delivery or lapsed", ends: "the next status move", legacy: "legacyClose" },
  {
    field: "wait", written: "the assignee moves the task to blocked or review: which line asked, whom it waits on, its note and options",
    ends: "replaced by the next ask; dropped when the task is handed to another assignee", legacy: "legacyWait",
  },
  { field: "wait.answer", written: "a later line read as an answer (accepted, returned, answered, dropped, closed, lapsed): by whom, which line, typed or pressed", ends: "the newest answer wins", legacy: "legacyWait" },
  { field: "wait.left", written: "the status moves after the ask", ends: "with the wait", legacy: "legacyWait" },
  { field: "choice", written: "a move to blocked that offers options, by whoever made it", ends: "the status moves, or a person answers", legacy: "legacyChoice" },
  { field: "blockedFor", written: "a move to blocked that names its reason (channel-failure, credentials)", ends: "the status next moves", legacy: "legacyBlockedFor" },
  { field: "flag.moved", written: "the status moves after the flag was raised", ends: "a new flag", legacy: "legacyFlagMoved" },
  { field: "actedAt", written: "any line that is the agent's or a person's, not the host's bookkeeping", ends: "never", legacy: "legacyActedAt" },
  { field: "putOffAt", written: "a person puts the task off (snoozeUntil)", ends: "read as past once actedAt is later", legacy: "legacyPutOff" },
  { field: "inReview", written: "the status moves into review; then decide, a check's verdict, a person's words and who wrote, from the lines after", ends: "replaced by the next delivery", legacy: "legacyReview" },
];

/** The rules as a person reads them: what the pull request shows, printed from what the code runs. */
export function transitionTable(): string {
  const lines: string[] = ["| Door | Writers | Reads | Gates |", "|---|---|---|---|"];
  for (const [door, rules] of Object.entries(DOORS)) lines.push(`| ${door} | ${rules.writers} | ${rules.reads} | ${rules.gates} |`);
  lines.push("", `| Door | ${DIMENSIONS.join(" | ")} |`, `|---|${DIMENSIONS.map(() => "---").join("|")}|`);
  for (const [door, rules] of Object.entries(DOORS)) lines.push(`| ${door} | ${DIMENSIONS.map(name => rules.does[name]).join(" | ")} |`);
  lines.push("", "| update gate, in order | Rule |", "|---|---|", ...STATUS_GATES.map(gate => `| ${gate.rule} | ${gate.says} |`));
  lines.push("", "| pursuit rule, first match | Card | Rule |", "|---|---|---|", ...PURSUIT_RULES.map(row => `| ${row.rule} | ${row.verdict} | ${row.says} |`));
  lines.push("", `| status | recovery starts | ${["running", "waiting", "interrupted", "cancelled"].map(phase => `root ${phase}`).join(" | ")} |`, "|---|---|---|---|---|---|");
  for (const card of Object.keys(RECOVERY_START) as RecoveryCard[]) {
    const status = card.split(",")[0] as TaskStatus, start = RECOVERY_START[card];
    const roots = ["running", "waiting", "interrupted", "cancelled"].map(phase => ROOT_FOLLOWS[status]?.[phase] ?? "stays");
    lines.push(`| ${card} | ${start === status ? "stays" : start} | ${roots.join(" | ")} |`);
  }
  lines.push("", "| Field | Written when | Ends | Legacy fallback (task-legacy.ts) |", "|---|---|---|---|", ...FIELDS.map(row => `| ${row.field} | ${row.written} | ${row.ends} | ${row.legacy} |`));
  lines.push("", `Through the record door (a line or a record, no status): ${NOTE_ONLY_WRITERS.join("; ")}.`);
  return lines.join("\n");
}
