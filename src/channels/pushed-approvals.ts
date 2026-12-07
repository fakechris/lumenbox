/**
 * Where each approval was pushed in a chat, by approval id: whose chat, and which chat or thread.
 *
 * A one-word reply answers an approval only from that person in that place, and only while the gate still has it
 * waiting (INV-2828). It used to be one slot per person, cleared by a card press or by the word itself: "ok" said
 * to somebody in another room approved it, and long after an answer on the page an "ok" was still taken as a reply.
 *
 * The gate is asked each time, so nothing here has to be told when an approval ends. One that has ended is kept
 * until the person next writes in that place: a decision word then is told the consent is gone, once, and anything
 * else is the message it reads as.
 */

/** The part of an inbound message that says who wrote it and where. */
export interface WrittenAt {
  identity: string;
  chatKey?: string | undefined;
  threadKey?: string | undefined;
}

const placeOf = (message: WrittenAt): string | undefined => message.threadKey ?? message.chatKey;

export class PushedApprovals {
  private readonly at = new Map<string, { identity: string; place: string | undefined }>();

  /** `waits` is the gate's answer to "does this approval still wait". */
  constructor(private readonly waits: (approvalId: string) => boolean) {}

  /** An approval was pushed to this person, in this chat or thread (undefined: their direct chat). */
  pushed(approvalId: string, identity: string, place: string | undefined): void {
    this.at.set(approvalId, { identity, place });
  }

  /** Answered here: by a card's button, or by the word. */
  delete(approvalId: string): void {
    this.at.delete(approvalId);
  }

  /** The approval a word from this sender in this place would answer: the newest still waiting there, else the newest that ended. */
  awaited(message: WrittenAt): { approvalId: string; ended: boolean } | undefined {
    let waiting: string | undefined, ended: string | undefined;
    for (const [approvalId] of this.here(message)) {
      if (this.waits(approvalId)) waiting = approvalId;
      else ended = approvalId;
    }
    if (waiting !== undefined) return { approvalId: waiting, ended: false };
    return ended !== undefined ? { approvalId: ended, ended: true } : undefined;
  }

  /** The person wrote in that place: approvals pushed there that have ended are no longer anything a word could be about. */
  forgetEnded(message: WrittenAt): void {
    for (const [approvalId] of this.here(message)) if (!this.waits(approvalId)) this.at.delete(approvalId);
  }

  private here(message: WrittenAt): [string, { identity: string; place: string | undefined }][] {
    const place = placeOf(message);
    return [...this.at].filter(([, pushed]) => pushed.identity === message.identity && pushed.place === place);
  }
}
