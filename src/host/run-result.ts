/**
 * How a run of many parts, or an unattended turn, came out (INV-1404): `done`, `partial` or
 * `failed`, with the counts behind the word.
 *
 * "Done" used to cover "done except for the two that were not": a fan-out plan was committed
 * done unless every item failed, and a routine's record said only whether its result was
 * delivered. A person reading a board, a metric or a side door's status needs the middle word,
 * because the response to partial — look at what was left — is not the response to done or to
 * failed.
 */

import { SEND_NOW } from "../agents/step-interrupt.ts";
import { unhandled, type TurnOutcome } from "../agents/turn-outcome.ts";
import { NEEDS_THIS_COMPUTER, takeRoutineRefusal } from "./local-routine.ts";

export type RunResult = "done" | "noop" | "partial" | "blocked" | "unreported" | "failed";

/** Only real success outcomes clear historical routine exceptions and failure streaks (INV-2958). */
export function isRoutineSuccess(result: string | undefined): boolean {
  return result === "done" || result === "noop";
}

export type PlanResult = "done" | "partial" | "failed";

export interface RunCounts {
  result: PlanResult;
  doneCount: number;
  notDoneCount: number;
}

/** A plan's result from its items: all done is done, none done is failed, anything between is partial. */
export function planResult(items: readonly { status: string }[]): RunCounts {
  const doneCount = items.filter(item => item.status === "done").length;
  const notDoneCount = items.length - doneCount;
  const result: PlanResult = items.length === 0 || notDoneCount === 0 ? "done" : doneCount === 0 ? "failed" : "partial";
  return { result, doneCount, notDoneCount };
}

/** One turn's end, as the turn ledger hands it over (resume.ts `RunEnd`). */
type End = { how: string; category?: string; outcome?: TurnOutcome };

/** What one turn's end makes of the run. `undefined`: the turn was handed on, and its successor's end is the one that counts. */
function endResult(end: End): RunResult | undefined {
  const outcome = end.outcome;
  if (outcome === undefined) return legacyEndResult(end);
  switch (outcome.how) {
    case "completed": return outcome.as === "tool_unavailable" ? "partial" : "done";
    case "budget": return "partial";
    case "interrupted": return outcome.by === "send_now" ? "partial" : "failed";
    case "failed": case "preempted": return "failed";
    // Nothing ran under this end: the run did not say how it went.
    case "not_started": return "unreported";
    default: return unhandled(outcome);
  }
}

/**
 * A line written before end lines carried an outcome (INV-3423): read by the words it was written with, and only the
 * ones the turn loop itself wrote. A turn handed on to a resumption says nothing. Any other word is one this reading
 * does not know, and a run that ended in it has not said how it went.
 */
function legacyEndResult(end: End): RunResult | undefined {
  if (end.how === "failed" || end.how === "aborted") return "failed";
  if (end.how === "incomplete") return "partial";
  if (end.how === "done" || end.how === "silent" || end.how === "waiting_confirmation" || end.how === "empty_output") return "done";
  return end.how === "resumed" || end.how === "continued" ? undefined : "unreported";
}

const WORST: readonly RunResult[] = ["failed", "partial", "unreported", "done"];

/**
 * A routine run's result from the outcomes its turns wrote as they ended (the turn ledger): any turn that failed or was
 * cut short fails the run; one that stopped itself at a budget, or yielded to a Send now, leaves it partial; an end this
 * does not know leaves it unreported, for its owner to look at; otherwise it is done. Done is something a turn wrote: a run
 * with no end on record — no ledger, a turn still open, a line lost — is unreported, since nothing says it ran to its end.
 * (A run that never started is told apart before this is asked: routine-start.ts.)
 */
export function routineResult(ends: readonly End[]): RunResult {
  const results = ends.map(endResult).filter(result => result !== undefined);
  return results.length === 0 ? "unreported" : WORST.find(result => results.includes(result)) ?? "done";
}

/** Why a routine run that was not done came out that way, in one line for its run history (INV-1665). */
export function routineReason(ends: readonly End[]): string | undefined {
  const of = (result: RunResult) => ends.find(end => endResult(end) === result);
  const end = of("failed") ?? of("partial");
  if (end === undefined) return undefined;
  const outcome = end.outcome;
  if (end.category === SEND_NOW || (outcome?.how === "interrupted" && outcome.by === "send_now")) return "its turn yielded to a person's Send now";
  const stopped = outcome !== undefined ? outcome.how === "interrupted" || outcome.how === "preempted" : end.how === "aborted";
  const what = endResult(end) === "partial" ? "its turn stopped itself before finishing" : stopped ? "its turn was stopped" : "its turn failed";
  const detail = end.category ?? (outcome?.how === "interrupted" && outcome.by === "host" ? outcome.reason : undefined);
  return detail !== undefined ? `${what} (${detail})` : what;
}

/** The sentence a header or a line carries. */
export function describeRunResult(counts: RunCounts): string {
  if (counts.result === "done") return `done (${counts.doneCount} of ${counts.doneCount + counts.notDoneCount})`;
  if (counts.result === "failed") return `failed (none of ${counts.notDoneCount} done)`;
  return `partial (${counts.doneCount} done, ${counts.notDoneCount} not done)`;
}

/**
 * How one routine run came out and what it cost, from the turns its own message set off (INV-2153) — the
 * ledger's ends for the result and its line (INV-1665), the usage log's rows of those turns for the tokens.
 * `forked`: the conversations of the forks those turns sent, and their forks', charged to the run as well
 * (INV-2641) — up to the moment this is read, so a fork still working in the background is counted so far.
 */
export function ownRun(
  turns: { turnsOf(messageId: string): { ids: Set<string>; ends: (End & { modelFailure?: string })[] } } | undefined,
  usage: { spentByTurns(turnIds: ReadonlySet<string>, onModel?: (model: string) => void): number; spentInConversations?(agentId: string, conversations: ReadonlySet<string>, sinceMs: number): number },
  messageId: string,
  forked?: { agentId: string; conversations: ReadonlySet<string>; sinceMs: number },
  onModel?: (model: string) => void
): { result: RunResult; reason?: string; code?: string; modelFailure?: string; tokens: number } {
  const { ids, ends } = turns?.turnsOf(messageId) ?? { ids: new Set<string>(), ends: [] };
  const tokens = usage.spentByTurns(ids, onModel) + (forked !== undefined && forked.conversations.size > 0 ? usage.spentInConversations?.(forked.agentId, forked.conversations, forked.sinceMs) ?? 0 : 0);
  // A command on this computer it was refused (INV-2394): not done; the record names the command, the page says why in words.
  const local = takeRoutineRefusal(ids);
  if (local !== undefined) return { result: "partial", code: NEEDS_THIS_COMPUTER, reason: local.slice(0, 300), tokens };
  const reason = routineReason(ends);
  const failures = ends.filter(end => endResult(end) !== "done" && endResult(end) !== undefined);
  const modelFailure = failures.length === 1 && failures[0]?.how === "failed" ? failures[0].modelFailure : undefined;
  // A host built to keep no ledger (an episode on a bare stack) has no endings to read, by choice: as before, its run is done.
  // With a ledger, an end that is not there is not known, and says so.
  return { result: turns === undefined ? "done" : routineResult(ends), ...(modelFailure ? { modelFailure } : {}), ...(reason !== undefined ? { reason } : {}), tokens };
}

/** The conversations of every fork sent from a conversation since a moment, and of the forks those sent. */
export function forkedFrom(forks: readonly { parent: string; child: string; steps: readonly { at: string }[] }[], conversation: string, sinceMs: number): Set<string> {
  const found = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const fork of forks) {
      if (found.has(fork.child) || (fork.parent !== conversation && !found.has(fork.parent))) continue;
      if (Date.parse(fork.steps[0]?.at ?? "") < sinceMs) continue;
      found.add(fork.child);
      grew = true;
    }
  }
  return found;
}
