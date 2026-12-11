/**
 * The page hears that an approval ended from the gate, and from nowhere else (INV-2849).
 *
 * `approval_settled` used to be sent by the path a person's click takes (approval-answer.ts) and by the Outbox's
 * answer. An approval that ended any other way — the hour's expiry, a fork's or an engine's wait giving up, a
 * cancelled work, a removed agent — sent nothing, and its card stayed up until something else made the page
 * read again. Here it is sent for every settlement the gate tells, with how it ended.
 */

import { type ApprovalEnding, type ApprovalSettlement, unreachable } from "../host/approval-ending.ts";
import type { PolicyGate } from "../host/policy.ts";
import type { ApprovalPendingEvent } from "./page-protocol.ts";
import type { PendingApproval } from "../host/policy.ts";

export function pendingEvent(approval: PendingApproval): ApprovalPendingEvent {
  const { id, agentId, agentName, description, runLater, action, why, taskLevel } = approval;
  return { type: "approval_pending", id, agentId, agentName, description,
    ...(runLater !== undefined ? { runLater } : {}), ...(action !== undefined ? { action } : {}),
    ...(why !== undefined ? { why } : {}), ...(taskLevel !== undefined ? { taskLevel } : {}) };
}

export interface ApprovalSettledEvent {
  type: "approval_settled";
  id: string;
  agentId: string;
  /** `expired`: nobody answered in time. `withdrawn`: what it was for ended first. Neither is a person's refusal. */
  how: ApprovalEnding["how"];
  scope?: "once" | "session" | "always";
}

export function settledEvent({ approval, ending }: ApprovalSettlement): ApprovalSettledEvent {
  const event = { type: "approval_settled" as const, id: approval.id, agentId: approval.agentId, how: ending.how };
  switch (ending.how) {
    case "allowed":
      return { ...event, scope: ending.scope };
    case "refused":
    case "expired":
    case "withdrawn":
      return event;
    default:
      return unreachable(ending);
  }
}

/** Sends `approval_settled` for every ending from now on; the function returned stops it. */
export function broadcastSettlements(policy: Pick<PolicyGate, "settlements">, broadcast: (event: ApprovalSettledEvent) => void): () => void {
  return policy.settlements.on(settlement => broadcast(settledEvent(settlement)));
}
