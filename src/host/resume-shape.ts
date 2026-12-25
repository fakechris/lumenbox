/**
 * Whether an interrupted turn had done anything yet, read from what it left in the transcript (INV-2948).
 *
 * The step ledger knows a turn from its first tool call. A turn cut before that — its request
 * written, the model not yet answered — looked the same as a turn from before the ledger existed,
 * and was resumed the old way: by a note, under a new turn id. Its answer was then no longer tied
 * to the message that asked, and the reply owed to the chat had nothing it could send.
 *
 * Such a turn is told apart by the entries that carry its own id: it has some, and every one is
 * the request it opened on. It continues in place, under its id, as a turn with steps does. A turn
 * with no entry of its own is the older kind and keeps the note; one that wrote anything else is
 * the step ledger's to decide.
 */

import { verifiedOwner, type RecoveryStop } from "../agents/recovery-identity.ts";
import { isAuditConversation } from "./audit-context.ts";
import type { InterruptedTurn, TurnLedger, StepLedger } from "./resume.ts";

/** Capture the execution's actual ceiling. Recovery intersects it with today's
 * permissions, even when the first turn had no delegated scope. */
export function recoveryOwnerOf(first: import("../agents/admitted-message.ts").InboundMessage | undefined,
  lineage: import("./derived-execution.ts").Lineage, tools?: readonly string[]): import("./resume.ts").RecoveryOwner {
  return {
    kind: first?.childScope ? "child" : "request",
    scope: { ...first?.childScope, lineage, ...(tools ? { tools } : {}) },
  };
}

interface Entry { role?: string; kind?: string; turnId?: string }

export function cutBeforeFirstStep(transcript: readonly unknown[], turnId: string): boolean {
  const own = (transcript as readonly Entry[]).filter(entry => entry.turnId === turnId);
  return own.length > 0 && own.every(entry => entry.role === "user" && entry.kind === undefined);
}

/**
 * What a continuation carries of the turn it continues: its id, the attempt this is, and what it was bound to. A stop
 * the operator asked for is not an attempt spent: only a stop nobody marked counts toward giving up.
 */
export function resumeMarkerOf(turn: InterruptedTurn) {
  return {
    ...(turn.recoveryOwner ? { recoveryOwner: turn.recoveryOwner } : {}),
    ...(turn.taskBinding !== undefined ? { taskBinding: turn.taskBinding } : {}),
    id: turn.id,
    attempt: turn.cleanExit ? turn.attempt : turn.attempt + 1,
    ...(turn.personCanAnswer === true ? { personCanAnswer: true as const } : {}),
    ...(turn.workId !== undefined ? { workId: turn.workId } : {}),
    ...(turn.workId !== undefined && (turn.asked ?? turn.causedBy) ? { asked: turn.asked ?? turn.causedBy } : {}), // what the first turn was asked goes with every resumption (abandoned-turn.ts)
    ...(turn.ending !== undefined ? { ended: turn.ending } : {}), // a turn that had answered is finished, not asked again (INV-2949)
  };
}

/** Only the scheduler settles an interrupted routine. Retire its turn before
 * looking at approvals or replayable steps, even before the first scheduler tick.
 * Forks retain their separate, explicit owner. Never revisit this boot's turns. */
export function recoveryTurns(turns?: TurnLedger, steps?: StepLedger, only?: (turn: InterruptedTurn) => boolean, executions?: import("./routine-execution.ts").RoutineExecutions, stopped?: RecoveryStop): InterruptedTurn[] {
  if (!turns) return [];
  const candidates = only ? turns.left({ includeForks: true }).filter(only) : turns.left();
  return candidates.filter(turn => {
    const decision = executions?.decision(turn.routineRunId ?? turn.workId) ?? "unknown";
    if (decision === "active") return false;
    const owner = turn.recoveryOwner;
    const ordinary = decision === "unknown" && !turn.routineRunId && !(owner && owner.kind !== "person" && owner.scope?.routineParent);
    // Audit turns go only to the existing close-and-return-to-review path.
    if (ordinary && (verifiedOwner(owner, turn.agentId, turn.conversation) || turn.audit || isAuditConversation(turn.conversation ?? ""))) return true;
    if (ordinary) stopped?.("turn", turn.agentId, turn.id);
    // Failed cleanup leaves evidence discoverable on the next boot, never runnable.
    if (steps?.closed(turn.id) === false) return false;
    turns.abandon(turn.id, ordinary ? "unverified-owner" : "routine-interrupted");
    return false;
  });
}
