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

/**
 * A routine run's result from how its turns ended (the turn ledger): a turn that failed or was
 * aborted fails the run; one that stopped itself — the call budget, the loop detector — leaves it
 * partial; a turn that ended with nothing to say ended, which is done.
 */
export function routineResult(ends: readonly { how: string; category?: string }[]): RunResult {
  if (ends.some(end => end.how === "failed" || end.how === "aborted")) return "failed";
  if (ends.some(end => end.how === "incomplete")) return "partial";
  return "done";
}

/** Why a routine run that was not done came out that way, in one line for its run history (INV-1665). */
export function routineReason(ends: readonly { how: string; category?: string }[]): string | undefined {
  const end = ends.find(e => e.how === "failed" || e.how === "aborted") ?? ends.find(e => e.how === "incomplete");
  if (end === undefined) return undefined;
  if (end.category === SEND_NOW) return "its turn yielded to a person's Send now";
  const what = end.how === "failed" ? "its turn failed" : end.how === "aborted" ? "its turn was stopped" : "its turn stopped itself before finishing";
  return end.category !== undefined ? `${what} (${end.category})` : what;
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
  turns: { turnsOf(messageId: string): { ids: Set<string>; ends: { how: string; category?: string; modelFailure?: string }[] } } | undefined,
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
  const failures = ends.filter(end => end.how !== "done" && end.how !== "completed");
  const modelFailure = failures.length === 1 && failures[0]?.how === "failed" ? failures[0].modelFailure : undefined;
  return { result: routineResult(ends), ...(modelFailure ? { modelFailure } : {}), ...(reason !== undefined ? { reason } : {}), tokens };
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
