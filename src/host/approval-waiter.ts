/**
 * Waiting on one approval until it ends, the wait gives up, or its caller is stopped (INV-2849).
 *
 * A fork's and a delegated engine's consent waits (fork-consent.ts, delegated-consent.ts) used to poll the gate
 * for "is it still pending" and then ask the gate the question again to find out how it ended. Here the ending
 * arrives from the gate's one settlement, for this approval id: the waiter is told allowed, refused, expired or
 * withdrawn, and acts on that. The poll that is left only notices a stop and the wait's own time limit.
 */

import type { ApprovalEnding, ApprovalWait } from "./approval-ending.ts";

/** How a wait came out: the approval's own ending, or the waiter leaving first. */
export type WaitOutcome = ApprovalEnding | { how: "timed-out" } | { how: "cancelled" };

export interface WaitOptions {
  waitMs: number;
  pollMs: number;
  /** Asked at every poll: the turn was stopped, or the work was cancelled. */
  cancelled: () => boolean;
  now?: () => number;
}

/** Resolves when the approval ends or after `ms`, whichever is first, leaving no timer behind. */
function tick(wait: ApprovalWait, ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    void wait.ended.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Waits. A stop is noticed before an ending that arrived in the same poll, as it was before; the caller ends the approval it leaves. */
export async function outcomeOf(wait: ApprovalWait, options: WaitOptions): Promise<WaitOutcome> {
  const now = options.now ?? (() => Date.now());
  const deadline = now() + options.waitMs;
  let ending: ApprovalEnding | undefined;
  void wait.ended.then(how => {
    ending = how;
  });
  for (;;) {
    await tick(wait, Math.min(options.pollMs, Math.max(1, deadline - now())));
    if (options.cancelled()) return { how: "cancelled" };
    if (ending !== undefined) return ending;
    if (now() >= deadline) return { how: "timed-out" };
  }
}
