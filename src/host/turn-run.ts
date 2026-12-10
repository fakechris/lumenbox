/**
 * A turn's ending, turned into the value the bus is handed (INV-2850).
 *
 * The turn loop says how it closed in one place — the `how` and category its ledger line gets —
 * and leaves by returning or by throwing. This is the one place that reads the two together: what
 * the loop said, what it threw, and who had asked it to end. Nothing above it swallows an
 * interruption into a plain return, and nothing below the bus has to guess from a rejection.
 */
import { stepInterrupt, SEND_NOW } from "../agents/step-interrupt.ts";
import { failed, interrupted, notStarted, type TurnOutcome } from "../agents/turn-outcome.ts";
import { classifyFailureOf } from "./failure-taxonomy.ts";
import { TurnAborted } from "./turn.ts";

/** How the turn loop closed itself: the `how` and category of its ledger line. Absent when it never opened. */
export interface TurnEnd { how: string; category?: string }

const AS_COMPLETED = new Set(["done", "silent", "waiting_confirmation", "empty_output"] as const);
const BUDGETS = new Set(["turn_budget", "goal_budget", "spend_limit", "rounds"] as const);
const among = <T extends string>(set: ReadonlySet<T>, value: string | undefined): value is T => (set as ReadonlySet<string | undefined>).has(value);

/** The outcome of a turn that returned, from how it said it closed. */
export function outcomeOfEnd(end: TurnEnd | undefined, signal: AbortSignal): TurnOutcome {
  // It returned before it opened: nothing was in it, or the check it was for no longer stands.
  if (end === undefined) return notStarted("nothing-to-run", "the turn returned before it opened");
  if (among(AS_COMPLETED, end.how)) return { how: "completed", as: end.how };
  if (end.how === "incomplete") {
    if (end.category === SEND_NOW) return { how: "interrupted", by: "send_now" };
    // The policy gate refused the next model call because a person had stopped the agent.
    if (end.category === "person") return { how: "interrupted", by: "person" };
    if (among(BUDGETS, end.category)) return { how: "budget", which: end.category };
    if (end.category === "tool_unavailable") return { how: "completed", as: "tool_unavailable" };
  }
  // The loop closed as aborted or failed and then returned instead of throwing: read as what it said.
  if (end.how === "aborted") return end.category === "person" ? { how: "interrupted", by: "person" } : interrupted(stepInterrupt(signal).request);
  return { how: "failed", class: end.category ?? "unknown", error: `the turn closed as ${end.how}` };
}

/**
 * Runs the turn loop and returns how it ended. `note` is told the failure, or nothing when the turn was
 * not cut short: the exception list's line for this conversation. An interruption is not on that list.
 */
export async function runForOutcome(signal: AbortSignal, run: (onEnd: (end: TurnEnd) => void) => Promise<void>, note: (error?: unknown) => void): Promise<TurnOutcome> {
  let end: TurnEnd | undefined;
  try {
    await run(said => { end = said; });
  } catch (error) {
    const closed = end as TurnEnd | undefined;
    if (error instanceof TurnAborted) {
      // A person's Stop is known to the loop itself (it saw the flag when the signal aborted); any other interruption by who asked.
      return closed?.category === "person" ? { how: "interrupted", by: "person" } : interrupted(stepInterrupt(signal).request);
    }
    note(error);
    return failed(error, closed?.category ?? classifyFailureOf(error));
  }
  note();
  return outcomeOfEnd(end, signal);
}
