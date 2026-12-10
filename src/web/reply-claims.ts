/**
 * The reply a channel is sending now, by the message that asked for it (INV-2849).
 *
 * When a turn ends, its reply is claimed in the owed ledger (host/delivery-recovery.ts `claimOriginal`) instead of closed,
 * and the channel says what came of its own send by the message it answered (channels/reply-outcome.ts). A reply with no
 * words, or asked by no message, has nothing to settle it by and is closed as it always was.
 */

import type { Deliveries } from "../host/deliveries.ts";
import type { DeliveryRecovery } from "../host/delivery-recovery.ts";

export function replyClaimsOf(recovery: Pick<DeliveryRecovery, "claimOriginal" | "settleOriginal">, deliveries: Pick<Deliveries, "close">) {
  const claims = new Map<string, string>();
  return {
    /** The turn ended with `reply` owed under `owed`: kept owed until the channel reports, when there is a message to report by. */
    claim(owed: string, messageId: string | undefined, reply: string): void {
      if (messageId === undefined || reply.trim() === "" || !recovery.claimOriginal(owed)) deliveries.close(owed);
      else claims.set(messageId, owed);
    },
    /** The channel's word on its send: gone, or (`failure`) not confirmed. A second word about the same message changes nothing. */
    outcome(messageId: string, failure?: string): void {
      const owed = claims.get(messageId);
      if (owed === undefined) return;
      claims.delete(messageId);
      recovery.settleOriginal(owed, failure === undefined ? { sent: true } : { sent: false, reason: failure });
    },
  };
}
