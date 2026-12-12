/**
 * A routine run that reached the upper bound on its wait for what it was owed (INV-2973, work-owed.ts).
 *
 * The bound is not a verdict on the routine: a fork that runs long is not a failure. So the run ends as `interrupted` —
 * not counted toward pausing the routine (routine-runs.ts) — and the reason says what it was still waiting for, so the
 * owner who reads it under Needs you knows a result may still arrive in the routine's conversation.
 */

import { INTERRUPTED } from "./routine-runs.ts";
import type { Owed } from "./work-owed.ts";

/** What a run was still owed when it stopped waiting, in words. */
export function stillOwedWords(owed: Owed): string {
  const parts = [
    ...owed.ledger.map(item => item.slice(0, item.indexOf(":") === -1 ? undefined : item.indexOf(":"))),
    ...Array.from({ length: owed.approvals }, () => "consent"),
    ...owed.awaiting,
    ...Array.from({ length: owed.queued }, () => "message"),
  ];
  const counts = new Map<string, number>();
  for (const part of parts) counts.set(part, (counts.get(part) ?? 0) + 1);
  return [...counts].map(([what, n]) => (n === 1 ? `a ${what}` : `${n} ${what}s`)).join(", ") || "related work";
}

/** The run's end once it stopped waiting at the bound. */
export function boundedEnd<T extends { result: string; reason?: string; code?: string }>(end: T, owed: string): T & { result: "failed"; code: string; reason: string } {
  return {
    ...end,
    result: "failed",
    code: INTERRUPTED,
    reason: `stopped waiting for ${owed} it started (a fork that runs long is not a failure); whatever comes back arrives in the routine's conversation, outside this run`,
  };
}
