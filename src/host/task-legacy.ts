/**
 * The legacy fallbacks: what a task's history says, for a record written before the fields were kept (INV-2851).
 *
 * Each function here is the derivation a reader used to make for itself, by who wrote a line, where it sits and how
 * its note begins. They are wrong in the ways that made the fields necessary — a line appended after, or the history
 * cut to its newest thirty, changes what they return — and they are kept only because the lines of an old record are
 * all it has. Two callers: task-meaning.ts, for a record without the `kept` mark and to fill the fields at that
 * record's first write; and the list of past answers (`legacySettlements`), which only the history holds. Nothing
 * else may read meaning from a history (task-meaning.test.ts refuses it), and when no record without the mark is
 * left this file is deleted.
 */
import { clipKeepingFiles } from "../channels/drop-files.ts";
import { CREDENTIALS_WAITING_PREFIX } from "./credential-coverage.ts";
import { AGING_ACTOR, BOOKKEEPERS } from "./task-actors.ts";
import { answerIn, type BlockedFor, lineId, type ReceiptKind, type TaskChoice, type TaskReview, type TaskWait, waitsOn } from "./task-meaning.ts";
import type { Task, TaskChange } from "./tasks.ts";


type Lines = Pick<Task, "history" | "assigneeId">;
export const legacyClose = (task: Pick<Task, "history">): TaskChange["closed"] => task.history.findLast(line => line.status !== undefined)?.closed;
const asks = (change: TaskChange, task: Lines): boolean => change.by === task.assigneeId && (change.status === "blocked" || change.status === "review");

/** One past answer: how it ended, who ended it, what they said, which line it was read from and what the wait was for. */
export interface LegacySettlement { what: ReceiptKind; asked: TaskChange; change: TaskChange; index: number; waited: "blocked" | "review"; text?: string }

/** Every answer to every wait the history still holds, oldest first. */
export function legacySettlements(task: Lines, isAgent: (id: string) => boolean): LegacySettlement[] {
  const found: LegacySettlement[] = [];
  let asked: TaskChange | undefined;
  task.history.forEach((change, index) => {
    if (asks(change, task)) { asked = change; return; }
    const what = asked === undefined ? undefined : answerIn(change, asked.status, task, isAgent);
    if (asked === undefined || what === undefined) return;
    const said = what === "closed" || what === "lapsed" ? "" : (change.note ?? "").trim();
    found.push({ what, asked, change, index, waited: asked.status === "review" ? "review" : "blocked", ...(said !== "" ? { text: clipKeepingFiles(said, 600) } : {}) });
  });
  return found;
}

/** Legacy fallback for `wait`: the member's newest move to blocked or review, and the newest answer after it. */
export function legacyWait(task: Lines & Partial<Pick<Task, "workRoot" | "requester">>, isAgent: (id: string) => boolean): TaskWait | undefined {
  const at = task.history.findLastIndex(change => asks(change, task)), asked = task.history[at];
  if (asked === undefined) return undefined;
  const newest = legacySettlements(task, isAgent).at(-1), answer = newest !== undefined && newest.index > at ? newest : undefined;
  const left = task.history.slice(at + 1).find(change => change.status !== undefined)?.at, on = waitsOn(task, isAgent);
  return {
    id: lineId(asked), at: asked.at, by: asked.by, for: asked.status as "blocked" | "review", ...(on !== undefined ? { on } : {}),
    ...(asked.note !== undefined ? { note: asked.note } : {}), ...(asked.options !== undefined && asked.options.length > 0 ? { options: asked.options } : {}),
    ...(left !== undefined ? { left } : {}),
    ...(answer !== undefined
      ? { answer: { id: lineId(answer.change), what: answer.what, by: answer.change.by, at: answer.change.at, ...(answer.text !== undefined ? { text: answer.text } : {}), ...(answer.change.heard ? { heard: true as const } : {}) } }
      : {}),
  };
}

/** Legacy fallback for `choice`: the newest line's options, whoever wrote it and only while it is the newest. */
export function legacyChoice(task: Pick<Task, "history" | "status">): TaskChoice | undefined {
  const last = task.history.at(-1);
  if (task.status !== "blocked" || last?.options === undefined || last.options.length === 0) return undefined;
  return { id: lineId(last), ...(last.note !== undefined ? { note: last.note } : {}), options: last.options };
}

/** Legacy fallback for `blockedFor`: a failed turn by the newest line's first word, missing credentials by how `waitingOn` begins. */
export function legacyBlockedFor(task: Pick<Task, "history" | "waitingOn">): BlockedFor | undefined {
  const last = task.history.at(-1);
  if (last?.by === "channel" && (last.note ?? "").startsWith("failed:")) return "channel-failure";
  return (task.waitingOn ?? "").startsWith(CREDENTIALS_WAITING_PREFIX) ? "credentials" : undefined;
}

/** Legacy fallback for `flag.moved`: a line with a status written after the flag. */
export function legacyFlagMoved(task: Pick<Task, "history" | "flag">): boolean {
  const flag = task.flag;
  return flag !== undefined && task.history.some(change => change.status !== undefined && change.at > flag.at);
}

/** Legacy fallback for `actedAt`: when the newest line not written by the ageing sweep was. */
export function legacyActedAt(task: Pick<Task, "history">): string | undefined {
  return task.history.findLast(change => change.by !== AGING_ACTOR)?.at;
}

/** Legacy fallback for `putOffAt`: the newest line not by the ageing sweep is the task's last edit and put it off. */
export function legacyPutOff(task: Pick<Task, "history" | "updatedAt">): boolean {
  const lastEdit = task.history.findLast(change => change.by !== AGING_ACTOR);
  return lastEdit !== undefined && lastEdit.at === task.updatedAt && lastEdit.putOff === true;
}

/** Legacy fallback for `inReview`: the newest move into review the history holds, and the lines after it. */
export function legacyReview(task: Pick<Task, "history">, isAgent: (id: string) => boolean): TaskReview | undefined {
  let at = -1, before: string | undefined;
  task.history.forEach((change, index) => { if (change.status === undefined) return; if (change.status === "review" && before !== "review") at = index; before = change.status; });
  // Trimmed past the delivery: the oldest line remembered stands for when, and nothing after it is known to be about this result.
  const delivered = task.history[at] ?? task.history[0];
  if (delivered === undefined) return undefined;
  const since = at < 0 ? [] : task.history.slice(at + 1), wrote = (change: TaskChange) => change.note !== undefined && (change.origin ?? (BOOKKEEPERS.has(change.by) || isAgent(change.by) ? "system" : "person")) === "person";
  return {
    at: delivered.at,
    ...(since.some(change => change.decide === true) || task.history.at(-1)?.decide === true ? { decide: true as const } : {}),
    ...(since.some(change => change.by === "review-guard" && change.status !== undefined) ? { verdict: true as const } : {}),
    ...(since.some(wrote) ? { personWrote: true as const } : {}),
    spoke: [...new Set(since.map(change => change.by))],
  };
}
