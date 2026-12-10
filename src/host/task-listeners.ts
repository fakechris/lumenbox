/**
 * Who hears the task board (INV-2848).
 *
 * Three kinds of listener: those told of every saved change to a task, those told of a task that
 * was just created, and those told of a change made through a work root. The board saves first
 * and tells after, through a `Notifier` each, so a listener that throws is warned about and keeps
 * nobody else from hearing the change, and the writer that made the change finishes its work. A
 * listener that changes the board from inside its call has that newer change told after the one
 * under way, to everyone, in order.
 *
 * A status a card took while its work root was being written is a change too (INV-2851), told to the same
 * listeners. It is told once that write is over (`later`), because a listener may itself end or start work,
 * and the root is in the middle of being written when the card moves. If the board tells of that task before
 * then, that telling carried the change and the owed one is dropped.
 */
import { Notifier } from "./notifier.ts";
import type { Task } from "./tasks.ts";

export class TaskListeners {
  readonly changed: Notifier<Task>;
  readonly created: Notifier<Task>;
  readonly work: Notifier<Task>;

  private readonly owed = new Set<string>();

  /** Tells the change listeners of a saved task. */
  tell(task: Task): void {
    this.owed.delete(task.id);
    this.changed.notify(task);
  }

  /** Tells the change listeners of this task as it then stands, after the write under way. */
  later(id: string, read: () => Task | undefined): void {
    if (this.owed.has(id)) return;
    this.owed.add(id);
    queueMicrotask(() => {
      const task = this.owed.delete(id) ? read() : undefined;
      if (task !== undefined) this.changed.notify(task);
    });
  }

  constructor(onWarn: (message: string) => void) {
    const failed = (what: string) => (error: unknown) => onWarn(`tasks: ${what} failed after commit: ${error instanceof Error ? error.message : String(error)}`);
    this.changed = new Notifier<Task>(failed("a change listener"));
    this.created = new Notifier<Task>(failed("a creation listener"));
    this.work = new Notifier<Task>(failed("a work observer"));
  }
}
