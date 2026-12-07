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
 */
import type { TaskChangeOrigin } from "./task-actors.ts";
import type { TaskChange } from "./tasks.ts";

/** A history line being written now: it always says its origin. */
export type NewTaskChange = TaskChange & { origin: TaskChangeOrigin };

/** The history with one more line, keeping the newest `limit` when one is given. */
export function withChange(history: readonly TaskChange[], change: NewTaskChange, limit?: number): TaskChange[] {
  const next = [...history, change];
  return limit === undefined ? next : next.slice(-limit);
}
