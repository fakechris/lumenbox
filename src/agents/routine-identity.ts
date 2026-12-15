import { personMessage } from "./work-attention.ts";
import type { InboundMessage } from "./admitted-message.ts";

/** Reserved scheduler namespace. Forks and ordinary conversations have separate owners. */
export const ROUTINE_PREFIX = "routine/";
export function isRoutineConversation(conversation: string): boolean {
  return conversation.startsWith(ROUTINE_PREFIX);
}

/** Legacy namespace is evidence to retire work only, never proof of authority. */
export function legacyRoutineLane(conversation: string): boolean {
  return isRoutineConversation(conversation) || conversation.startsWith("fork/" + ROUTINE_PREFIX);
}

export function inheritedRoutine(row: { parent: string; data?: Record<string, unknown> }) {
  return row.data?.execution !== undefined || (row.data?.owner !== "ordinary" && legacyRoutineLane(row.parent));
}

/** A previous boot can leave an original admission or an already queued
 * continuation, even after closing its turn ledger. Neither owns recovery. */
export function schedulerAdmission(message: InboundMessage): boolean {
  const owner = message.resumeOf?.recoveryOwner;
  if (message.routineRunId || message.resumeOf?.routineRunId || message.childScope?.routineParent ||
      (owner?.kind === "child" && owner.scope.routineParent)) return true;
  if (owner || message.childScope || personMessage(message)) return false;
  return legacyRoutineLane(message.conversation ?? "");
}
