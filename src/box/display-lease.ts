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
 * It is also where a desktop *lent* to one of an agent's conversations is written down (INV-2684, docs/120): a routine
 * that drives a desktop runs beside the main conversation, so it borrows a free one for its run instead of taking the
 * agent's own. Which display a turn drives is `lentTo(agent, conversation)`, else the agent's own — one answer, here.
 */

/** A desktop lent to one conversation of an agent, on one box, for a routine's run. */
export interface Loan {
  agentId: string;
  conversation: string;
  boxId: string;
  index: number;
}

export class DisplayLease {
  private readonly holders = new Map<number, { agentId: string; acquiredAt: number }>();
  private readonly lent = new Map<string, Loan>();

  /** Lends `index` to one conversation. False when that desktop is lent already, or the conversation has one. */
  lend(loan: Loan): boolean {
    const key = `${loan.agentId}\u0000${loan.conversation}`;
    if (this.lent.has(key) || this.lentOn(loan.boxId).has(loan.index)) return false;
    this.lent.set(key, { ...loan });
    return true;
  }

  /** The desktop lent to this conversation, if one is. */
  lentTo(agentId: string, conversation: string): number | undefined {
    return this.lent.get(`${agentId}\u0000${conversation}`)?.index;
  }

  /** Every desktop lent on a box now. */
  lentOn(boxId: string): Set<number> {
    return new Set(this.loans().filter(loan => loan.boxId === boxId).map(loan => loan.index));
  }

  /** Every loan out now. */
  loans(): Loan[] {
    return [...this.lent.values()].map(loan => ({ ...loan }));
  }

  /** The loan is over; what it was. */
  giveBack(agentId: string, conversation: string): Loan | undefined {
    const key = `${agentId}\u0000${conversation}`, loan = this.lent.get(key);
    this.lent.delete(key);
    return loan;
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

  /** Releases every display `agentId` holds — the turn-is-over sweep. */
  releaseAll(agentId: string): void {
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
