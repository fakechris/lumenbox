/**
 * Upward consent bubbling for implicit fork children (INV-2603, docs/116 §2.3).
 *
 * A fork child never speaks directly to a person (docs/42), yet it works inside the same sandbox
 * authority boundary as its parent (docs/22). When a child invokes a gated tool or connector that
 * hits PolicyGate, instead of failing immediately or parking a dead approval on `fork/*`, the
 * approval is surfaced on the parent's `Needs you` queue (`harnessResumes: true`), the child enters
 * `waiting`, and this helper waits until the approval ends, the fork is stopped, or the wait runs out
 * of time — mirroring `delegated-consent.ts`.
 *
 * The child is told how the approval ended by the gate's settlement for that approval (INV-2849), and
 * repeats its call only when it was allowed. It used to ask the gate again and read a fresh approval
 * as "refused": the second of two children waiting on one card heard "denied" after the person allowed
 * it, and every refusal left a second card behind.
 */

import { type ApprovalEnding, unreachable } from "./approval-ending.ts";
import { outcomeOf } from "./approval-waiter.ts";
import { PERMISSION_POLL_MS, PERMISSION_WAIT_MS } from "./mcp-face.ts";
import type { PendingApproval, PolicyDecision, PolicyGate, PolicyRequest } from "./policy.ts";
import type { ToolContext } from "./tools.ts";

export type ForkConsentVerdict =
  | { allow: true; inputExpiresAt?: number }
  | { allow: false; reason: string; timedOut?: boolean; cancelled?: boolean };

const BY = "fork-consent";

export async function awaitForkConsent(
  policy: PolicyGate,
  request: Extract<PolicyRequest, { kind: "tool" }>,
  initial: Extract<PolicyDecision, { allow: false }> & { approval: PendingApproval },
  context: ToolContext
): Promise<ForkConsentVerdict> {
  const child = context.conversation!;
  const forks = context.pendingWork?.forks;
  const approval = initial.approval, askedAt = Date.now();
  const wait = policy.settlements.wait(approval);
  const timedOut = (): ForkConsentVerdict => {
    forks?.resumed(context.agent.id, child, "timed-out");
    return { allow: false, timedOut: true, reason: `Blocked: approval for ${request.tool} timed out waiting for a person. Report HANDOFF status "blocked" with this reason.` };
  };
  const stopped = (): ForkConsentVerdict => ({ allow: false, reason: "Work cancelled while waiting for approval.", cancelled: true });

  forks?.waiting(context.agent.id, child, approval.description, approval.id);

  try {
    const outcome = await outcomeOf(wait, {
      pollMs: context.forkConsentOptions?.pollMs ?? PERMISSION_POLL_MS,
      waitMs: context.forkConsentOptions?.waitMs ?? PERMISSION_WAIT_MS,
      cancelled: () => context.signal?.aborted === true,
    });
    switch (outcome.how) {
      case "cancelled":
        policy.end(approval.id, { how: "withdrawn", why: "turn-stopped", by: BY, reason: "Work cancelled" });
        return stopped();
      case "timed-out":
        policy.end(approval.id, { how: "expired", by: BY, reason: "nobody answered in time; the fork call was not made" });
        return timedOut();
      case "allowed":
        return repeated(policy, request, wait, outcome, context);
      case "refused":
        forks?.resumed(context.agent.id, child, "denied");
        return { allow: false, reason: `Blocked: approval for ${request.tool} was denied by a person${outcome.reason ? ` (${outcome.reason})` : ""}. Report HANDOFF status "blocked" with this reason.` };
      case "expired":
        return timedOut();
      case "withdrawn":
        forks?.resumed(context.agent.id, child, "withdrawn");
        return stopped();
      default:
        return unreachable(outcome);
    }
  } catch (error) {
    policy.end(approval.id, { how: "withdrawn", why: "wait-failed", by: BY, reason: "fork consent wait failed" });
    forks?.resumed(context.agent.id, child, "error");
    return {
      allow: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    context.waitedOnPerson?.(Date.now() - askedAt);
    wait.leave();
  }
}

/** The approval was allowed: the child's call is made again, on its own wait. Anything the gate now refuses is said as that, never as the person's answer. */
function repeated(
  policy: PolicyGate,
  request: Extract<PolicyRequest, { kind: "tool" }>,
  wait: ReturnType<PolicyGate["settlements"]["wait"]>,
  allowed: Extract<ApprovalEnding, { how: "allowed" }>,
  context: ToolContext
): ForkConsentVerdict {
  const before = new Set(policy.pending().map(item => item.id));
  const recheck = policy.check({ ...request, waited: wait });
  if (recheck.allow) {
    context.pendingWork?.forks?.resumed(context.agent.id, context.conversation!, "approved");
    return { allow: true, ...(recheck.inputExpiresAt !== undefined ? { inputExpiresAt: recheck.inputExpiresAt } : {}) };
  }
  // A request this repeat opened is for a call that is not being made: taken back, so no card is left for it.
  if (recheck.approval !== undefined && !before.has(recheck.approval.id)) {
    policy.end(recheck.approval.id, { how: "withdrawn", why: "wait-failed", by: BY, reason: "the fork call it was for is not being made" });
  }
  context.pendingWork?.forks?.resumed(context.agent.id, context.conversation!, "blocked");
  return {
    allow: false,
    reason: `Blocked: ${allowed.by} allowed ${request.tool}, but the gate did not let the call through (${recheck.reason}). Report HANDOFF status "blocked" with this reason.`,
  };
}
