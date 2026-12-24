/**
 * The messages one turn took, and what becomes of each (INV-2850).
 *
 * A message used to be "queued" while it was in the bus's map, "admitted" while the inbox had no
 * later line for it, and "a turn's" once a turn ledger named it. A turn that failed before its
 * ledger took the messages left them in none of the three: off the queue, never started, never
 * dropped, replayed on every restart. Here the turn holds its messages from the drain to its end,
 * and closing it gives every one a fate the inbox records: consumed, queued again, or dropped
 * with the reason. No exit leaves one without.
 */
import type { InboundMessage } from "./admitted-message.ts";
import type { Inbox } from "./inbox.ts";
import type { MessageFate } from "./turn-outcome.ts";

export interface SettledMessage { id: string; fate: MessageFate }

export class TurnCustody {
  private readonly fates = new Map<string, MessageFate>();

  /** `turn`: the id of the turn these are for, once it has one — written with the start, so what the turn took can be found by it. */
  constructor(private readonly inbox: Inbox<InboundMessage> | undefined, private readonly inbound: readonly InboundMessage[], private readonly turn: () => string | undefined = () => undefined,
    /** With no inbox to mark a start in, the taking is said here instead: the same moment, kept by nothing but memory. */
    private readonly unkept?: (messages: readonly InboundMessage[], turn: string | undefined) => void) {}

  /** Whether the turn has taken its messages as its own: its ledger names them, or it started on them at once. */
  get consumed(): boolean {
    return this.inbound.length > 0 && this.inbound.every(message => this.fates.get(message.id)?.fate === "consumed");
  }

  /** The turn's record has the messages: they are the turn's from here, and a restart does not replay them. */
  consume(): void {
    const mine = this.inbound.filter(message => !this.fates.has(message.id));
    if (this.inbox) this.inbox.start(mine.map(message => message.admission), this.turn()); else this.unkept?.(mine, this.turn());
    for (const message of mine) this.fates.set(message.id, { fate: "consumed" });
  }

  /** One message is queued again under a new admission: this attempt's admission is closed, naming the new one, if the turn had not taken it yet. */
  requeue(id: string, again: number | undefined): void {
    this.inbox?.drop(this.inbound.find(message => message.id === id)?.admission, "requeued", again);
    this.fates.set(id, { fate: "requeued", as: again });
  }

  /** Every message without a fate yet will not run, and this is why. */
  drop(why: string): void {
    for (const message of this.inbound) {
      if (this.fates.has(message.id)) continue;
      this.inbox?.drop(message.admission, why);
      this.fates.set(message.id, { fate: "dropped", why });
    }
  }

  /**
   * The turn failed before it took its messages. Each one without a fate is kept for recovery, with the try
   * counted on its inbox row; one that has now failed to begin `bound` times is dropped instead, and returned
   * so its sender can be told, once, that it never started.
   */
  keep(failureClass: string, bound: number): InboundMessage[] {
    const spent: InboundMessage[] = [];
    for (const message of this.inbound) {
      if (this.fates.has(message.id)) continue;
      const attempt = this.inbox?.attempt(message.admission, failureClass) ?? 1;
      if (attempt >= bound) {
        const why = `never-started: a turn failed to begin on it ${attempt} times (${failureClass})`;
        this.inbox?.drop(message.admission, why);
        this.fates.set(message.id, { fate: "dropped", why });
        spent.push(message);
      } else if (attempt > 0) this.fates.set(message.id, { fate: "kept", attempt, why: failureClass });
    }
    return spent;
  }

  /** Each message's fate, in the order the turn was given them. Read once the turn is closed: a message without one is still admitted, because writing its fate failed. */
  settled(): SettledMessage[] {
    return this.inbound.map(message => ({ id: message.id, fate: this.fates.get(message.id) ?? { fate: "left", why: "its fate could not be recorded" } }));
  }
}
