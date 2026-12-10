/**
 * Who hears the task board (INV-2848).
 *
 * Three kinds of listener: those told of every saved change to a task, those told of a task that
 * was just created, and those told of a change made through a work root. The board saves first
 * and tells after, through a `Notifier` each, so a listener that throws is warned about and keeps
 * nobody else from hearing the change, and the writer that made the change finishes its work. A
 * listener that changes the board from inside its call has that newer change told after the one
 * under way, to everyone, in order.
 */
import { Notifier } from "./notifier.ts";
import type { Task } from "./tasks.ts";

export class TaskListeners {
  readonly changed: Notifier<Task>;
  readonly created: Notifier<Task>;
  readonly work: Notifier<Task>;

  constructor(onWarn: (message: string) => void) {
    const failed = (what: string) => (error: unknown) => onWarn(`tasks: ${what} failed after commit: ${error instanceof Error ? error.message : String(error)}`);
    this.changed = new Notifier<Task>(failed("a change listener"));
    this.created = new Notifier<Task>(failed("a creation listener"));
    this.work = new Notifier<Task>(failed("a work observer"));
  }
}
