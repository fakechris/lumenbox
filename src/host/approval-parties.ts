/**
 * What the host does when an approval ends, for the parties that are not a turn's own step (INV-2849).
 *
 * Each of them hears the ending from the gate's one settlement (approval-ending.ts) and decides, ending by
 * ending, what it does: nothing here turns "expired" or "withdrawn" into "refused" on the way.
 */

import type { ApprovalEnding, Withdrawal } from "./approval-ending.ts";
import { unreachable } from "./approval-ending.ts";

/** The waits the harness itself continues once their confirmation ends: each ignores an approval that is not its own. */
export interface HarnessWaits {
  /** A Company's operation (INV-1893). */
  poppy?: { settleApproval(approvalId: string, ending: ApprovalEnding, tell: (agentId: string, conversation: string, text: string) => void): Promise<void> } | undefined;
  /** A plan's confirmation (INV-862). */
  orchestrations?: { settleApproval(approvalId: string, ending: ApprovalEnding): boolean } | undefined;
  /** An Outbox draft, delivered, refused or left unsent (INV-1739). */
  outboxDrafts: { settled(approvalId: string, ending: ApprovalEnding): Promise<unknown> };
  /** An extension's pause (INV-861). */
  effects?: { settleApproval(approvalId: string, ending: ApprovalEnding): Promise<boolean> } | undefined;
  tell(agentId: string, conversation: string, text: string): void;
  log?: (line: string) => void;
}

/** Hands one ending to every harness wait. One that fails is logged and does not keep the others from hearing it. */
export function settleHarnessWaits(host: HarnessWaits, approvalId: string, ending: ApprovalEnding): void {
  const log = host.log ?? (line => console.error(line));
  const failed = (who: string) => (error: unknown) => log(`[${who}] ${error instanceof Error ? error.message : String(error)}`);
  void host.poppy?.settleApproval(approvalId, ending, host.tell).catch(failed("poppy"));
  try {
    host.orchestrations?.settleApproval(approvalId, ending);
  } catch (error) {
    failed("orchestrate")(error);
  }
  void host.outboxDrafts.settled(approvalId, ending).catch(failed("outbox"));
  void host.effects?.settleApproval(approvalId, ending).catch(failed("effects"));
}

/** Why the turn ledger says a parked turn ended when its approval was withdrawn: the words a restart uses for the same turn. */
const ENDED_AS: Record<Withdrawal, string> = {
  "turn-stopped": "stopped",
  "work-cancelled": "work-cancelled",
  "agent-removed": "agent-gone",
  "wait-failed": "approval-withdrawn",
};

/**
 * What becomes of a turn parked on an approval (after a restart) when that approval ends. Answered or expired,
 * the turn goes on and is told which; withdrawn, what the turn was for is over, so it ends and is not woken.
 */
export function parkedNext(ending: ApprovalEnding): { how: "allowed" | "refused" | "expired" } | { end: string } {
  switch (ending.how) {
    case "allowed":
    case "refused":
    case "expired":
      return { how: ending.how };
    case "withdrawn":
      return { end: ENDED_AS[ending.why] };
    default:
      return unreachable(ending);
  }
}
