/**
 * What a task's history lines meant, kept as fields (INV-2851).
 *
 * A task's history is its story for a person to read, cut to the newest thirty lines. Several readers used to work
 * meaning back out of it: "the member asked and nobody answered" from who wrote which line after which, "blocked by a
 * failed turn" from the last line's first word, "somebody looked since the date" from who wrote the newest line. A
 * supervisor's flag, a nudge or a note landing after the line that mattered changed the answer, and so did the line
 * scrolling out of the thirty.
 *
 * So the meaning is written down when the line is: `keepMeaning` runs inside `transition` for every door, reads the
 * lines that write added, and keeps the fields below on the task. Readers ask the functions here (`waitOf`,
 * `blockedFor`, `flagMoved`, `actedSince`, `reviewOf`) and never the history.
 *
 * A record written before the fields has no `kept` mark. Each reader then uses one legacy fallback (task-legacy.ts),
 * which is today's derivation from the history, kept apart so it can be deleted; the first write to such a record
 * copies what the fallbacks say into the fields and marks it kept.
 */
import { clipKeepingFiles } from "../channels/drop-files.ts";
import { BOOKKEEPERS } from "./task-actors.ts";
import { legacyActedAt, legacyBlockedFor, legacyChoice, legacyClose, legacyFlagMoved, legacyPutOff, legacyReview, legacyWait } from "./task-legacy.ts";
import type { Task, TaskChange } from "./tasks.ts";

/** How a wait ended: the result accepted, sent back, the request answered, the work dropped, or ended by the host with nobody's word. */
export const RECEIPT_KINDS = ["accepted", "returned", "answered", "dropped", "closed", "lapsed"] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

/** How a wait was answered: by whom, in which line, and whether they typed it in the conversation (`heard`) or said it on the card. */
/** Which turn was given a person's answer, and how that turn ended: written by the host at the turn's end (INV-3423). */
export interface AnswerTaken { turn: string; outcome: string; at: string }
/**
 * `taken`: the turn the answer was delivered into, and how that turn ended; written once. `since`: the newest later turn of
 * the same task that ended while the card still stood where the question put it — the same work going on. It is not said to
 * have been given the answer, only to belong to the task; the first turn's ending is never written over.
 */
export interface WaitAnswer { id: string; what: ReceiptKind; by: string; at: string; text?: string; heard?: true; taken?: AnswerTaken; since?: AnswerTaken }

/**
 * Whose move an answered request is. `given`: the person has said their word and no turn of the member has ended on it yet,
 * so it is the member's. `taken`: a turn that was given the answer has ended, and the answer no longer says whose move it is:
 * the request says why it stopped, or nothing is moving (`answeredAndRun`). Undefined: no person's answer stands on the wait.
 */
/**
 * Blocked on a question that was answered, where a turn given the answer ran to its own end and left the card as it was (INV-3423).
 * Nothing is asked of the person and nothing runs. The host does not unblock it: the member may still lack what it asked for.
 */
export const answeredAndRun = (task: Pick<Task, "status" | "wait"> | undefined): boolean =>
  task?.status === "blocked" && task.wait?.for === "blocked" && task.wait.left === undefined && (task.wait.answer?.since ?? task.wait.answer?.taken)?.outcome === "completed";

export function answerStands(task: Asked, isAgent: (id: string) => boolean = () => false): "given" | "taken" | undefined {
  const answer = waitOf(task, isAgent)?.answer;
  return answer === undefined ? undefined : answer.taken === undefined ? "given" : "taken";
}

/**
 * The wait a member last put before a person: its newest move of its task to blocked (it asks for words) or to review
 * (it delivers a result for a look). It stays on the task until the member asks again, so the answer stays readable
 * after the work has moved on.
 */
export interface TaskWait {
  /** The id of the history line that asked: which ask this is. */
  id: string;
  at: string;
  /** Who asked: the assignee at the time. */
  by: string;
  for: "blocked" | "review";
  /** Whom it waits on: the person whose work it is, else the person who asked for the task; absent when an agent asked for it. */
  on?: string;
  note?: string;
  options?: string[];
  /** Set once the status moved after the ask: the card is no longer where the ask put it. */
  left?: string;
  /** The newest answer; absent while nobody has answered. */
  answer?: WaitAnswer;
}

/** Why a task is blocked, when the host itself acts on the reason: a turn that failed, which the next turn's end may close; credentials the vault lacks. */
export type BlockedFor = "channel-failure" | "credentials";

/** A result's time in review: since when, and what was said of it since it was delivered. */
export interface TaskReview {
  at: string;
  /** A check could not settle it and said a person decides. */
  decide?: true;
  /** A result check gave a verdict that moved or confirmed the status. */
  verdict?: true;
  /** A person wrote on the result. */
  personWrote?: true;
  /** Who has written a line since it was delivered. */
  spoke?: string[];
}

/** The answers a block offers, while they stand: from a move to blocked that carried options, by whoever made it, until the status moves or a person answers. */
export interface TaskChoice { id: string; note?: string; options: string[] }

/** The fields kept on a task; `kept` marks a record whose fields are written by `transition`. */
export interface TaskMeaning {
  kept?: 1;
  closed?: TaskChange["closed"] | null;
  wait?: TaskWait;
  choice?: TaskChoice;
  blockedFor?: BlockedFor;
  /** When its member or a person last acted on it: the newest line that is not the host's bookkeeping. */
  actedAt?: string;
  /** When a person last put it off. */
  putOffAt?: string;
  inReview?: TaskReview;
}

/** Whom a request waits on (INV-2329/2340): the person whose work it is, else the person who asked; undefined when an agent asked. */
export const waitsOn = (task: Partial<Pick<Task, "workRoot" | "requester">>, isAgent: (id: string) => boolean): string | undefined =>
  task.workRoot?.state.principal ?? (task.requester === undefined || isAgent(task.requester) ? undefined : task.requester);

/** Whether the roster id a record kept is the writer's: both are roster ids, and the host adds only what the roster records about ids (a merge, a one-person installation; turn-principal.ts `recordIsFor`). No sign-in is looked up. */
export type SameActor = (kept: string, by: string) => boolean;
const SAME_ID: SameActor = (kept, by) => kept === by;

/**
 * Whether `by` is whom the wait is on (INV-3422). A request put to one person is theirs to answer and theirs to put off: somebody
 * else who can open the conversation may write on the work, and what they write is a remark. A wait that names nobody keeps the
 * reading it had, and is not any one person's.
 */
export const answersWait = (wait: Pick<TaskWait, "on"> | undefined, by: string, same: SameActor = SAME_ID): boolean => wait?.on === undefined || same(wait.on, by);

/** A line read as an answer to a wait, or undefined when it is not one. */
export function answerIn(change: TaskChange, waited: string | undefined, task: Pick<Task, "assigneeId">, isAgent: (id: string) => boolean): ReceiptKind | undefined {
  if (change.closed !== undefined) return change.closed === "lapsed" ? "lapsed" : "closed";
  if (change.origin !== undefined && change.origin !== "person") return undefined;
  if (change.by === task.assigneeId || BOOKKEEPERS.has(change.by) || isAgent(change.by) || change.putOff) return undefined; // put off: not an answer
  if (change.status === "done") return "accepted";
  if (change.status === "dropped") return "dropped";
  if ((change.status === "doing" || change.status === "open") && waited === "review") return "returned";
  return change.status === undefined && (change.note ?? "").trim() !== "" ? "answered" : undefined;
}

/** The answer a line is, as the wait keeps it. */
export function answerFrom(change: TaskChange, what: ReceiptKind): WaitAnswer {
  const said = what === "closed" || what === "lapsed" ? "" : (change.note ?? "").trim();
  return { id: lineId(change), what, by: change.by, at: change.at, ...(said !== "" ? { text: clipKeepingFiles(said, 600) } : {}), ...(change.heard ? { heard: true as const } : {}) };
}

/** A line's id; a line from before ids is known by when it was written. */
export const lineId = (change: Pick<TaskChange, "id" | "at">): string => change.id ?? `at:${change.at}`;

const isAsk = (change: TaskChange, assigneeId: string | undefined): boolean => change.by === assigneeId && (change.status === "blocked" || change.status === "review");

/** The fields of a record from before they were kept, as the legacy fallbacks read them. */
function backfilled(task: Task, isAgent: (id: string) => boolean): Task {
  const wait = legacyWait(task, isAgent), blocked = legacyBlockedFor(task), acted = legacyActedAt(task), review = legacyReview(task, isAgent), choice = legacyChoice(task);
  const flag = task.flag !== undefined && legacyFlagMoved(task) ? { ...task.flag, moved: task.updatedAt } : task.flag;
  return {
    ...task, kept: 1,
    ...(wait !== undefined ? { wait } : {}), ...(choice !== undefined ? { choice } : {}), ...(blocked !== undefined ? { blockedFor: blocked } : {}), ...(acted !== undefined ? { actedAt: acted } : {}),
    ...(legacyPutOff(task) ? { putOffAt: task.updatedAt } : {}), ...(review !== undefined ? { inReview: review } : {}), ...(flag !== undefined ? { flag } : {}),
  };
}

/** What one new line does to the fields. `blocked` is the reason the move itself named, when it moved the task to blocked. */
function noted(task: Task, was: Task, line: TaskChange, blocked: BlockedFor | undefined, isAgent: (id: string) => boolean, same: SameActor): Task {
  const next: Task = { ...task };
  // Words written on a request that waits on somebody else are a remark: they answer nothing and take no offered answer away.
  const remark = (wait: TaskWait | undefined, what: ReceiptKind | undefined): boolean => what === "answered" && !answersWait(wait, line.by, same);
  // The wait: the member asks, somebody answers, the card moves on.
  if (was.assigneeId !== task.assigneeId) delete next.wait; // handed to somebody else: what the previous member asked is not this one's wait
  if (isAsk(line, task.assigneeId)) {
    const on = waitsOn(task, isAgent);
    next.wait = {
      id: lineId(line), at: line.at, by: line.by, for: line.status as "blocked" | "review", ...(on !== undefined ? { on } : {}),
      ...(line.note !== undefined ? { note: line.note } : {}), ...(line.options !== undefined && line.options.length > 0 ? { options: [...line.options] } : {}),
    };
  } else if (next.wait !== undefined) {
    // An ending with nobody's word (closed, lapsed) is the card's own fact (`closed`, its line): it does not write over what a
    // person said, or which turn was given it (INV-3423). With no answer standing, it is how the wait ended, as before.
    const standing = next.wait.answer, wordless = (kind: ReceiptKind | undefined) => kind === "closed" || kind === "lapsed";
    const found = answerIn(line, next.wait.for, task, isAgent), read = wordless(found) && standing !== undefined && !wordless(standing.what) ? undefined : found;
    const what = remark(next.wait, read) ? undefined : read;
    next.wait = { ...next.wait, ...(what !== undefined ? { answer: answerFrom(line, what) } : {}), ...(line.status !== undefined && next.wait.left === undefined ? { left: line.at } : {}) };
  }
  // The answers a block offers stand until the status moves or a person answers; lines that are neither leave them.
  if (line.status === "blocked" && line.options !== undefined && line.options.length > 0) next.choice = { id: lineId(line), ...(line.note !== undefined ? { note: line.note } : {}), options: [...line.options] };
  else if (line.status !== undefined) delete next.choice;
  else { const read = answerIn(line, "blocked", task, isAgent); if (read !== undefined && !remark(next.wait?.id === next.choice?.id ? next.wait : undefined, read)) delete next.choice; }
  if (line.status !== undefined) {
    next.closed = line.closed ?? null;
    // Why it is blocked holds for the move that said so, and a flag holds until the status next moves.
    if (line.status === "blocked" && blocked !== undefined) next.blockedFor = blocked; else delete next.blockedFor;
    if (next.flag !== undefined && next.flag.moved === undefined && line.at > next.flag.at) next.flag = { ...next.flag, moved: line.at };
  }
  if (line.origin !== "system") next.actedAt = line.at;
  if (line.putOff) next.putOffAt = line.at;
  // The result in review: delivered by a move into review, then whatever is said of it.
  if (line.status === "review" && was.status !== "review") next.inReview = { at: line.at, ...(line.decide ? { decide: true as const } : {}) };
  else if (next.inReview !== undefined) {
    const review = next.inReview, spoke = review.spoke?.includes(line.by) ? review.spoke : [...(review.spoke ?? []), line.by].slice(-12);
    next.inReview = {
      ...review, spoke,
      ...(line.decide ? { decide: true as const } : {}), ...(line.by === "review-guard" && line.status !== undefined ? { verdict: true as const } : {}),
      ...(line.note !== undefined && line.origin === "person" ? { personWrote: true as const } : {}),
    };
  }
  return next;
}

/**
 * The task after a write, with its fields brought up to the lines that write added. `before` is the task as it stood;
 * a record from before the fields is first given what its history says. A write that added no line changes no field.
 */
export function keepMeaning(before: Task, after: Task, isAgent: (id: string) => boolean, blocked?: BlockedFor, same: SameActor = SAME_ID): Task {
  const base = before.kept === 1 ? before : backfilled(before, isAgent);
  const known = new Set(before.history.map(lineId));
  const fresh = after.history.filter(line => !known.has(lineId(line)));
  // The writer built `after` from `before`, so the fields it carries are the old ones: take them from `base`, then read the new lines.
  let next: Task = { ...after, kept: 1 };
  for (const name of ["wait", "choice", "blockedFor", "actedAt", "putOffAt", "inReview"] as const) { if (base[name] === undefined) delete next[name]; else Object.assign(next, { [name]: base[name] }); }
  if (after.flag !== undefined && base.flag !== undefined && after.flag.at === base.flag.at) next.flag = base.flag;
  let was = base;
  for (const line of fresh) { next = noted(next, was, line, blocked, isAgent, same); was = { ...was, status: line.status ?? was.status, assigneeId: next.assigneeId }; }
  return next;
}

// ── what readers ask ───────────────────────────────────────────────────────────────────────────────────────────────

type Kept = Pick<Task, "kept" | "history" | "assigneeId">;
/** What a reader of the wait hands over: the field, and what its legacy fallback reads. */
export type Asked = Kept & Pick<Task, "wait"> & Partial<Pick<Task, "workRoot" | "requester">>;

/** How the current status was reached, if it was closed without a person's acceptance. */
export const closeOf = (task: Pick<Task, "closed" | "history">): TaskChange["closed"] =>
  task.closed === undefined ? legacyClose(task) : task.closed ?? undefined;

/** The wait the member last put before a person, answered or not; undefined when it never asked. */
export function waitOf(task: Asked, isAgent: (id: string) => boolean = () => false): TaskWait | undefined {
  if (task.kept !== 1) return legacyWait(task, isAgent);
  const wait = task.wait, answer = wait?.answer;
  // The board judged the answer with the agents it knew when the line was written; a reader that knows an agent it did not is not told an agent's remark is a person's word.
  if (wait === undefined || answer === undefined || answer.what === "closed" || answer.what === "lapsed" || !isAgent(answer.by)) return wait;
  const { answer: _remark, ...unanswered } = wait;
  return unanswered;
}

/** The answers the block offers, while they stand; undefined when the task is not blocked or offered none. */
export function choiceOf(task: Kept & Pick<Task, "status" | "choice">): TaskChoice | undefined {
  if (task.status !== "blocked") return undefined;
  const choice = task.kept === 1 ? task.choice : legacyChoice(task);
  // Old handoffs always synthesized these options. Preserve their record, retire only the host-generated control.
  if (choice && task.history.some(line => lineId(line) === choice.id && line.delivery?.action === "handoff") &&
      (choice.note?.endsWith("没做完就停下了。继续、改计划，还是停下？") ||
       choice.note?.endsWith("It stopped before finishing. Continue, change the plan, or stop?"))) return undefined;
  return choice;
}

/** The wait while it stands: the card is where the ask put it and nobody has answered. */
export function openWait(task: Asked & Pick<Task, "status">, isAgent: (id: string) => boolean = () => false): TaskWait | undefined {
  const wait = waitOf(task, isAgent);
  return wait !== undefined && wait.left === undefined && wait.answer === undefined && wait.for === task.status ? wait : undefined;
}

/** Why the task is blocked, when the host acts on the reason; undefined for a task that is not blocked or is blocked on a person's word. */
export function blockedFor(task: Kept & Pick<Task, "status" | "blockedFor" | "waitingOn">): BlockedFor | undefined {
  if (task.status !== "blocked") return undefined;
  return task.kept === 1 ? task.blockedFor : legacyBlockedFor(task);
}

/** Whether the status has moved since the task's flag was raised. */
export function flagMoved(task: Kept & Pick<Task, "flag">): boolean {
  return task.flag !== undefined && (task.kept === 1 ? task.flag.moved !== undefined : legacyFlagMoved(task));
}

/** Whether its member or a person acted on the task after this instant. */
export function actedSince(task: Kept & Pick<Task, "actedAt">, instant: string): boolean {
  const acted = task.kept === 1 ? task.actedAt : legacyActedAt(task);
  return acted !== undefined && Date.parse(acted) > Date.parse(instant);
}

/** Whether the last thing its member or a person did to the task was to put it off. */
export function putOffLast(task: Kept & Pick<Task, "putOffAt" | "actedAt" | "updatedAt">): boolean {
  if (task.kept !== 1) return legacyPutOff(task);
  return task.putOffAt !== undefined && !(task.actedAt !== undefined && task.actedAt > task.putOffAt);
}

/** The result's time in review and what was said of it since; undefined when no delivery is remembered. */
export function reviewOf(task: Kept & Pick<Task, "inReview">, isAgent: (id: string) => boolean = () => false): TaskReview | undefined {
  return task.kept === 1 ? task.inReview : legacyReview(task, isAgent);
}
