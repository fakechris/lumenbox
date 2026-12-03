import type { TurnInterrupt } from "./step-interrupt.ts";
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
  forPerson?: boolean; preempted?: boolean;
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

export function interruptActiveTurn(turn: ActiveTurn | undefined, agentId: string, reason: string, emit: (event: BusEvent) => void): void {
  if (turn === undefined) return;
  turn.preempted = true;
  emit({ type: "turn_interrupted", agentId, ...(turn.conversation !== undefined ? { conversation: turn.conversation } : {}), ...(turn.turnId ? { turnId: turn.turnId } : {}), reason });
  turn.controller.abort();
}
