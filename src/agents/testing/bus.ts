/**
 * A bus for a test, with a stand-in for the turn runner.
 *
 * The bus's runner returns how its turn ended (INV-2850), and nothing else is read as an ending. A
 * test's stand-in is usually a body with no ending to speak of — it records what it was given and
 * returns — so this is the one place that says what that means: a body that returns nothing ran to
 * its end, or was interrupted when it had been asked to end. One that returns an outcome is handed
 * through as it is; one that throws failed, as any runner's throw does.
 */
import { AgentBus, type TurnRunner } from "../bus.ts";
import { stepInterrupt } from "../step-interrupt.ts";
import { COMPLETED, interrupted, type TurnOutcome } from "../turn-outcome.ts";

export type StandIn = (...turn: Parameters<TurnRunner>) => Promise<TurnOutcome | void> | TurnOutcome | void;

export function standIn(body: StandIn): TurnRunner {
  // As the host's runner (turn-run.ts): a turn that was asked to end and then left ended as that request says.
  return async (...turn) => (await body(...turn)) ?? (turn[2].aborted ? interrupted(stepInterrupt(turn[2]).request) : COMPLETED);
}

type Rest = ConstructorParameters<typeof AgentBus> extends [unknown, unknown, ...infer R] ? R : never;

export class TestBus extends AgentBus {
  constructor(registry: ConstructorParameters<typeof AgentBus>[0], runner: StandIn, ...rest: Rest) {
    super(registry, standIn(runner), ...rest);
  }
}
