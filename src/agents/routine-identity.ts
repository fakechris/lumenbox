import type { InboundMessage } from "./admitted-message.ts";

/** Reserved scheduler namespace. Forks and ordinary conversations have separate owners. */
export const ROUTINE_PREFIX = "routine/";
export function isRoutineConversation(conversation: string): boolean {
  return conversation.startsWith(ROUTINE_PREFIX);
}

/** Only a recorded execution can assign scheduler ownership. Unbound records
 * go through the same migration review in every conversation. */
export function inheritedRoutine(row: { data?: Record<string, unknown> }) {
  return row.data?.execution !== undefined;
}

/** A previous boot can leave an original admission or an already queued
 * continuation, even after closing its turn ledger. Neither owns recovery. */
export function schedulerAdmission(message: InboundMessage): boolean {
  const owner = message.resumeOf?.recoveryOwner;
  if (message.routineRunId || message.resumeOf?.routineRunId || message.childScope?.routineParent ||
      (owner && owner.kind !== "person" && owner.scope?.routineParent)) return true;
  return false;
}
