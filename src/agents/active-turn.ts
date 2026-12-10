import type { InterruptRequest, TurnInterrupt } from "./step-interrupt.ts";
import type { BusEvent } from "./bus-event.ts";
import type { InFlightTurn } from "./in-flight.ts";

/** A turn in flight, as the bus holds it (in-flight.ts). */
export type ActiveTurn = InFlightTurn;

export interface CurrentTurn {
  turnId: string;
  state: "running";
}

/**
 * Asks a running turn to end, for every door that does (INV-2850). The first request is the one the turn's
 * outcome is read from, and the only one told: `turn_interrupted` once per turn, and only for a turn that has
 * started. A later request still aborts, so a Stop after a priority message ends what the first left running.
 */
export function requestInterrupt(turn: ActiveTurn | undefined, agentId: string, request: InterruptRequest, emit?: (event: BusEvent) => void): void {
  if (turn === undefined) return;
  const first = turn.controller.request === undefined;
  if (first) turn.controller.request = request;
  if (first && emit !== undefined) emit({ type: "turn_interrupted", agentId, conversation: turn.conversation, turnId: turn.turnId, reason: request.reason });
  if (request.by === "priority_message") turn.controller.preempt();
  else turn.controller.abort();
}
