/**
 * The one way a line is added to a task's history (INV-2831).
 *
 * A history line says who made the change (`by`) and what kind of line it is (`origin`): a person's
 * own words, an agent's update, or the host keeping its books. Readers that decide whether a person
 * answered go by the origin. A line written without one is read by guessing from `by`, and a guess
 * turns a supervisor's flag or a person's button press into words the person never wrote.
 *
 * So a new line must say its origin: `NewTaskChange` requires it, and every writer adds its line
 * through `withChange`. `TaskChange.origin` stays optional only for lines stored before the field
 * existed, which readers still guess for.
 *
 * A new line also gets an `id` here (INV-2851): a few random characters, checked against the lines the task
 * still holds. A reader that must tell one line from another goes by it, never by where the line sits in a
 * list that is cut to its newest thirty, nor by a time two lines can share. Being random, it is not handed
 * out again after a restart or after the line it named was cut.
 */
import { randomBytes } from "node:crypto";
import type { TaskChangeOrigin } from "./task-actors.ts";
import type { TaskChange } from "./tasks.ts";

/** A history line being written now: it always says its origin. */
export type NewTaskChange = TaskChange & { origin: TaskChangeOrigin };

/** An id no line of this history has. */
function newId(history: readonly TaskChange[]): string {
  for (;;) {
    const id = randomBytes(5).toString("base64url");
    if (!history.some(change => change.id === id)) return id;
  }
}

/** Which line is the task's newest, by id (a line from before ids by when it was written): for telling whether a line was the one just written. */
export function newestLine(task: { history: readonly TaskChange[] }): string | undefined {
  const last = task.history.at(-1);
  return last === undefined ? undefined : last.id ?? `at:${last.at}`;
}

export function lineById(history: readonly TaskChange[], id: string): TaskChange | undefined {
  return history.find(line => (line.id ?? `at:${line.at}`) === id);
}

/** The history with one more line, keeping the newest `limit` when one is given. The line gets its id here unless it came with one. */
export function withChange(history: readonly TaskChange[], change: NewTaskChange, limit?: number): TaskChange[] {
  const next = [...history, change.id === undefined ? { ...change, id: newId(history) } : change];
  return limit === undefined ? next : next.slice(-limit);
}
