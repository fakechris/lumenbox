/**
 * How a turn closed, as the one value everything after it reads (INV-2850, INV-3423).
 *
 * The turn loop says how it closed in words — the `how` and category of its ledger line. This is the one reading of
 * those words as a `TurnOutcome`: the turn writes it on its end line with the work and the task it was for, and the
 * runner hands the same reading to the bus. It imports no turn code, so the turn itself can use it.
 */
import { stepInterrupt, SEND_NOW, PERSON_STOP } from "../agents/step-interrupt.ts";
import { interrupted, notStarted, NOTHING_TO_RUN_REASON, type TurnOutcome } from "../agents/turn-outcome.ts";

/** How the turn loop closed itself: the `how` and category of its ledger line, and what it was for. Absent when it never opened. */
export interface TurnEnd { how: string; category?: string; workId?: string; taskId?: string }

export class TurnAborted extends Error {
  constructor() {
    super("Turn aborted");
    this.name = "TurnAborted";
  }
}

// throwIfAborted() throws the signal's reason verbatim, including during work preparation.
// A provider failure with the same words, or a deadline on another signal, is still a failure.
export function turnError(error: unknown, signal: AbortSignal): unknown {
  return signal.aborted && signal.reason === PERSON_STOP && error === signal.reason ? new TurnAborted() : error;
}

const AS_COMPLETED = new Set(["done", "silent", "waiting_confirmation", "empty_output"] as const);
const BUDGETS = new Set(["turn_budget", "goal_budget", "spend_limit", "rounds"] as const);
const among = <T extends string>(set: ReadonlySet<T>, value: string | undefined): value is T => (set as ReadonlySet<string | undefined>).has(value);

/** A turn that was asked to end: by whoever is on record as having asked, a person when the loop said so, the host otherwise. */
export const abortedOutcome = (signal: AbortSignal, category?: string): TurnOutcome =>
  interrupted(stepInterrupt(signal).request ?? (category === "person" ? { by: "person", reason: "stopped" } : undefined));

/** The outcome of a turn that returned, from how it said it closed. */
export function outcomeOfEnd(end: TurnEnd | undefined, signal: AbortSignal): TurnOutcome {
  // It returned before it opened: nothing was in it, or the check it was for no longer stands.
  if (end === undefined) return notStarted("nothing-to-run", NOTHING_TO_RUN_REASON);
  if (among(AS_COMPLETED, end.how)) return { how: "completed", as: end.how };
  if (end.how === "incomplete") {
    if (end.category === SEND_NOW) return { how: "interrupted", by: "send_now" };
    // The policy gate refused the next model call because a person had stopped the agent.
    if (end.category === "person") return { how: "interrupted", by: "person" };
    if (among(BUDGETS, end.category)) return { how: "budget", which: end.category };
    if (end.category === "tool_unavailable") return { how: "completed", as: "tool_unavailable" };
  }
  // The loop closed as aborted or failed and then returned instead of throwing: read as what it said.
  if (end.how === "aborted") return abortedOutcome(signal, end.category);
  return { how: "failed", class: end.category ?? "unknown", error: `the turn closed as ${end.how}` };
}

/**
 * The one word kept on a person's answer for how the turn given it ended (INV-3423). `completed` only for a turn that ran to
 * its own end and said so or chose silence; a turn that ended asking, empty or without a tool is named by that, and every
 * other ending by its kind — so "completed" never has to be read twice.
 */
export function endWord(outcome: TurnOutcome): string {
  return outcome.how !== "completed" ? outcome.how : outcome.as === "done" || outcome.as === "silent" ? "completed" : outcome.as;
}
