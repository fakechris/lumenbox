/**
 * The one place a turn's end is told (INV-2850).
 *
 * A turn's end used to be told from wherever it was noticed: `turn_finished` from the bus's
 * `finally`, `turn_failed` from the wake loop and only for turns that loop had opened, and how it
 * ended from nowhere at all. Here a started turn ends once, through `ended`, with its outcome and
 * what became of each message it took. The older events are made from that one, here and nowhere
 * else, with the fields their readers already depend on: `turn_interrupted` when the ending was an
 * interruption, `turn_finished` always, then `turn_failed` when nobody awaiting the turn will hear of
 * the failure any other way.
 *
 * A second end for one turn, or an end for a turn that never started, is a fault in the bus and
 * is thrown, not sent.
 */
import type { BusEvent } from "./bus-event.ts";
import { InFlight, type InFlightTurn } from "./in-flight.ts";
import type { SettledMessage } from "./turn-custody.ts";
import type { TurnOutcome } from "./turn-outcome.ts";

/** A turn the bus has started: the in-flight entry itself. */
export type StartedTurn = InFlightTurn;

export type TurnEnded = Extract<BusEvent, { type: "turn_ended" }>;

/** The events older readers know, made from the terminal one. `waiting` is given when nobody awaits this turn: its failure is then told as `turn_failed`. */
export function legacyEvents(ended: TurnEnded, waiting?: number): BusEvent[] {
  const { agentId, conversation, turnId, outcome } = ended;
  const events: BusEvent[] = [];
  const reason = interruptedFor(outcome);
  if (reason !== undefined) events.push({ type: "turn_interrupted", agentId, conversation, turnId, reason });
  events.push({ type: "turn_finished", agentId, conversation, turnId, ...(outcome.how === "failed" ? { outcome: "failed" as const } : {}) });
  if (outcome.how === "failed" && waiting !== undefined) events.push({ type: "turn_failed", agentId, conversation, turnId, error: outcome.error, waiting });
  return events;
}

/**
 * The word `turn_interrupted` carries for an ending that was an interruption: the one the interrupter gave, as it
 * always was. A Send now is not one: it was and is told as `step_interrupted`, when it is pressed.
 */
function interruptedFor(outcome: TurnOutcome): string | undefined {
  if (outcome.how === "preempted") return outcome.for;
  if (outcome.how !== "interrupted" || outcome.by === "send_now") return undefined;
  return outcome.reason ?? (outcome.by === "person" ? "stopped" : outcome.by);
}

export class TurnExits {
  private readonly open = new Set<string>();
  /** `flight` is the set of turns in flight: written here, at a turn's start and at its one exit, and nowhere else. */
  constructor(private readonly emit: (event: BusEvent) => void, private readonly flight: InFlight = new InFlight()) {}

  started(turn: StartedTurn): void {
    this.open.add(turn.turnId);
    this.flight.start(turn);
    const { agentId, conversation, turnId, executionId, inboundCount } = turn;
    this.emit({ type: "turn_started", agentId, conversation, turnId, executionId, inboundCount });
  }

  ended(turn: StartedTurn, outcome: TurnOutcome, messages: SettledMessage[], waiting?: number): void {
    if (!this.open.delete(turn.turnId)) throw new Error(`turn ${turn.turnId} was ended twice, or never started`);
    this.flight.end(turn); // out of the set before its end is told (INV-770): a listener reads "ended" as "this conversation is free"
    const { agentId, conversation, queueConversation, turnId, executionId } = turn;
    const ended: TurnEnded = { type: "turn_ended", agentId, conversation, queueConversation, turnId, executionId, outcome, messages };
    this.emit(ended);
    for (const event of legacyEvents(ended, waiting)) this.emit(event);
  }
}

/** What the sender of a message is told when the turn it reached did not finish. */
export function unfinishedNote(recipient: string, messageIds: readonly string[], reason: string, stopped: boolean | "ended" = false): string {
  // Ended in the ordinary way with what it was asked still open (INV-3572): not a failure, and still an end whoever asked must hear of.
  if (stopped === "ended") return `Your message${messageIds.length === 1 ? "" : "s"} to ${recipient} (${messageIds.join(", ")}) reached a turn that has ended, and ${recipient} wrote nothing to you at its end. ` +
    `What it sent you during the turn, if anything, is all it reported. Nothing has been retried. If ${recipient} left something running or asked someone else, you will still hear when that ends. ` +
    `Decide whether this still needs doing — and if it does, whether ${recipient} is the one to do it.`;
  return `Your message${messageIds.length === 1 ? "" : "s"} to ${recipient} ` +
    `(${messageIds.join(", ")}) reached a turn that ${stopped ? "was then stopped before it finished" : "then failed"}: ${reason}. It was delivered and ` +
    `${stopped ? "what was done of it, if anything, was not reported" : "not acted on"}. Nothing has been retried. Decide whether this still needs doing — and if ` +
    `it does, whether ${recipient} is the one to do it.`;
}
