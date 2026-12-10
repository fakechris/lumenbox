/**
 * The one place a turn's end is told (INV-2850).
 *
 * A turn's end used to be told from wherever it was noticed: `turn_finished` from the bus's
 * `finally`, `turn_failed` from the wake loop and only for turns that loop had opened, and how it
 * ended from nowhere at all. Here a started turn ends once, through `ended`, with its outcome and
 * what became of each message it took. The older events are made from that one, here and nowhere
 * else, with the fields and in the order their readers already depend on: `turn_finished` always,
 * then `turn_failed` when nobody awaiting the turn will hear of the failure any other way.
 *
 * A second end for one turn, or an end for a turn that never started, is a fault in the bus and
 * is thrown, not sent.
 */
import type { BusEvent } from "./bus-event.ts";
import type { SettledMessage } from "./turn-custody.ts";
import type { TurnOutcome } from "./turn-outcome.ts";

/** A turn the bus has started: who runs it, where it writes, which queue it was taken from, and its two ids. */
export interface StartedTurn {
  agentId: string;
  /** The conversation the turn runs and writes in. */
  conversation: string;
  /** The queue it was taken from and serialised on: the same, except for a colleague's errand run beside a person's work. */
  queueConversation: string;
  turnId: string;
  executionId: string;
  inboundCount: number;
}

export type TurnEnded = Extract<BusEvent, { type: "turn_ended" }>;

/** The events older readers know, made from the terminal one. `waiting` is given when nobody awaits this turn: its failure is then told as `turn_failed`. */
export function legacyEvents(ended: TurnEnded, waiting?: number): BusEvent[] {
  const { agentId, conversation, turnId, outcome } = ended;
  const events: BusEvent[] = [{ type: "turn_finished", agentId, conversation, turnId, ...(outcome.how === "failed" ? { outcome: "failed" as const } : {}) }];
  if (outcome.how === "failed" && waiting !== undefined) events.push({ type: "turn_failed", agentId, conversation, turnId, error: outcome.error, waiting });
  return events;
}

export class TurnExits {
  private readonly open = new Set<string>();

  constructor(private readonly emit: (event: BusEvent) => void) {}

  started(turn: StartedTurn): void {
    this.open.add(turn.turnId);
    const { agentId, conversation, turnId, executionId, inboundCount } = turn;
    this.emit({ type: "turn_started", agentId, conversation, turnId, executionId, inboundCount });
  }

  ended(turn: StartedTurn, outcome: TurnOutcome, messages: SettledMessage[], waiting?: number): void {
    if (!this.open.delete(turn.turnId)) throw new Error(`turn ${turn.turnId} was ended twice, or never started`);
    const { agentId, conversation, queueConversation, turnId, executionId } = turn;
    const ended: TurnEnded = { type: "turn_ended", agentId, conversation, queueConversation, turnId, executionId, outcome, messages };
    this.emit(ended);
    for (const event of legacyEvents(ended, waiting)) this.emit(event);
  }
}

/** What the sender of a message is told when the turn it reached did not finish. */
export function unfinishedNote(recipient: string, messageIds: readonly string[], reason: string): string {
  return `Your message${messageIds.length === 1 ? "" : "s"} to ${recipient} ` +
    `(${messageIds.join(", ")}) reached a turn that then failed: ${reason}. It was delivered and ` +
    `not acted on. Nothing has been retried. Decide whether this still needs doing — and if ` +
    `it does, whether ${recipient} is the one to do it.`;
}
