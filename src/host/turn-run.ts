/**
 * A turn's ending, turned into the value the bus is handed (INV-2850).
 *
 * The turn loop says how it closed in one place — the `how` and category its ledger line gets —
 * and leaves by returning or by throwing. This is the one place that reads the two together: what
 * the loop said, what it threw, and who had asked it to end. Nothing above it swallows an
 * interruption into a plain return, and nothing below the bus has to guess from a rejection.
 */
import { failed, type TurnOutcome } from "../agents/turn-outcome.ts";
import { classifyFailureOf } from "./failure-taxonomy.ts";
import { abortedOutcome, outcomeOfEnd, type TurnEnd } from "./turn-end.ts";
import { TurnAborted } from "./turn.ts";

export { outcomeOfEnd, type TurnEnd } from "./turn-end.ts";

/**
 * Runs the turn loop and returns how it ended. `note` is told that one outcome, and what the turn said it was for when
 * it got as far as closing itself: the exception list reads its line for this conversation from it.
 */
export async function runForOutcome(signal: AbortSignal, run: (onEnd: (end: TurnEnd) => void) => Promise<void>, note: (outcome: TurnOutcome, end?: TurnEnd) => void): Promise<TurnOutcome> {
  let end: TurnEnd | undefined;
  const told = (outcome: TurnOutcome): TurnOutcome => { note(outcome, end); return outcome; };
  try {
    await run(said => { end = said; });
  } catch (error) {
    const closed = end as TurnEnd | undefined;
    return told(error instanceof TurnAborted ? abortedOutcome(signal, closed?.category) : failed(error, closed?.category ?? classifyFailureOf(error)));
  }
  return told(outcomeOfEnd(end, signal));
}
