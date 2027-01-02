/**
 * A supervisor's raised attention on a task (INV-1509, docs/91).
 *
 * The watchdog outside sees what the record says — no change for an hour, a goal the gate stopped
 * and nobody looked at, a verification that failed twice — and its one way to say so is a flag:
 * a line on the task, an item on the person's "needs you" strip, a notice in the task's chat.
 * A flag changes nothing about the work. It holds until the task's status next moves, which the
 * one function that moves a status writes on the flag (`moved`, task-meaning.ts), and the same note on the same task
 * inside the cooldown is the same flag, not a second one.
 */

import { withChange } from "./task-history.ts";
import { flagMoved } from "./task-meaning.ts";
import type { Task } from "./tasks.ts";

export const FLAG_NOTE_MAX = 280;
export const FLAG_COOLDOWN_MS = 6 * 60 * 60_000;

export interface TaskFlag {
  by: string;
  note: string;
  at: string;
  /** When the task's status first moved after the flag was raised (INV-2851): the flag no longer holds. Written by `transition`. */
  moved?: string;
}

/** The flag, while it holds: none once the task's status has moved since it was raised. */
export function currentFlag(task: Pick<Task, "flag" | "history" | "kept" | "assigneeId">): TaskFlag | undefined {
  return task.flag === undefined || flagMoved(task) ? undefined : task.flag;
}

export type FlagOutcome = "raised" | "already" | "missing" | "ended";

/** The next task when a flag is raised, or why not. */
export function applyFlag(task: Task | undefined, by: string, note: string, now: Date, historyLimit: number): { outcome: FlagOutcome; task?: Task } {
  if (task === undefined) return { outcome: "missing" };
  if (task.status === "done" || task.status === "dropped") return { outcome: "ended" };
  const text = note.replace(/\s+/g, " ").trim().slice(0, FLAG_NOTE_MAX);
  const held = currentFlag(task);
  if (held !== undefined && held.note === text && now.getTime() - Date.parse(held.at) < FLAG_COOLDOWN_MS) return { outcome: "already" };
  const at = now.toISOString();
  // The line is the host's record that somebody outside raised attention, never the person answering the work (INV-2831).
  const history = withChange(task.history, { at, by, origin: "system", note: `flagged for a person: ${text}` }, historyLimit);
  return { outcome: "raised", task: { ...task, flag: { by, note: text, at }, updatedAt: at, history } };
}

/** Older watchdogs persisted timer observations as untyped flags. Only the
 * complete timer template is diagnostic. Preserve pause notices and notes. */
export function attentionFlag(task: Task): TaskFlag | undefined {
  const flag = currentFlag(task);
  return flag && /^no change on its record for over \d+ minutes? while in hand$/.test(flag.note) ? undefined : flag;
}
