/**
 * What the host does when an approval ends, for the parties that are not a turn's own step (INV-2849).
 *
 * Each of them hears the ending from the gate's one settlement (approval-ending.ts) and decides, ending by
 * ending, what it does: nothing here turns "expired" or "withdrawn" into "refused" on the way.
 */

import type { ApprovalEnding, Withdrawal } from "./approval-ending.ts";
import { unreachable } from "./approval-ending.ts";
import type { OpenTurns } from "./approval-wait.ts";
import type { PolicyGate } from "./policy.ts";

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
  "work-closed": "approval-withdrawn",
  "agent-removed": "agent-gone",
  "wait-failed": "approval-withdrawn",
  "asker-withdrew": "approval-withdrawn",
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

/**
 * Approvals that ended between a start and the restoring of the turns the last process left (INV-2849).
 *
 * A turn parked on an approval is put back by `resumeInterrupted`, which runs after the chat doors open. An answer
 * pressed in between found no parked turn: its step was closed, and the turn, restored a moment later, was told its
 * call had never started — the person allowed it and nothing ran. While answers are held, such an ending closes
 * nothing; the restored turn takes it and goes on as if it had been parked all along, and what no turn took is
 * handed back to be closed as before.
 */
export class HeldAnswers {
  private ids: Set<string> | undefined;

  /** From now until `release`, endings are kept for the turns still to be restored. */
  hold(): void {
    this.ids = new Set();
  }

  /** Keeps an ending; false when nothing is being held, and the caller closes the step itself. */
  keep(approvalId: string): boolean {
    this.ids?.add(approvalId);
    return this.ids !== undefined;
  }

  /** A restored turn's open steps: the kept ending one of them waited on, which is the turn's to act on, once. */
  answerFor(open: readonly { approvalId?: string }[], endingOf: (approvalId: string) => ApprovalEnding | undefined): { approvalId: string; ending: ApprovalEnding } | undefined {
    for (const step of open) {
      const ending = step.approvalId !== undefined && this.ids?.has(step.approvalId) ? endingOf(step.approvalId) : undefined;
      if (ending === undefined) continue;
      this.ids?.delete(step.approvalId!);
      return { approvalId: step.approvalId!, ending };
    }
    return undefined;
  }

  /** Whether a turn still to be restored waits on this approval: it resumes by itself, as a parked one does. */
  waitedBy(turns: OpenTurns | undefined, approvalId: string): boolean {
    return this.ids !== undefined && interruptedWaitsOn(turns, approvalId);
  }

  /** The turns are restored: what none of them took. */
  release(): string[] {
    const left = [...(this.ids ?? [])];
    this.ids = undefined;
    return left;
  }
}

/** Whether a turn the last process left open waits on this approval: it will be parked on it once it is restored. */
function interruptedWaitsOn(turns: OpenTurns | undefined, approvalId: string): boolean {
  return turns?.turns.interrupted().some(turn => turns.steps.stepsOf(turn.id).open.some(step => step.approvalId === approvalId)) === true;
}

/** A person's Stop reaches the turns parked on an approval too: each such approval is withdrawn, which ends its turn. */
export function withdrawParkedOf(parked: ReadonlyMap<string, { agentId: string }>, policy: Pick<PolicyGate, "end">, agentId: string, by: string): void {
  for (const [approvalId, turn] of [...parked]) if (turn.agentId === agentId) policy.end(approvalId, { how: "withdrawn", why: "turn-stopped", by });
}
