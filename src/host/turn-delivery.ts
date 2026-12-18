import type Anthropic from "@anthropic-ai/sdk";
import { MAIN_CONVERSATION } from "../agents/registry.ts";
import { malformedOutput } from "./output-integrity.ts";
import { SETTLE_ACTOR } from "./task-actors.ts";
import type { Task } from "./tasks.ts";

export const LAST_DELIVERY_CALL =
  "[last round] You have one response left in this turn and no tools. Reply now with what " +
  "you have: the result so far, marked partial where it is, and what is left. Anything you " +
  "checkpointed is already safe; do not repeat it, point at it.";

export function responseText(response: Anthropic.Message, separator = ""): string {
  return response.content.flatMap(block => block.type === "text" ? [block.text] : []).join(separator);
}

export function finalDeliveryText(response: Anthropic.Message | undefined): string | undefined {
  if (!response || (response.stop_reason !== "end_turn" && response.stop_reason !== "stop_sequence") ||
    response.content.some(block => block.type === "tool_use" || block.type === "server_tool_use")) return;
  const text = responseText(response);
  if (text.trim() && !malformedOutput(text, response.stop_reason)) return text;
}

/** The receipt belongs to this submission, not to an earlier turn or a different way of ending the task. */
export function autoClosedDeliveryReceipt(task: Task | undefined, turnId: string, chinese: boolean, conversation: string): string | undefined {
  if (task?.status !== "done" || task.delivery?.deliveredTurn !== turnId || !task.delivery.submitted ||
    task.delivery.action === "handoff" || task.workRoot?.state.status === "cancelled") return;
  const close = task.history.findLast(change => change.status !== undefined);
  if (close?.closed !== "delivery" || close.by !== SETTLE_ACTOR) return;
  const submission = task.history.findLast(change => change.run === turnId && change.delivery?.action === "submit");
  const files = new Map(task.deliverables?.map(file => [file.path, file]));
  // DeliverFile stages the chat's attachment in its outbox; only the page can open a same-origin link.
  const links = [...files.values()].map(({ id, name }) => {
    const label = name.replace(/[\\\[\]`*_<>]/g, "\\$&");
    return conversation === MAIN_CONVERSATION
      ? `- [${label}](/api/tasks/deliverable?task=${encodeURIComponent(task.id)}&id=${encodeURIComponent(id)})`
      : `- ${label}`;
  });
  const summary = submission?.note?.trim() || submission?.evidence?.join("\n") ||
    [...files.values()].map(file => file.note).filter(Boolean).join("\n");
  return [chinese ? "已交付，无需人工验收。" : "Delivered — no review needed.", summary, links.join("\n")].filter(Boolean).join("\n\n");
}

export function replacePartialDelivery(agentId: string, round: number, attempt: number) {
  return { type: "retrying" as const, agentId, round, attempt, delayMs: 0,
    kind: "delivery_receipt", discardPartial: true, detail: "Using the recorded delivery instead of this reply." };
}
