import { PERSON_STOP, type InterruptRequest } from "./step-interrupt.ts";
import type { InFlightTurn } from "./in-flight.ts";

/** A turn in flight, as the bus holds it (in-flight.ts). */
export type ActiveTurn = InFlightTurn;

export interface CurrentTurn {
  turnId: string;
  state: "running";
}

/**
 * Asks a running turn to end, for every door that does (INV-2850). The first request is the one the turn's
 * outcome is read from. Nothing is told here: that a turn was interrupted is told with its ending, once, made
 * from `turn_ended` (turn-exit.ts). A later request still aborts, so a Stop after a priority message ends what
 * the first left running.
 */
export function requestInterrupt(turn: ActiveTurn | undefined, request: InterruptRequest): void {
  if (turn === undefined) return;
  turn.controller.request ??= request;
  if (request.by === "priority_message") turn.controller.preempt();
  else turn.controller.abort(undefined, request.by === "person" ? PERSON_STOP : undefined);
}
