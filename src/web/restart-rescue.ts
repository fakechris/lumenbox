/**
 * The rescue of stuck tasks, as the server runs it once after a start.
 *
 * It runs last among the recoveries, and asks them before it speaks (INV-2839): by then the
 * first owed-reply sweep has handed over every answer that was already written, and the
 * turn resume has decided which interrupted turns go on. What is left in `doing` with no
 * open turn, nothing queued or running and no reply owed is work nothing will finish, and
 * only that is put back on the board and its chat told.
 */

import { rescueMessage, rescueStuck, willBeFinished, type Stuck, type WorkBehind } from "../host/rescue.ts";
import type { TaskStore } from "../host/tasks.ts";

/**
 * A recovered reply has reached its chat: the card that request made is settled.
 *
 * The chat door settles a card when the turn it awaited returns, and that wait dies with
 * the process. The turn is continued and the reply is sent by the sweep, but nothing was
 * left to move the card, so it stayed `doing` with its answer delivered — and the next
 * start, finding nothing behind it, called it lost. Settled here by the board's own rule
 * for a turn that ended (delivered or submitted for review, never accepted), and left
 * alone while a command the turn started still runs, as the door leaves it.
 */
export function settleAnsweredCard(tasks: TaskStore | undefined, reply: { taskId?: string; kind?: string }, commandStillRuns: boolean): void {
  if (tasks === undefined || reply.taskId === undefined || reply.kind === "interaction" || commandStillRuns) return;
  tasks.turnFinished(reply.taskId);
}

export interface RestartRescue {
  tasks: TaskStore | undefined;
  /** What the turn ledger, the bus, the running commands and the delivery book still hold. */
  behind: WorkBehind;
  /** The chat a task's conversation id stands for, when the directory recorded one. */
  chatKeyFor: (conversation: string) => string | undefined;
  /** Says it in the chat the request came from. */
  push: (chatKey: string, message: string, taskId: string) => Promise<void>;
  /** Says it on the page. */
  announce: (taskId: string, message: string) => void;
  log: (line: string) => void;
}

export function rescueAfterRestart(deps: RestartRescue): Stuck[] {
  if (deps.tasks === undefined) return [];
  const rescued = rescueStuck(deps.tasks, task => willBeFinished(task, deps.behind));
  for (const stuck of rescued) {
    deps.log(`rescued ${stuck.task.id}: ${stuck.task.title}`);
    const message = rescueMessage(stuck);
    deps.announce(stuck.task.id, message);
    // A task carries a *conversation id* — the chatKey with every unsafe character
    // flattened to `-` — and a push finds its adapter by the `feishu:` prefix.
    // `feishu-oc_…` never matched, so every rescue notice this code exists to send
    // was routed nowhere, and `.catch(() => {})` swallowed the miss. The directory is
    // the way back; a thread from before it exists has no route and says so rather
    // than failing quietly.
    if (stuck.conversation === undefined) continue;
    const chatKey = deps.chatKeyFor(stuck.conversation);
    if (chatKey === undefined) {
      deps.log(`rescued ${stuck.task.id} but cannot reach ${stuck.conversation}: no chat recorded`);
      continue;
    }
    void deps.push(chatKey, message, stuck.task.id).catch((error: unknown) => {
      // Not swallowed: this notice exists so an interrupted request is not lost, and losing it silently is the same failure.
      deps.log(`rescued ${stuck.task.id} but could not tell ${chatKey}: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  return rescued;
}
