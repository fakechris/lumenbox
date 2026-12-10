/**
 * What a ledger does with the answer `bus.deliverSystem` gives (INV-2850).
 *
 * A result for work that is no longer the conversation's current work is kept on the inbox record
 * and dropped. The bus used to hand back that dropped note's sequence number, which every caller
 * read as "delivered". It now says `superseded`, and the readers here say so too: the ledger row
 * still closes, as before, but its note and the log name what happened instead of "late" or
 * nothing. Whether such a row should stay open until the work has the conversation again is the
 * ledgers' own rule and is not decided here.
 */
import type { Delivery } from "../agents/turn-outcome.ts";

export const SUPERSEDED_WHY = "its result reached nobody: the work it was for is no longer the conversation's current work";

/** Whether the bus has dealt with the note, so the caller's row may close. Says in the log when it reached nobody. */
export function told(delivery: Delivery, about: string, log: (line: string) => void = line => console.error(`[deliver] ${line}`)): boolean {
  if (delivery.how === "superseded") log(`${about}: ${SUPERSEDED_WHY}`);
  return true;
}

/** The note a pending-work row is closed with: why, when its result reached nobody. */
export function closeNote(delivery: Delivery): { why?: string } {
  return delivery.how === "superseded" ? { why: SUPERSEDED_WHY } : {};
}
