/**
 * Exclusive access to a display, per display.
 *
 * X delivers synthetic input to whichever window currently has focus, so two agents
 * driving the same screen do not merely race — they corrupt each other: keystrokes
 * interleave into the wrong window, and each agent's screenshot shows the other's
 * work, so both reason from a screen that is not theirs.
 *
 * The lease was written when the box had one display, and stayed a single global
 * slot after every agent got a desktop of its own — so Bob holding *his* screen
 * refused Ada the browser on *hers*, and she told the person she was waiting for
 * Bob to "release the desktop" (measured 2026-09-01). The comment at the computer
 * tool already said "with a display each this never fires; it still guards the case
 * where two are pointed at the same one" — which is exactly what a lease keyed by
 * display does and a global slot does not.
 *
 * Still a refusal rather than a queue for a genuine same-display conflict: queueing
 * would block one agent behind another's long GUI task while telling it nothing; a
 * refusal lets the model do something else and come back. Same-agent claims are
 * re-entrant, and a turn releases everything its agent held on the way out.
 *
 * Shell and filesystem access are deliberately not gated. The box has one
 * filesystem and concurrent use of it is normal and useful — only a screen is
 * exclusive, and only to its own second claimant.
 *
 * One agent's conversations are claimants too (INV-2684). An agent has one desktop, its
 * main conversation drives it, and so may a routine that declares it — in a conversation
 * of its own, at the same time. The seat says which of an agent's conversations has its
 * desktop: a turn takes it at its first desktop call and leaves it when it ends; a
 * routine's run reserves it before it starts and keeps it until the run is over, across
 * its turns. The second claimant is refused here as well, and told who has it.
 */

/** What a conversation is told when another of its agent's conversations has the desktop. */
export const desktopElsewhere = (holder: string): string =>
  `Refused: your desktop is in use by your own conversation "${holder}" — nothing was done on it. One conversation drives a screen at a time, because ` +
  "keystrokes and screenshots would otherwise cross. Do what needs no screen — the shell and the file tools still work — and use the desktop once that conversation has finished.";

export class DisplayLease {
  private readonly holders = new Map<number, { agentId: string; acquiredAt: number }>();
  /** Which of each agent's conversations has its desktop; `reserved` when a run holds it across turns. */
  private readonly seats = new Map<string, { conversation: string; reserved: boolean }>();

  /** A turn in `conversation` uses the agent's desktop. Undefined when it may; else the conversation that has it. Re-entrant. */
  enter(agentId: string, conversation: string): string | undefined {
    const seat = this.seats.get(agentId);
    if (seat === undefined) this.seats.set(agentId, { conversation, reserved: false });
    return seat === undefined || seat.conversation === conversation ? undefined : seat.conversation;
  }

  /** A run in `conversation` takes the agent's desktop until `vacate`. Undefined when it has it; else the conversation that does. */
  reserve(agentId: string, conversation: string): string | undefined {
    const elsewhere = this.enter(agentId, conversation);
    if (elsewhere === undefined) this.seats.set(agentId, { conversation, reserved: true });
    return elsewhere;
  }

  /** The run is over: the desktop is nobody's again. Nothing happens when another conversation has it. */
  vacate(agentId: string, conversation: string): void {
    if (this.seats.get(agentId)?.conversation === conversation) this.seats.delete(agentId);
  }

  /** The conversation that has the agent's desktop now. */
  seatOf(agentId: string): string | undefined {
    return this.seats.get(agentId)?.conversation;
  }

  /**
   * Claims `display` for `agentId`.
   *
   * Re-entrant for the holder, so a turn can call the computer tool repeatedly.
   * Returns false when another agent holds this display.
   */
  acquire(display: number, agentId: string): boolean {
    const holder = this.holders.get(display);
    if (holder === undefined) {
      this.holders.set(display, { agentId, acquiredAt: Date.now() });
      return true;
    }
    return holder.agentId === agentId;
  }

  /**
   * Releases every display `agentId` holds — the turn-is-over sweep. With the turn's conversation: only when the desktop
   * is not another conversation's, and its own seat with it unless a run reserved it.
   */
  releaseAll(agentId: string, conversation?: string): void {
    const seat = this.seats.get(agentId);
    if (conversation !== undefined && seat !== undefined && seat.conversation !== conversation) return;
    if (seat !== undefined && !(conversation !== undefined && seat.reserved)) this.seats.delete(agentId);
    for (const [display, holder] of this.holders) {
      if (holder.agentId === agentId) this.holders.delete(display);
    }
  }

  heldBy(display: number): string | undefined {
    return this.holders.get(display)?.agentId;
  }

  /** How long the current holder has had this display, for diagnostics. */
  heldForMs(display: number): number {
    const holder = this.holders.get(display);
    return holder === undefined ? 0 : Date.now() - holder.acquiredAt;
  }
}
