import { NOTE_LIMIT } from "./task-transition.ts";
import type { TaskStore } from "./tasks.ts";
import { isDeliveryAction } from "./task-delivery.ts";
import type { WorkStamp } from "../agents/work-attention.ts";

export function deliveryTool(board: TaskStore, input: Record<string, unknown>, context: { agent: { id: string }; turnId?: string; callsThisTurn?: readonly string[]; work?: WorkStamp }) {
  if (!isDeliveryAction(input.action)) return { text: "Unknown delivery action.", isError: true };
  const id = String(input.id ?? ""), task = board.get(id);
  if (context.work && task?.workRoot && context.work.id !== task.workRoot.state.id) return { text: "This result belongs to another work request; use its own execution context.", isError: true };
  const result = board.deliveryCommand(id, input.action, context.agent.id, {
    ...(typeof input.note === "string" ? { note: input.note } : {}),
    ...(Array.isArray(input.evidence) ? { evidence: input.evidence.filter((e): e is string => typeof e === "string") } : {}),
    ...(typeof input.expected_version === "string" ? { expectedVersion: input.expected_version } : {}),
    ...(context.work && task?.workRoot?.state.id === context.work.id ? { generation: context.work.generation, epoch: context.work.epoch } : {}),
    ...(input.action === "accept" ? { checked: context.callsThisTurn?.filter(line => !line.startsWith("Tasks")).slice(-12) } : {}),
  }, context.turnId);
  if (!result) return { text: `No task ${id} on the board.`, isError: true };
  // Delivered and not in review: said as what it is, so "doing" is not read as "the submission did not take" (INV-3282).
  const live = result.task.status === "open" || result.task.status === "doing";
  const state = input.action === "submit" && result.outcome === "applied" && live ? "delivered; the request can finish once related work is settled" : result.task.status;
  // A note is kept to its limit: past it, the one who asked would read a result cut short without anyone saying so (INV-3289).
  const long = typeof input.note === "string" && input.note.trim().length > NOTE_LIMIT && result.outcome === "applied"
    ? ` Your note was ${input.note.trim().length} characters and only the first ${NOTE_LIMIT} are kept: put the whole result in a file and mark it with DeliverFile.` : "";
  return { text: result.coerced ?? `${id}: ${input.action} ${result.outcome}; ${state}. Evidence version: ${result.task.delivery?.version ?? "unknown"}.${long}`, ...(result.outcome === "refused" ? { isError: true } : {}) };
}
