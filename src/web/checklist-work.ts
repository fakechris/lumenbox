/**
 * Which piece of work a checklist line of an agent's message is about (INV-2565).
 *
 * A line `- [ ] …` is the agent's words, and the mark on it is as it stood when it was written. What the board records is
 * enough to say more, without guessing: when each piece of work was put before a person, what was asked, and when that wait
 * ended. A line is about a piece of work when, at the moment the message was written, exactly one of the agent's in that
 * conversation waited on a person under those words — what was asked, or the work's own title. The past does not move, so a
 * line keeps its work whatever the work is later called, asked or answered; two that fit, or none, leave the line as written.
 *
 * Whether the line is done is the work's to say, now: `done` on the board is said beside the agent's own mark, never over it, and
 * the page follows the row from there, back too if the work is taken up again.
 */

import { type AskCheckpoint, askCheckpoints, splitAsk } from "../host/person-ask.ts";
import type { Task } from "../host/tasks.ts";
import type { DisplayEntry } from "./transcript.ts";

type Row = Pick<Task, "id" | "title" | "status" | "assigneeId" | "conversation" | "history">;

/** Words as a line of a checklist reads them: the same cut at the first comma or dash, so a line and a request are compared alike. */
const asLine = (words: string): string => (askCheckpoints(`- [ ] ${words.split("\n")[0] ?? ""}`)[0]?.title ?? "").replace(/[*_`]/g, "").trim();

/** What this work asked of a person at that moment, as lines; empty when it was not waiting on one then. */
function askedAt(task: Row, at: string): string[] {
  const moved = task.history.filter(change => change.status !== undefined && change.at <= at).at(-1);
  if (moved === undefined || moved.by !== task.assigneeId || (moved.status !== "blocked" && moved.status !== "review")) return [];
  const { ask, rest } = splitAsk(moved.note);
  return [asLine(ask?.title ?? rest), asLine(task.title)].filter(words => words !== "");
}

/** The entries with each checklist line tied to its work, and whether that work is done. */
export function checklistWork(entries: DisplayEntry[], tasks: readonly Row[], agentId: string, conversation: string): DisplayEntry[] {
  if (!entries.some(entry => entry.kind === "text" && entry.decisions !== undefined)) return entries;
  const own = tasks.filter(task => task.assigneeId === agentId && (task.conversation ?? "main") === conversation);
  return entries.map(entry => {
    const at = entry.kind === "text" ? entry.at : undefined;
    if (entry.kind !== "text" || entry.decisions === undefined || at === undefined) return entry;
    const waiting = own.map(task => ({ task, asked: askedAt(task, at) }));
    return { ...entry, decisions: entry.decisions.map((line): AskCheckpoint => {
      const fits = waiting.filter(row => row.asked.includes(asLine(line.title)));
      return fits.length === 1 ? { ...line, task: fits[0]!.task.id, ...(fits[0]!.task.status === "done" ? { done: true as const } : {}) } : line;
    }) };
  });
}
