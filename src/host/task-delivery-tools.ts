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
  const state = input.action === "submit" && result.outcome === "applied" && live ? "delivered; it ends when this turn does" : result.task.status;
  return { text: result.coerced ?? `${id}: ${input.action} ${result.outcome}; ${state}. Evidence version: ${result.task.delivery?.version ?? "unknown"}.`, ...(result.outcome === "refused" ? { isError: true } : {}) };
}
