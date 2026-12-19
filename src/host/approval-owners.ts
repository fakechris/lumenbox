/**
 * An approval ends with what it was for (INV-2849).
 *
 * A waiting approval belongs to an agent, and often to a piece of work or a turn. When that owner goes, the
 * approval is withdrawn through the gate's one exit (`PolicyGate.end`), so every surface that shows it hears
 * it once and the record says what happened. A removed agent's approvals used to stay listed under Needs you
 * until the hour ran out, under an id nobody could open, and were then written down as refused.
 *
 * Whoever removes the owner says so here. Nothing is read off an agent's absence from the roster: an approval
 * may be asked under an id that never was an agent (the tool door asks as `mcp:<person>`).
 *
 * What nobody answered in the time it may wait (approval-wait.ts `staleApprovals`) is ended here too: expired,
 * by the host, which is not a refusal and is not recorded as one.
 */

import { sameRequest, type CurrentWork } from "../agents/work-attention.ts";
import type { TaskStore } from "./tasks.ts";
import type { Withdrawal } from "./approval-ending.ts";
import { staleApprovals } from "./approval-wait.ts";
import type { PendingApproval, PolicyGate } from "./policy.ts";

type Gate = Pick<PolicyGate, "pending" | "end">;

/** Withdraws every waiting approval `owned` picks; the ids it ended. */
export function withdrawApprovals(policy: Gate, owned: (approval: PendingApproval) => boolean, why: Withdrawal, by: string, reason?: string): string[] {
  return policy
    .pending()
    .filter(owned)
    .filter(approval => policy.end(approval.id, { how: "withdrawn", why, by, ...(reason !== undefined ? { reason } : {}) }))
    .map(approval => approval.id);
}

/** An agent was removed: nothing it asked for is going to be done. */
export function withdrawApprovalsOf(policy: Gate, agentId: string, by: string): string[] {
  return withdrawApprovals(policy, approval => approval.agentId === agentId, "agent-removed", by);
}

/**
 * Once a minute: the approvals that waited longer than they may are expired, each through the gate, so the page
 * and the record hear it. The ids it ended.
 */
export function sweepApprovals(policy: Gate, now: number, log?: (line: string) => void): string[] {
  const expired: string[] = [];
  for (const stale of staleApprovals(policy.pending(), now)) {
    if (!policy.end(stale.id, { how: "expired", by: "host", reason: stale.reason })) continue;
    expired.push(stale.id);
    log?.(`approval ${stale.id.slice(0, 8)} (${stale.agentName}) expired: ${stale.reason}`);
  }
  return expired;
}

/** A generic "go ahead" cannot resume an answered request. A board status alone
 * says nothing about that: the turn may still be working, or parked on a decision.
 * Explicit continuations (including drafts) settle through their own owners. */
export function followApprovalOwners(policy: Gate, tasks: Pick<TaskStore, "onWorkChange" | "list"> | undefined, parked: (id: string) => boolean): void {
  if (!tasks) return;
  const close = (work?: CurrentWork) => {
    if (work?.status !== "answered") return;
    withdrawApprovals(policy, a => !!a.returnTo && sameRequest(a.returnTo.work, work) &&
      !a.harnessResumes && !parked(a.id), "work-closed", "host");
  };
  tasks.onWorkChange(task => close(task.workRoot?.state));
  // An earlier process may have stopped after saving the answer but before withdrawal.
  if (policy.pending().length) for (const task of tasks.list()) close(task.workRoot?.state);
}
