/**
 * When a delivered result needs a person's word, and when it does not (INV-1904).
 *
 * On 2026-11-17 a card asked Chris to Accept or Request changes on an answer given in a Feishu
 * chat 27 days earlier. Nothing waited on it and there was no file to look at: the answer had
 * been read in the chat the day it was given. Every request a person made ended in review, and
 * review waited for the person, so every finished request became one more button to press. The
 * products this is measured against have no such step: the reply is the result, and "that is
 * wrong" in the conversation is how a person sends it back.
 *
 * So a person's request ends when its result is delivered, unless the work was set up to be
 * accepted — the rows of `signOffReasons` (docs/121 §5). Whether the agent ended its turn or called
 * `submit` makes no difference, and neither does a file handed over: a file is worth a look, listed
 * and openable, not a sign-off. Work handed back unfinished is not a result at all; it asks the
 * person what next (task-delivery.ts). A result nobody answered for a week ends too, unless other
 * work waits on it. Neither ending is an acceptance: the change says `closed`, which nothing counts
 * as accepted work (docs/75), and the history says a person never looked. Silence is still never
 * consent (INV-532); it is the end of asking.
 */
import { pursuitControlsCard } from "./goal-mode.ts";
import { envNumber } from "../config.ts";
import { BOOKKEEPERS, SETTLE_ACTOR } from "./task-actors.ts";
import { dependencyView } from "./task-deps.ts";
import { reviewOf } from "./task-meaning.ts";
import type { Task, TaskStore } from "./tasks.ts";

/** Why a task is not closed by its turn ending, or undefined for the one-shot ask that is (INV-817): a due date, a wait or acceptance criteria mean a check was promised. */
export function heldForReview(task: Pick<Task, "due" | "waitingOn" | "contract" | "signOff">): string | undefined {
  if (task.contract?.acceptance !== undefined) return "it has acceptance criteria"; if (task.signOff === true) return "the person asked to see it first"; // INV-1904
  if (task.due !== undefined) return `it is due ${task.due}`;
  if (task.waitingOn !== undefined) return `it is waiting on ${task.waitingOn}`;
  return undefined;
}

/** The harness actor that ends a review nobody needs to answer. */
export { BOOKKEEPERS, SETTLE_ACTOR };
/** A review unanswered this long ends, unless other work waits on it. */
export const REVIEW_LAPSE_MS = envNumber("AGENTBOX_REVIEW_LAPSE_DAYS", 7) * 86_400_000;

/**
 * Why a person's word matters here — only where the work was set up to be accepted (docs/121 §5):
 * - `blocks`: live work waits on this result, and would start on something nobody looked at;
 * - `asked`: the person asked to see the result before it counts (`Task.signOff`), wrote acceptance criteria, or is named to review it;
 * - `undecided`: a check could not settle work set up to be accepted, and said a person decides. On other work the check's words are worth a look, not a sign-off.
 */
export type SignOff = "blocks" | "asked" | "undecided";

/** The board as the rule reads it: a lookup and the whole list (task-deps.ts owns what waits on what). */
type Board = { get(id: string): Task | undefined; list(): Task[] };
const blocksAny = (task: Task, board: Board): boolean => (dependencyView(task, board).blocks ?? []).length > 0;

/** What the page shows beside a result: why it waits for the person, only while it does. */
export function signOffView(task: Task, board: Board, isAgent: (id: string) => boolean, checks?: ChecksRecord): SignOff[] { return task.status === "review" ? signOffReasons(task, board, isAgent, checks) : []; }

/** Every reason a person's word is needed on this result; empty when none is. */
export function signOffReasons(task: Task, board: Board, isAgent: (id: string) => boolean, checks?: ChecksRecord): SignOff[] {
  const reasons: SignOff[] = [];
  if (blocksAny(task, board)) reasons.push("blocks");
  if (task.signOff === true || task.contract?.acceptance !== undefined || task.reviewerId !== undefined && !isAgent(task.reviewerId)) reasons.push("asked");
  if (reasons.length === 0) return reasons; // not set up to be accepted: delivery ends it
  // A check said a person decides, or ran on this evidence and never moved it: exhausted, interrupted, cut short — no verdict either way.
  // What was said of the result since it was delivered is kept on the task (`inReview`, task-meaning.ts), not read back from its lines.
  const review = reviewOf(task, isAgent);
  if (review?.decide === true || checks?.checked(task) === true && review?.verdict !== true) reasons.push("undecided");
  return reasons;
}

export interface SettleWorld {
  board: Board;
  /** Whether an id is an agent: what an agent asked for can be answered for elsewhere (`answeredElsewhere`). */
  isAgent: (id: string) => boolean;
  /** A check of this result is about to run (its listener has it): it speaks first. */
  checking: (task: Task) => boolean;
  /** The result checks: one running speaks first; one that ran on this evidence and moved nothing gave no verdict. */
  checks?: ChecksRecord;
}
/** What the rule reads of the result checks (result-check-policy.ts). `authorized`: a person allowed a check for this goal, so one can run. */
export interface ChecksRecord { running(task: Task): boolean; checked(task: Task): boolean; authorized?(task: Task): boolean }

/**
 * Work an agent asked for that something other than this rule answers for (INV-2941): a reviewer is named on it, a
 * person authorized a check for its goal (the check record settles it, review-dispatch.ts), or a person has written on
 * the result since it was delivered, which makes it theirs to close. Everything else an agent asked for, of itself or
 * of a teammate, ends as a person's request does. It used to be left out whole, and with no check authorized nothing
 * ever settled it: no check would run, nobody was named, and it asked whoever opened the page to confirm it, for ever.
 */
function answeredElsewhere(task: Task, world: SettleWorld): boolean {
  if (!world.isAgent(task.requester)) return false;
  return task.reviewerId !== undefined || world.checks?.authorized?.(task) === true || reviewOf(task, world.isAgent)?.personWrote === true;
}

/** Work this rule never ends: a goal closes by the person's word (INV-768), a proposal is not work yet. */
function outOfScope(task: Task, world: SettleWorld): boolean {
  if (task.status !== "review" || pursuitControlsCard(task.pursuit) || task.goal !== undefined || task.proposedBy !== undefined) return true;
  return answeredElsewhere(task, world) || world.checking(task) || world.checks?.running(task) === true;
}

/** A named agent reviewer that has not yet spoken on this delivery: its verdict comes before anything ends the work. */
function reviewerToCome(task: Task, isAgent: (id: string) => boolean): boolean {
  const reviewer = task.reviewerId;
  const review = reviewOf(task, isAgent);
  return reviewer !== undefined && isAgent(reviewer) && review?.spoke?.includes(reviewer) !== true && review?.verdict !== true;
}

/** Handed back unfinished and never submitted: not a delivery. Today that asks the person what next (task-delivery.ts); a review left by an older hand-back waits, and lapses. */
const unfinished = (task: Task): boolean => task.delivery?.action === "handoff" && task.delivery.submitted !== true;

/** The note that ends a delivered result nobody needs to answer, or undefined when it waits for a person. */
export function deliveredClose(task: Task, world: SettleWorld): string | undefined {
  if (outOfScope(task, world) || unfinished(task) || reviewerToCome(task, world.isAgent) || signOffReasons(task, world.board, world.isAgent, world.checks).length > 0) return undefined;
  return "ended on delivery: nothing waits on it and nobody asked to see it first. Not accepted by a person — if it is wrong, say so and it reopens.";
}

/** When the result went into review. */
export function inReviewSince(task: Pick<Task, "history" | "createdAt" | "kept" | "inReview" | "assigneeId">): number {
  return Date.parse(reviewOf(task)?.at ?? task.createdAt);
}

/** The note that ends a review nobody answered in time, or undefined while it should still ask. */
export function lapsedClose(task: Task, world: SettleWorld, now: Date): string | undefined {
  if (outOfScope(task, world) || blocksAny(task, world.board)) return undefined;
  if (task.snoozeUntil !== undefined && Date.parse(task.snoozeUntil) > now.getTime()) return undefined;
  const days = Math.floor((now.getTime() - inReviewSince(task)) / 86_400_000);
  if (now.getTime() - inReviewSince(task) < REVIEW_LAPSE_MS) return undefined;
  return `ended unreviewed: waited ${days} days for a look and nothing depends on it. Not accepted by a person — reopen it if it still matters.`;
}

/** Ends a delivered result nobody needs to answer; called a tick after each move into review, once the check listener has spoken. */
export function settleDelivered(board: TaskStore, id: string, world: SettleWorld): void {
  const task = board.get(id), note = task && deliveredClose(task, world);
  if (note) board.update(id, { status: "done", note, closed: "delivery" }, SETTLE_ACTOR);
}

/**
 * When a delivered result is ended: a tick after it goes into review, unless the turn that delivered it is still
 * running, and then as that turn ends (INV-3276).
 *
 * Ending the task ends the authority its turn runs under. Done a tick after the submission, that cut the turn while
 * the model was still writing its closing reply, and the reply was lost. The turn's own end is when a delivery is
 * over, so that is when it is settled; nothing has to work out afterwards why the turn lost its authority.
 * What waits here is lost with the process: the board's sweep (`settleReviews`, at start and hourly) ends it then.
 */
export class DeliverySettling {
  private readonly waiting = new Map<string, Set<string>>();
  /** The turns in flight, as the bus told them: started and not yet ended, in whichever conversation. */
  private readonly open = new Set<string>();
  constructor(private readonly board: TaskStore, private readonly world: () => SettleWorld) {}

  turnStarted(turnId: string): void { this.open.add(turnId); }

  /** A task changed: one that is now in review is settled now, or when its own turn ends. */
  changed(task: Task): void {
    if (task.status !== "review") return;
    const turn = task.delivery?.deliveredTurn;
    if (turn !== undefined && this.open.has(turn)) {
      const ids = this.waiting.get(turn) ?? new Set<string>();
      ids.add(task.id); this.waiting.set(turn, ids);
      return;
    }
    setImmediate(() => settleDelivered(this.board, task.id, this.world()));
  }

  /** A turn ended, however it did: what it delivered is settled by the same rule as any other. */
  turnEnded(turnId: string): void {
    this.open.delete(turnId);
    const ids = this.waiting.get(turnId);
    if (ids === undefined) return;
    this.waiting.delete(turnId);
    for (const id of ids) settleDelivered(this.board, id, this.world());
  }
}

/**
 * The sweep: every review that should not be waiting ends — delivered results nobody needs to answer
 * (those from before this rule, which never moved since), and reviews nobody answered in time.
 * One line per ended task, for the sweep's log.
 */
export function settleReviews(board: TaskStore, world: SettleWorld, now: Date): string[] {
  return board.list().flatMap(task => {
    const delivered = deliveredClose(task, world), note = delivered ?? lapsedClose(task, world, now);
    if (!note || board.update(task.id, { status: "done", note, closed: delivered ? "delivery" : "lapsed" }, SETTLE_ACTOR, undefined, now)?.coerced !== undefined) return [];
    return [`${task.id} "${task.title}" ${note}`];
  });
}
