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
import { outboundId, Outbox } from "./outbox.ts";
import type { Draft, OutboxWorld } from "./outbox-drafts.ts";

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

function approvedTransport(draft: Draft) {
  if (!draft.routine || draft.status !== "approved" || draft.kind !== "message") return;
  const { channel, target } = draft.routine.declaration;
  if (draft.target !== channel + ":" + target) return;
  const purpose = describePurpose(purposeOf(draft));
  return { purpose, id: outboundId(draft.target, purpose, draft.body) };
}

/** Keep proof across sender compaction in the crash window before the owning journal catches up. */
export function deliveryOutbox(path: string, host: {
  outboxDrafts: { list(): Draft[] };
  scheduler: { incidents: { pendingTransports(): Iterable<string> } };
}) {
  return new Outbox(path, undefined, () => {
    const pending = new Set(host.scheduler.incidents.pendingTransports());
    for (const draft of host.outboxDrafts.list()) {
      if (draft.delivery && !draft.delivery.uncertain) continue;
      const bound = approvedTransport(draft);
      if (bound) pending.add(bound.id);
    }
    return pending;
  });
}

/** Only the original, approved payload can adopt the sender's independent acknowledgement.
 * An old receipt is evidence of a past send. It needs no live channel or new permission. */
export function draftTransport(deps: DraftCarrier & { outbox: Outbox }): Pick<OutboxWorld, "deliver" | "unsent" | "sentReceipt"> {
  return {
    deliver: carryDraft(deps),
    unsent: draft => unsendDraft(deps.outbox, draft),
    sentReceipt(draft) {
      const bound = approvedTransport(draft);
      if (!bound) return;
      const { id, purpose } = bound;
      const row = deps.outbox.get(id);
      if (row?.status === "sent" && row.chatKey === draft.target && row.purpose === purpose && !row.incident) return id;
    },
  };
}
