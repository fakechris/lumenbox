import type { InterruptRequest, TurnInterrupt } from "./step-interrupt.ts";
import type { BusEvent } from "./bus-event.ts";

export interface ActiveTurn {
  workId?: string;
  principalId?: string;
  conversation?: string;
  turnId?: string;
  controller: TurnInterrupt;
  /** True while the running turn was started by the user, not by a wake. */
  userDriven: boolean;
  /** A person's work is moving in this turn — their message, or the host continuing it: side work yields (INV-1824). */
  forPerson?: boolean;
}

export interface CurrentTurn {
  turnId: string;
  state: "running";
}

export function startActiveTurn(turn: ActiveTurn, conversation: string, turnId: string): string {
  turn.conversation = conversation;
  turn.turnId = turnId;
  return turn.turnId;
}

export function currentTurnOf(active: ReadonlyMap<string, ActiveTurn>, agentId: string, conversation: string): CurrentTurn | null {
  const prefix = agentId + "\0";
  for (const [key, turn] of active) {
    if (key.startsWith(prefix) && turn.conversation === conversation && turn.turnId !== undefined) {
      return { turnId: turn.turnId, state: "running" };
    }
  }
  return null;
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
  if (first && emit !== undefined && turn.turnId !== undefined) {
    emit({ type: "turn_interrupted", agentId, ...(turn.conversation !== undefined ? { conversation: turn.conversation } : {}), turnId: turn.turnId, reason: request.reason });
  }
  if (request.by === "priority_message") turn.controller.preempt();
  else turn.controller.abort();
}
