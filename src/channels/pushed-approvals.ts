/**
 * Where each approval was pushed in a chat, by approval id: whose chat, and which chat or thread.
 *
 * Tracks local blockers and stale reply hints. This index does not authorize
 * a decision. Only the addressed wait ledger can select a request to answer.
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

  /** Whether this sender has an active or recently closed wait here. */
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
