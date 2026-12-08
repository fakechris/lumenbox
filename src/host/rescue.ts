/**
 * Work that was in progress when the process stopped, found and told about.
 *
 * A channel request is answered by an awaited promise: the adapter calls `ask`, and when
 * it returns it finishes the card, closes the task and delivers the reply. All of that is
 * a continuation living in memory. Kill the process and it is gone — while the *turn* is
 * recovered from the ledger on disk and runs to completion, because those two recovery
 * stories were built separately and never met.
 *
 * The result is the worst shape available: the agent does the work, spends the money, and
 * the person watches a card that says "Working" forever. Observed, not imagined — a task
 * sat in `doing` with its turn long finished and its answer delivered nowhere.
 *
 * This closes it from the durable side. Nothing in memory is trusted: a task is stuck if
 * the board says somebody is working on it and nothing is going to finish it. What to do
 * about one is deliberately not "run it again" — the work may well have completed, and
 * repeating a turn that already sent an email is a worse failure than the one being fixed.
 * The person is told instead, and the task goes back to where somebody can pick it up.
 *
 * "Nothing is going to finish it" is asked of the other two recoveries rather than assumed
 * (INV-2839). The turn ledger continues an interrupted turn; the delivery book sends the
 * reply that is still owed, and the card is settled when it lands. A task either of them
 * holds is not stuck, and telling its chat "I lost track of it" just before the answer
 * arrives is the wrong message — which is what happened at every start while this was
 * given an empty set of live work.
 */

import type { Task, TaskStore } from "./tasks.ts";
import { MAIN_CONVERSATION_ID } from "./resume.ts";

export interface Stuck {
  task: Task;
  /** Where to say something, when the request came from a chat. */
  conversation?: string;
  requester?: string;
}

/**
 * The durable places that say a piece of work is still going to be finished: the same ones
 * the turn resume and the owed-reply sweep read.
 */
export interface WorkBehind {
  /** Turns that began and have not ended: running, continued, or parked on an approval. */
  openTurns: () => readonly { agentId: string; conversation?: string; taskBinding?: { taskId: string } }[];
  /** Whether this agent has a turn in flight, a message queued or a command still running in this conversation. */
  working: (agentId: string, conversation: string) => boolean;
  /** Replies accepted and not yet handed over. */
  owed: () => readonly { taskId?: string; agentId: string; conversation: string }[];
}

/**
 * Whether anything will finish this task without a person asking again.
 *
 * A turn or an owed reply that names a task is matched by that name and by nothing else;
 * one that names none is matched by the agent and conversation it belongs to.
 */
export function willBeFinished(task: Task, behind: WorkBehind): boolean {
  const conversation = task.conversation ?? MAIN_CONVERSATION_ID;
  const here = (work: { agentId: string; conversation?: string }) =>
    work.agentId === task.assigneeId && (work.conversation ?? MAIN_CONVERSATION_ID) === conversation;
  if (behind.openTurns().some(turn => (turn.taskBinding !== undefined ? turn.taskBinding.taskId === task.id : here(turn)))) return true;
  if (behind.owed().some(reply => (reply.taskId !== undefined ? reply.taskId === task.id : here(reply)))) return true;
  return task.assigneeId !== undefined && behind.working(task.assigneeId, conversation);
}

/**
 * Tasks the board believes are being worked on, with nobody working on them.
 *
 * `inHand` answers, for one task, whether something is still going to finish it. It is
 * asked rather than assumed: after a restart no turn is running, and yet most interrupted
 * work is picked up again, so "nothing is live" is not "nothing is coming".
 */
export function stuckTasks(tasks: readonly Task[], inHand: (task: Task) => boolean): Stuck[] {
  const found: Stuck[] = [];
  for (const task of tasks) {
    // `review` is somebody else's turn to act and is not stuck; `blocked` already says
    // it is going nowhere and why. Only `doing` claims that work is happening now.
    if (task.status !== "doing") continue;
    if (inHand(task)) continue;
    found.push({
      task,
      ...(task.conversation !== undefined ? { conversation: task.conversation } : {}),
      ...(task.requester !== undefined ? { requester: task.requester } : {}),
    });
  }
  return found;
}

/**
 * What to tell somebody whose request was interrupted.
 *
 * It does not claim the work failed, because it very often did not — the turn is resumed
 * from the ledger and usually finishes. What was lost is the delivery. Saying "it failed"
 * would be a lie that costs the person the work; saying nothing is what produced the
 * frozen card. So it says what is actually known, which is that the answer may exist and
 * cannot be produced here.
 */
export function rescueMessage(stuck: Stuck): string {
  return (
    `"${stuck.task.title}" was interrupted when I restarted, and I lost track of it.\n\n` +
    `The work may well have finished — I cannot tell from here, and I would rather say so ` +
    `than either repeat it or leave you watching a card that never moves. It is back on the ` +
    `board as ${stuck.task.id}. Ask again if you still need it.`
  );
}

/**
 * Moves stuck tasks somewhere honest and returns what was moved, so a caller can tell
 * the people waiting.
 *
 * Back to `open` rather than `dropped`: the request was never withdrawn, and a task
 * nobody can see is the frozen card with extra steps.
 */
export function rescueStuck(
  tasks: TaskStore,
  inHand: (task: Task) => boolean,
  by = "restart"
): Stuck[] {
  const stuck = stuckTasks(tasks.list(), inHand);
  for (const entry of stuck) {
    tasks.update(
      entry.task.id,
      {
        status: "open",
        note: "interrupted by a restart; the turn's result was not delivered",
      },
      by
    );
  }
  return stuck;
}
