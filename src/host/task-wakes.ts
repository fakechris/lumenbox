/**
 * A task's date wakes the agent it is assigned to (INV-2652).
 *
 * A due date and a snooze used to reach only the requester: the ageing sweep asks a person "close,
 * downgrade or continue?" (task-aging-sweep.ts), and the agent holding the task heard nothing. So a
 * card saying "waiting on the supplier, due Friday" was a promise to look again on Friday that nothing
 * kept. Now the date is a wake source: when it comes, the assignee is
 * told once, in the task's conversation, through the same durable record a reminder uses — written to
 * the pending-work ledger first, delivered by `Effects.deliverDue`, kept across a restart, and held in
 * the inbox while the agent is paused, so it arrives when the agent is resumed and not before.
 *
 * And a task that waits on something outside must say when to look again: `waiting_on` with no date
 * ahead is refused at the tool, because "waiting" with nobody due to look is how work goes quiet for
 * good — two nudges to the requester, then silence.
 *
 * Not every date is the agent's. A request the agent put in front of a person, still unanswered, is the person's move,
 * and so is its date (`dateWakesAssignee`): the ageing sweep and the returning card tell them.
 *
 * Once per date. Which date each task was last woken for is kept beside the board, so a restart does
 * not wake everybody again; moving the date arms it again.
 */

import { existsSync, readFileSync } from "node:fs";
import { writeSnapshot } from "../snapshot-file.ts";
import type { WorkAttention, WorkStamp } from "../agents/work-attention.ts";
import type { PendingWork } from "./pending-work.ts";
import { awaitsPerson, workOf } from "./person-word.ts";
import { actedSince } from "./task-meaning.ts";
import type { Task, TaskStore } from "./tasks.ts";

type Dated = Task;

/** Statuses in which the assignee may be the one who has to move. A task in review is waiting on somebody else's word. */
const ASSIGNEE_MOVES = new Set(["open", "doing", "blocked"]);

/**
 * Whether a date on this task is the assignee's to be woken for. Not when the task is a request in front of a person
 * with no answer yet — unless it names something outside it waits on, which is the agent's to go and look at. A person
 * who answers "remind me later" on a request has put off their own move: when that time comes the card comes back to
 * them, and waking the agent then had it ask the same thing a second time (the page walk's "Remind me later" step
 * caught it, once the minute's tick fell after the snooze).
 */
export function dateWakesAssignee(task: Pick<Task, "status" | "assigneeId" | "waitingOn" | "history" | "title" | "kept" | "wait">, isAgent: (id: string) => boolean = () => false): boolean {
  if (task.assigneeId === undefined || !ASSIGNEE_MOVES.has(task.status)) return false;
  return task.waitingOn !== undefined || !awaitsPerson(task, isAgent);
}

const ahead = (value: string | null | undefined, now: number): boolean => typeof value === "string" && Date.parse(value) > now;

/**
 * Why a `waiting_on` may not be set, in words the agent can act on, or undefined when it may: the
 * change itself names a date ahead, or the task already has one.
 */
export function waitingNeedsReview(task: Pick<Task, "due" | "snoozeUntil"> | undefined, change: { waitingOn?: unknown; due?: unknown; snoozeUntil?: unknown }, now = Date.now()): string | undefined {
  if (typeof change.waitingOn !== "string" || change.waitingOn.trim() === "") return undefined;
  const given = (value: unknown, kept: string | undefined) => (typeof value === "string" && value.trim() !== "" ? value : kept);
  if (ahead(given(change.due, task?.due), now) || ahead(given(change.snoozeUntil, task?.snoozeUntil), now)) return undefined;
  return (
    `Not recorded: a task waiting on "${change.waitingOn.trim().slice(0, 80)}" needs a time to look again, and this one has no due date ahead. ` +
    "Send the same update with `due` set to when you will check how that stands (YYYY-MM-DD or an ISO instant): you are woken then. Nothing else watches what you are waiting on."
  );
}

/** What the assignee is told when the date comes. */
export function taskDueNote(task: Dated, which: "due" | "snooze"): string {
  const when = which === "due" ? `is due now (${task.due})` : `was put off until ${task.snoozeUntil}, and that time has come`;
  const waiting = task.waitingOn !== undefined ? ` It is waiting on ${task.waitingOn}: look at how that stands now, with a tool, before saying anything about it.` : "";
  return (
    `[Task ${task.id} "${task.title}" ${when}. It is assigned to you; nobody wrote this — the host is telling you because the date came.]${waiting} ` +
    "Do what is due, or move the date with Tasks and note why. If you will look again later, the new `due` is what wakes you. " +
    "Tell the person only if there is something for them to hear."
  );
}

/**
 * A task's work, when a note stamped with it would still be let through: the one the board has for it, else the work
 * the conversation is on when that work is this task or waits on it (a request split into parts waits on its parts).
 * The bus drops a note whose work has ended (it reads as a late result), so an ended one is left off and the note goes
 * as the host's own — behind whatever else the conversation is on, like any other host note.
 */
/** The delegation the card's admitted work stood on, when that work is this request: read from the card, never looked for. */
export const delegationOfCard = (task: Task, workId: string): string | undefined => task.progress?.active?.workId === workId ? task.progress.active.delegation : undefined;
export function liveWorkOf(attention: Pick<WorkAttention, "forId" | "get"> | undefined, task: Task, board: Pick<TaskStore, "get">): WorkStamp | undefined {
  if (attention === undefined || task.assigneeId === undefined) return undefined;
  const conversation = task.conversation ?? "main", current = attention.get(task.assigneeId, conversation);
  const part = current?.taskId !== undefined && (current.taskId === task.id || board.get(current.taskId)?.blockedBy?.includes(task.id) === true);
  const id = workOf(task) ?? (part ? current!.id : undefined);
  // A member working the card under somebody's request stands on the delegation written on the card when its turn was admitted.
  return id === undefined ? undefined : attention.forId(task.assigneeId, conversation, id, delegationOfCard(task, id));
}

/**
 * What the agent that noted a task for itself is asked when the ageing sweep finds it quiet (INV-2680, task-aging-sweep.ts):
 * nobody else is shown it, so the agent is the one to say whether it still matters. `archiveAt`: when silence archives it.
 */
export function taskAgeingNote(task: Task, reason: "overdue" | "idle", archiveAt: string | undefined, now: Date): string {
  const quiet = reason === "overdue" ? `is overdue (due ${task.due})` : `has not moved for ${Math.round((now.getTime() - Date.parse(task.updatedAt)) / 86_400_000)} days`;
  return (
    `[Task ${task.id} "${task.title}" ${quiet}. You noted it yourself and no person is shown it; nobody wrote this — the host is asking because it has gone quiet.] ` +
    "Finish it, update it with Tasks (a new `due` says when you will look again), or drop it if it no longer matters. " +
    (archiveAt !== undefined ? `With no change it is archived at ${archiveAt}.` : "It stays open either way.")
  );
}

/** A note to an agent about a task, due now: written to the pending-work ledger, delivered by `Effects.deliverDue`, held while the agent is paused. */
export function writeTaskWake(ledger: Pick<PendingWork, "prepare">, wake: { task: Task; agentId: string; child: "task-due" | "task-ageing"; text: string; work?: WorkStamp | undefined }, now: Date): void {
  const { task, work } = wake;
  ledger.prepare({
    agentId: wake.agentId, kind: "reminder", parent: task.conversation ?? "main", child: wake.child, brief: `${task.id} ${task.title}`, ...(work ? { workId: work.id } : {}),
    data: { text: wake.text, at: now.toISOString(), verbatim: true, taskId: task.id, ...(work ? { work } : {}) },
    now,
  });
}

/** Which date each task was last woken for: a small file beside the board. */
export class TaskWakeMarks {
  private marks: Record<string, string> | undefined;
  constructor(private readonly path: string | undefined) {}

  private read(): Record<string, string> {
    if (this.marks !== undefined) return this.marks;
    try {
      this.marks = this.path !== undefined && existsSync(this.path) ? (JSON.parse(readFileSync(this.path, "utf8")) as Record<string, string>) : {};
    } catch {
      // An unreadable file means nobody is remembered as woken: a second wake, never a missed one.
      this.marks = {};
    }
    return this.marks;
  }

  get(taskId: string): string | undefined { return this.read()[taskId]; }

  /** Records the wake, and forgets tasks that are no longer on the board. */
  set(taskId: string, date: string, known: ReadonlySet<string>): void {
    const next = Object.fromEntries(Object.entries(this.read()).filter(([id]) => known.has(id)));
    next[taskId] = date;
    this.marks = next;
    if (this.path !== undefined) writeSnapshot(this.path, JSON.stringify(next));
  }
}

export interface TaskWakeDeps {
  tasks: readonly Dated[];
  ledger: Pick<PendingWork, "prepare" | "open" | "commit" | "noted">;
  marks: TaskWakeMarks;
  /** Whether the assignee is an agent of this host: a task assigned to a person is the ageing sweep's alone. */
  isAgent: (id: string) => boolean;
  /**
   * The work the task belongs to, when it is still the assignee's live work in that conversation (`liveWorkOf`). The note
   * then travels as part of it and is not held behind it; without one it waits its turn like any other host note.
   */
  workOf?: (task: Dated & { assigneeId: string }) => WorkStamp | undefined;
  log?: (line: string) => void;
}

/**
 * One pass: every task whose due date or snooze has come, and whose assignee has not been woken for
 * that date, is written down as a note due now. Returns how many. Delivery is `Effects.deliverDue`'s.
 */
export function sweepTaskWakes(deps: TaskWakeDeps, now: Date = new Date()): number {
  const t = now.getTime();
  const known = new Set(deps.tasks.map(task => task.id));
  // Old marks identify a date, with no revision. Only an open row proves delivery is still owed.
  // Recompute the note from the board, never dispatch the old text or reopen a settled date.
  const legacy = new Set(deps.ledger.open().filter(row =>
    row.kind === "reminder" && row.child === "task-due" && row.workId && !row.data?.work));

  let count = 0;
  for (const task of deps.tasks) {
    if (task.assigneeId === undefined || !deps.isAgent(task.assigneeId) || !dateWakesAssignee(task, deps.isAgent)) continue;
    // Snoozed past now: the person said "not now", and that covers a due date that has come meanwhile.
    if (ahead(task.snoozeUntil, t)) continue;
    const came = (value: string | undefined) => value !== undefined && Date.parse(value) <= t;
    const which = came(task.snoozeUntil) ? "snooze" : came(task.due) ? "due" : undefined;
    if (which === undefined) continue;
    const date = `${task.due ?? ""}|${task.snoozeUntil ?? ""}`;
    const previous = deps.marks.get(task.id);
    const pending = previous === date && legacy.size ? [...legacy].find(row =>
      row.data?.taskId === task.id && row.agentId === task.assigneeId && row.parent === (task.conversation ?? "main")) : undefined;
    if (previous === date && !pending) continue;
    const work = deps.workOf?.({ ...task, assigneeId: task.assigneeId });
    if (pending && !work && (task.workRoot?.state.wait === "scheduled" || workOf(task) === pending.workId)) {
      // Retire the unbound note. Preserve the date debt until the request regains focus.
      deps.marks.set(task.id, date + "|deferred", known);
      continue;
    }
    // Once per scheduled request revision. Losing focus must never downgrade a bound wake to a host note.
    if (!work && (task.workRoot?.state.wait === "scheduled" || previous?.startsWith(date + "|"))) continue;
    const mark = work ? date + "|" + JSON.stringify([work.id, work.owner, work.conversation, work.taskId, work.epoch, work.generation]) : date;
    if (previous === mark && !pending) continue;
    // Somebody has moved the task since the date came — a person answered the request it was, the agent itself worked on
    // it: whoever that was has seen it, and the agent already had its turn or is about to. The date is spent, not owed.
    // "Somebody" is the agent or a person (`actedAt`, task-meaning.ts): the host's own lines — a blocker closing, a mandate check, a
    // supervisor's flag — are nobody looking, and one landing after the date no longer spends the wake (INV-2851).
    if (actedSince(task, (which === "snooze" ? task.snoozeUntil : task.due)!)) {
      deps.marks.set(task.id, date, known);
      continue;
    }
    try {
      const text = taskDueNote(task, which);
      if (pending && work && pending.workId === work.id) {
        legacy.delete(pending);
        deps.ledger.noted(pending.id, { text, work }, now);
      } else {
        // A detached subtask still owes its own date. Rebuild as an independent board note.
        if (pending && (work || workOf(task))) continue;
        writeTaskWake(deps.ledger, { task, agentId: task.assigneeId, child: "task-due", text, work }, now);
      }
      deps.marks.set(task.id, mark, known);
      count += 1;
    } catch (error) {
      if (pending) legacy.delete(pending);
      deps.log?.(`tasks: the wake for ${task.id} could not be written down (${error instanceof Error ? error.message : String(error)}); tried again next pass`);
    }
  }
  if (legacy.size) deps.ledger.commit([...legacy].map(row => ({ id: row.id, how: "late", why: "superseded date" })), now);
  return count;
}
