/** Task execution custody has one rule, shared with context switching. */
import { contextTaskBlockers } from "./context-recovery.ts";
import type { Task, TaskStore } from "./tasks.ts";
import { watchPersonWord } from "./person-word.ts";
import type { AgentBus } from "../agents/bus.ts";
export const taskHoldsAttention = (task: Task | undefined, conversation: string): boolean =>
  !!task &&
  !(task.workRoot?.automatic && !task.pursuit && !task.blockedBy?.length && (task.status === "open" || task.status === "doing")) &&
  contextTaskBlockers([task], conversation).length > 0;
export function taskAttentionChanged(bus: AgentBus, task: Task): void {
  if (task.workRoot?.automatic && !task.pursuit) return; // Execution lifecycle is owned by the root transitions, not inferred from the board.
  const conversation = task.conversation ?? "main";
  if (!task.assigneeId || taskHoldsAttention(task, conversation) || bus.isActive(task.assigneeId, conversation)) return;
  const work = bus.workAttention?.get(task.assigneeId, conversation);
  if (work?.taskId !== task.id) return;
  bus.workAttention!.settle(work, "answered");
  void bus.wake(task.assigneeId);
}

/** A task wake keeps its admitted work identity, including a cancelled one. */
export function taskWorkId(task: Task, bus: AgentBus): string | undefined {
  return task.workRoot?.state.id ?? task.pursuit?.workId ?? task.progress?.active?.workId;
}

/**
 * A person's word on waiting work starts its member's turn (INV-1923), under the work it answers (INV-2378). While a
 * request admitted as work waits on the person, the bus holds every message to its agent that does not name that work,
 * so an answer delivered without it never started a turn. A work that has ended is not named: the word then goes as any
 * other message does, and nothing is revived.
 */
export function wakeOnPersonWord(tasks: TaskStore, bus: AgentBus, isAgent: (id: string) => boolean): void {
  watchPersonWord(tasks, isAgent, (task, text, by) => {
    const conversation = task.conversation ?? "main", id = taskWorkId(task, bus);
    const live = id !== undefined && bus.workAttention?.forId(task.assigneeId!, conversation, id) !== undefined;
    // Their words, carried in the host's voice, are still theirs: the transcript entry the member hears them under says who spoke (INV-2387).
    bus.deliverSystem(task.assigneeId!, text, conversation, live ? id : undefined, true, by);
  });
}
