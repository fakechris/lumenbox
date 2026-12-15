/**
 * Carrying an approved Outbox draft to its chat, so that what its agent is told and what the receipt says agree
 * (INV-2849).
 *
 * The message goes under a receipt (outbox.ts), which is tried a few times and then left pending for a person. The
 * draft, though, was written down as "not delivered" at that point and its agent told "nothing was sent — find another
 * way", while the receipt still waited: a person's Retry then sent it, after the agent had perhaps sent it another way.
 * Here "not delivered" is final. When the tries are used up the receipt is dropped, so nothing can send the message
 * later behind the agent's back; a person who still wants it sent approves a new draft.
 */

import { describePurpose, type OutboundPurpose } from "./outbound.ts";
import type { Outbox } from "./outbox.ts";
import type { Draft } from "./outbox-drafts.ts";

export interface DraftCarrier {
  channelBox?: (channel: string) => string | undefined;
  push(chatKey: string, text: string, purpose: OutboundPurpose): Promise<{ delivered: boolean; why?: string }>;
  outbox: Pick<Outbox, "pending" | "dropped">;
}

const purposeOf = (draft: Pick<Draft, "id">): OutboundPurpose => ({ kind: "draft", id: draft.id });

/** Takes back whatever could still send this draft. */
export function unsendDraft(outbox: DraftCarrier["outbox"], draft: Pick<Draft, "id">, why = "its draft was reported to the agent as not sent"): void {
  const purpose = describePurpose(purposeOf(draft));
  for (const receipt of outbox.pending()) if (receipt.purpose === purpose && !receipt.uncertain) outbox.dropped(receipt.id, why);
}

/** `OutboxWorld.deliver`: sent, or not sent and never to be. */
export function carryDraft(deps: DraftCarrier): (draft: Draft, chatKey: string) => Promise<{ delivered: boolean; uncertain?: true; detail?: string }> {
  return async (draft, chatKey) => {
    const box = draft.routine && deps.channelBox?.(draft.routine.declaration.channel);
    if (box && box !== draft.routine?.boxId) {
      unsendDraft(deps.outbox, draft);
      return { delivered: false, detail: "The channel belongs to another sandbox." };
    }
    const result = await deps.push(chatKey, draft.body, purposeOf(draft));
    if (!result.delivered && deps.outbox.pending().some(row => row.purpose === describePurpose(purposeOf(draft)) && row.uncertain))
      return { delivered: false, uncertain: true, detail: "Verify delivery at the destination before retrying." };
    if (!result.delivered) unsendDraft(deps.outbox, draft);
    return { delivered: result.delivered, ...(result.why !== undefined ? { detail: result.why } : {}) };
  };
}
