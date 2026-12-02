/**
 * Upward consent bubbling for implicit fork children (INV-2603, docs/116 §2.3).
 *
 * A fork child never speaks directly to a person (docs/42), yet it works inside the same sandbox
 * authority boundary as its parent (docs/22). When a child invokes a gated tool or connector that
 * hits PolicyGate, instead of failing immediately or parking a dead approval on `fork/*`, the
 * approval is surfaced on the parent's `Needs you` queue (`harnessResumes: true`), the child enters
 * `waiting`, and this helper polls until the person answers, the fork is cancelled, or the wait
 * expires — mirroring `delegated-consent.ts`.
 */

import { PERMISSION_POLL_MS, PERMISSION_WAIT_MS } from "./mcp-face.ts";
import type { PendingApproval, PolicyDecision, PolicyGate, PolicyRequest } from "./policy.ts";
import type { ToolContext } from "./tools.ts";

export type ForkConsentVerdict =
  | { allow: true; inputExpiresAt?: number }
  | { allow: false; reason: string; timedOut?: boolean; cancelled?: boolean };

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function awaitForkConsent(
  policy: PolicyGate,
  request: Extract<PolicyRequest, { kind: "tool" }>,
  initial: Extract<PolicyDecision, { allow: false }> & { approval: PendingApproval },
  context: ToolContext
): Promise<ForkConsentVerdict> {
  const child = context.conversation!;
  const forks = context.pendingWork?.forks;
  const pollMs = context.forkConsentOptions?.pollMs ?? PERMISSION_POLL_MS;
  const waitMs = context.forkConsentOptions?.waitMs ?? PERMISSION_WAIT_MS;
  const now = () => Date.now();
  const approval = initial.approval;
  const deadline = now() + waitMs;

  forks?.waiting(context.agent.id, child, approval.description, approval.id);

  try {
    while (now() < deadline) {
      if (context.signal?.aborted) {
        if (policy.pending().some(item => item.id === approval.id)) {
          policy.deny(approval.id, "fork-consent", "Work cancelled");
        }
        return { allow: false, reason: "Work cancelled while waiting for approval.", cancelled: true };
      }
      if (!policy.pending().some(item => item.id === approval.id)) {
        const recheck = policy.check(request);
        if (recheck.allow) {
          forks?.resumed(context.agent.id, child, "approved");
          return { allow: true, ...(recheck.inputExpiresAt !== undefined ? { inputExpiresAt: recheck.inputExpiresAt } : {}) };
        }
        if (recheck.approval !== undefined && recheck.approval.id !== approval.id) {
          policy.deny(recheck.approval.id, "fork-consent", "the person refused the fork call");
        }
        forks?.resumed(context.agent.id, child, "denied");
        return {
          allow: false,
          reason: `Blocked: approval for ${request.tool} was denied (${recheck.reason}). Report HANDOFF status "blocked" with this reason.`,
        };
      }
      await sleep(Math.min(pollMs, Math.max(1, deadline - now())));
    }
    if (policy.pending().some(item => item.id === approval.id)) {
      policy.deny(approval.id, "fork-consent", "nobody answered in time; the fork call was not made");
    }
    forks?.resumed(context.agent.id, child, "timed-out");
    return {
      allow: false,
      timedOut: true,
      reason: `Blocked: approval for ${request.tool} timed out waiting for a person. Report HANDOFF status "blocked" with this reason.`,
    };
  } catch (error) {
    if (policy.pending().some(item => item.id === approval.id)) {
      policy.deny(approval.id, "fork-consent", "fork consent wait failed");
    }
    forks?.resumed(context.agent.id, child, "error");
    return {
      allow: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}
