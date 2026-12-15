/**
 * Telling a turn that is stuck from one that is merely long.
 *
 * A turn ran up to four hundred rounds and then ended with a note saying the agent was "probably
 * looping". Two things were wrong with that. The diagnosis was a guess — a genuinely long task looks
 * identical from there — and there was no continuation, so the work was abandoned at the limit with
 * whatever it had done left half-finished.
 *
 * Both are now answerable because the agent keeps state that says what it is trying to do
 * ([durable.ts](durable.ts)). So:
 *
 *   - **Bound repeats independently of the round limit.** Observations may vary without any
 *     change we can verify. They can use the existing repeat budget inside the turn.
 *   - **At the limit, the two cases are distinguished and reported differently.** A loop is stopped
 *     with the repeated call quoted, which is worth more than any adjective. Real progress means the
 *     turn hit a *budget*, not a wall, and is continued rather than abandoned.
 *
 * Continuation is deliberately conservative. An agent that continues itself is the exact shape the
 * wake-rate limit exists to catch, so a continuation goes through the same policy gate as any other
 * wake, is only granted while progress is actually being made, and is bounded anyway. A turn that
 * continues forever is worse than one that stops, because it stops *visibly*.
 */

import { envNumber } from "../config.ts";
import { createHash } from "node:crypto";
import type { DurableState } from "./durable.ts";
import type { ToolOutcome } from "./tool-outcome.ts";

export interface RoundRecord {
  signatures: readonly string[];
  stateHash: string;
  /** Distinct outcomes of actual calls, keyed by the operation. */
  statuses?: readonly string[];
  /** Ephemeral successful observations, used only inside the current turn budget. */
  resultHash?: string;
}

/** Distinguish what actually ran from a repeated refusal, skip or replay. */
export class RoundOutcomes {
  private readonly states = new Set<string>();
  private readonly fresh = new Set<string>();

  record(id: string, name: string, input: unknown, outcome: ToolOutcome) {
    if (outcome.approval || outcome.unavailable || outcome.outcome === "refused") return;
    const state = outcome.processStatus ?? outcome.outcome ?? (outcome.isError ? "failed" : "ok");
    this.states.add(signatureOf(name, input) + ":" + state);
    if (state === "ok" && !outcome.isError) this.fresh.add(id);
  }

  finish(results: readonly { tool_use_id: string; content?: unknown }[]) {
    const values = results.filter(r => this.fresh.has(r.tool_use_id)).map(r => r.content);
    return { statuses: [...this.states].sort(), resultHash: values.length ? digest(values) : undefined };
  }
}

function digest(values: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 16);
}

/** A goal compares work, independent of batch order, repeat counts and output bytes. */
export function activityHash(rounds: readonly RoundRecord[]): string {
  return digest([...new Set(rounds.flatMap(r => [...r.signatures, ...(r.statuses ?? [])]))].sort());
}

function statusChanged(rounds: readonly RoundRecord[]): boolean {
  return new Set(rounds.flatMap(r => r.statuses?.length ? [r.statuses.join(",")] : [])).size > 1;
}

/**
 * The signature of a tool call.
 *
 * Name plus a hash of the input, because the input is what distinguishes `bash: ls` from
 * `bash: rm -rf`. Keys are sorted so two identical calls whose arguments arrived in a different order
 * are recognised as identical — otherwise a loop would hide behind key ordering.
 */
export function signatureOf(tool: string, input: unknown): string {
  return `${tool}:${createHash("sha256").update(stableJson(input)).digest("hex").slice(0, 16)}`;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${stableJson(inner)}`).join(",")}}`;
}

/** A hash of the state that says what the agent is trying to do. Changes mean something moved. */
export function stateHashOf(state: DurableState): string {
  const shape = {
    plan: state.plan?.trim() ?? "",
    todos: (state.todos ?? []).map(item => `${item.status}:${item.text}`),
  };
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 16);
}

/**
 * How many consecutive rounds of the same single call count as a loop.
 *
 * Four rather than two, because a legitimate repeat exists: taking a screenshot, checking whether a
 * page finished loading, polling a build. Three of those in a row is patience; four with nothing else
 * happening and no change to what the agent says it is doing is a loop.
 */
const LOOP_THRESHOLD = envNumber("AGENTBOX_LOOP_ROUNDS", 4);

export interface LoopFinding {
  /** The call being repeated, for the message. An adjective is worth less than the actual call. */
  signature: string;
  rounds: number;
}

/**
 * Whether the recent rounds are one call repeating with nothing else moving.
 *
 * Four conditions, all required, because any one alone has a false positive:
 *
 *   - the same single signature in every recent round — varied work is not a loop;
 *   - no other tool called alongside it — an agent alternating two calls is doing something;
 *   - no execution status changed. A changing successful observation can use its existing repeat allowance;
 *   - the plan and todo list unchanged — an agent that ticked something off made progress, whatever
 *     its calls looked like.
 */
export function detectLoop(rounds: readonly RoundRecord[], repeatCeiling = 0): LoopFinding | undefined {
  if (rounds.length < LOOP_THRESHOLD) return undefined;
  const window = rounds.slice(-LOOP_THRESHOLD);

  const signatures = new Set(window.flatMap(round => round.signatures));
  if (signatures.size !== 1) return undefined;
  // A round with no calls at all is the model talking, which is not a loop.
  if (window.some(round => round.signatures.length === 0)) return undefined;

  const states = new Set(window.map(round => round.stateHash));
  if (states.size > 1 || statusChanged(window)) return undefined;

  // An observation may need several reads. Changed bytes can spend the existing
  // repeat allowance but cannot renew it, prove progress or authorize a fresh turn.
  if (window.at(-1)?.resultHash !== undefined &&
      new Set(window.flatMap(r => r.resultHash === undefined ? [] : [r.resultHash])).size > 1) {
    let count = 0;
    for (let i = rounds.length - 1; i >= 0 && count < repeatCeiling; i--) {
      count += rounds[i]!.signatures.filter(s => signatures.has(s)).length;
    }
    if (count < repeatCeiling) return undefined;
  }

  return { signature: [...signatures][0]!, rounds: window.length };
}

/**
 * Whether anything moved across the whole turn.
 *
 * Used at the round limit to decide between "stuck" and "out of budget". Deliberately generous: a
 * turn that changed its todo list once in four hundred rounds was making progress, slowly, and
 * abandoning it would throw that away. The narrow judgement is `detectLoop`'s job.
 */
export function hasProgressed(rounds: readonly RoundRecord[]): boolean {
  if (rounds.length === 0) return false;
  const states = new Set(rounds.map(round => round.stateHash));
  if (states.size > 1 || statusChanged(rounds)) return true;
  // No state change: progress is then whether the work itself varied, since an agent doing many
  // different things without a todo list is still working.
  const signatures = new Set(rounds.flatMap(round => round.signatures));
  return signatures.size > 1;
}

export type LimitOutcome =
  /** Stuck. Say what the loop was and stop. */
  | { kind: "looping"; finding: LoopFinding }
  /** Working, and out of rounds. Worth continuing. */
  | { kind: "progressing" }
  /** Neither: it ran out of rounds without repeating and without changing anything. */
  | { kind: "inconclusive" };

export function classifyLimit(rounds: readonly RoundRecord[]): LimitOutcome {
  const loop = detectLoop(rounds);
  if (loop !== undefined) return { kind: "looping", finding: loop };
  return hasProgressed(rounds) ? { kind: "progressing" } : { kind: "inconclusive" };
}

/**
 * How many times one piece of work may continue past the round limit.
 *
 * Bounded even though continuation already requires progress, because "progress" is a heuristic and a
 * heuristic that gates an unbounded loop is an unbounded loop. Three continuations is 1,600 rounds,
 * which is far past any task that was going to finish.
 */
export const MAX_CONTINUATIONS = envNumber("AGENTBOX_MAX_CONTINUATIONS", 3);

/** What the agent is told when its turn is continued rather than ended. */
export function continuationPrompt(round: number, continuation: number, uncounted = false): string {
  return [
    `You have used ${round} tool rounds, which is the limit for one turn, and you were still making`,
    `progress — so this is a fresh turn rather than a failure. This is continuation ${continuation}`,
    uncounted ? "; the work goes on while it makes progress." : `of at most ${MAX_CONTINUATIONS}.`,
    "",
    "Your plan and todo list are in your instructions above and are unchanged; the earlier part of",
    "the conversation may have been summarised. Pick up from the first item that is not done.",
    "",
    uncounted
      ? "Fresh turns need new calls, execution statuses or plan and todo changes. Changing output alone cannot renew the budget."
      : "If the work will not fit in the remaining continuations, stop and say what is left instead of",
    ...(uncounted ? [] : ["starting something you cannot finish."]),
  ].join("\n");
}

/** What the transcript says when a loop was detected, whether early or at the limit. */
export function loopReport(finding: LoopFinding, round: number): string {
  const tool = finding.signature.split(":")[0] ?? "a tool";
  return [
    `Stopping: the last ${finding.rounds} rounds all made the same \`${tool}\` call with the same`,
    `arguments. No change in plan, todos or execution status was observed. The repeat limit`,
    `was reached at round ${round}.`,
    "",
    "Say what you were trying to achieve with that call and what you expected it to change. If it",
    "needs something you do not have, say so rather than repeating it.",
  ].join("\n");
}
