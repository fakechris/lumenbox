/** Task execution custody has one rule, shared with context switching. */
import { contextTaskBlockers } from "./context-recovery.ts";
import type { Task, TaskStore } from "./tasks.ts";
import { watchPersonWord, workOf } from "./person-word.ts";
import { WORK_WAITS } from "../agents/work-attention.ts";
import { owedCount, owedTo, owedWorldOf } from "./work-owed.ts";
import type { AgentBus } from "../agents/bus.ts";
export const taskHoldsAttention = (task: Task | undefined, conversation: string): boolean =>
  !!task &&
  !(task.workRoot?.automatic && !task.pursuit && !task.blockedBy?.length && (task.status === "open" || task.status === "doing")) &&
  contextTaskBlockers([task], conversation).length > 0;
/**
 * Whether a plan left open when a turn ends holds its conversation: open todos, or a task that does.
 *
 * Only for work somebody can answer or stop: a person's request, or a goal, which its own loop
 * carries on. A turn the host picked back up for itself (a routine's run the process ended under)
 * has no request behind it, so nobody would ever be asked, and held it refused every later run in
 * that conversation as "waiting on an earlier request" for as long as the todo stayed open.
 */
export const planHolds = (work: { messages: readonly string[] } | undefined, goal: boolean, todos: readonly { status: string }[] | undefined, task: Task | undefined, conversation: string): boolean =>
  (goal || (work?.messages.length ?? 0) > 0) && (!!todos?.some(item => item.status !== "done") || taskHoldsAttention(task, conversation));
/** A card that ends when its turn answers: a person's one-shot ask, and work the host opened for itself with no request in it. */
export const closesWithTurn = (card: Task | undefined): boolean =>
  !!card?.workRoot && (card.workRoot.automatic === true || (card.requester === "host" && card.pursuit === undefined && card.workRoot.state.messages.length === 0 && !card.workRoot.requests?.length));
/**
 * Whether a card's own request is what its conversation waits behind, read off the card (INV-2676): waiting, and neither
 * queued behind another request nor set aside when the conversation moved on to one. Nothing else is let in behind it.
 */
export function holdsConversation(task: Pick<Task, "workRoot">): boolean {
  const root = task.workRoot;
  return root !== undefined && root.cancellation === undefined && root.state.status === "waiting" && (root.state.wait === undefined || WORK_WAITS[root.state.wait]?.custody === true);
}
export function taskAttentionChanged(bus: AgentBus, task: Task): void {
  // A done card's request is decided in one place (request-settlement.ts `doneCardDecision`) and written in the card's own
  // record. Here that record is only read in — whichever request is the conversation's current one — and what is queued behind
  // it looked at; nothing is decided a second time, so hearing of the same card again changes nothing (INV-3423). A person's
  // stop on a done card is a cancellation and goes on below.
  const own = task.workRoot?.state;
  if (task.status === "done" && own !== undefined && task.workRoot?.cancellation === undefined && task.mandate?.withdrawn === undefined) {
    const held = bus.workAttention?.byId(own.id);
    const differs = held !== undefined && (held.status !== own.status || held.wait !== own.wait || held.onDrain !== own.onDrain);
    if (task.assigneeId && held?.status === "waiting" && own.status !== "running" && differs) { bus.workAttention!.project(own, true, false); void bus.wake(task.assigneeId); }
    return;
  }
  // Execution lifecycle is owned by the root transitions, not inferred from the board — except its end (INV-2676): a card a
  // person stopped or counted as done kept its conversation, and every routine in it, waiting behind work that was over.
  const ended = task.status === "done" || task.status === "dropped";
  if (task.workRoot?.automatic && (!task.pursuit || task.pursuit.completion === "answer") && !ended) return;
  const conversation = task.conversation ?? "main";
  // A card let go while its turn runs is stopped now, in the root's word for that (INV-3282): the turn loses its authority
  // on the same change, and left for its end the root read "interrupted" beside a card that said "dropped". A card counted
  // done while its turn runs waits for that turn: the turn ends as itself and settles its own request.
  // A person's stop through the mandate is the same stop on a card already done (INV-3294): the card stays done, and what still
  // ran for it is cancelled in this write, so no restart lets it go on.
  const stopped = task.mandate?.withdrawn;
  const letGo = task.status === "dropped" || stopped !== undefined;
  if (!task.assigneeId || taskHoldsAttention(task, conversation) || (!letGo && bus.isActive(task.assigneeId, conversation))) return;
  const work = bus.workAttention?.get(task.assigneeId, conversation);
  if (work?.taskId !== task.id) return;
  // A stopped card's own request is stopped with it, in the root's word for that: the two records may not say different
  // things (docs/99 §4), and what was still queued for it is revoked rather than run later.
  const last = task.history.at(-1);
  if (stopped !== undefined && task.workRoot?.state.id === work.id) bus.workAttention!.cancel(work, stopped.by, stopped.reason);
  else if (task.status === "dropped" && task.workRoot?.state.id === work.id) bus.workAttention!.cancel(work, last?.by ?? "host", last?.note ?? "stopped on the board");
  else bus.workAttention!.settle(work, "answered");
  void bus.wake(task.assigneeId);
}

/**
 * A person's word on waiting work starts its member's turn (INV-1923), under the work it answers (INV-2378). While a
 * request admitted as work waits on the person, the bus holds every message to its agent that does not name that work,
 * so an answer delivered without it never started a turn. A work that has ended is not named: the word then goes as any
 * other message does, and nothing is revived.
 */
export function wakeOnPersonWord(tasks: TaskStore, bus: AgentBus, isAgent: (id: string) => boolean): void {
  watchPersonWord(tasks, isAgent, (task, text, by, answer) => {
    const conversation = task.conversation ?? "main", id = workOf(task);
    const live = id !== undefined && bus.workAttention?.forId(task.assigneeId!, conversation, id) !== undefined;
    // Their words, carried in the host's voice, are still theirs: the transcript entry the member hears them under says who spoke (INV-2387).
    bus.deliverSystem(task.assigneeId!, text, conversation, live ? id : undefined, true, by, undefined, {taskBinding:{taskId:task.id,role:"executor"},answers:{taskId:task.id,id:answer}});
  });
}

/**
 * At start: a person's stop that is on disk while the request it stops is not cancelled, because the process died between
 * the two writes (INV-3294). The withdrawal is the record; the request is cancelled from it before any interrupted turn is
 * resumed (`resumeInterrupted`), so the stopped work is never taken up again and the records agree.
 */
export function stopWithdrawn(tasks: TaskStore, bus: AgentBus, host?: Parameters<typeof owedWorldOf>[0]): void {
  const owed = host && owedWorldOf(host);
  for (const task of tasks.list()) {
    // And a card counted done while its turn ran, where the process ended before the turn did: the request came back as
    // interrupted, behind a card that is done. Read as any done card's request is; its turn is not resumed for it (INV-3423).
    const left = task.status === "done" && task.workRoot?.cancellation === undefined ? bus.workAttention?.byId(task.workRoot?.state.id ?? "") : undefined;
    if (left?.status === "waiting" && owed !== undefined) tasks.endDoneRequest(task.id, owedCount(owedTo(owed, left)) > 0);
    const stopped = task.mandate?.withdrawn, root = task.workRoot?.state;
    const work = stopped && root && task.workRoot?.cancellation === undefined ? bus.workAttention?.byId(root.id) : undefined;
    if (stopped && work && work.status !== "cancelled" && !bus.workAttention!.cancelled(work.id)) bus.workAttention!.cancel(work, stopped.by, stopped.reason);
  }
}
