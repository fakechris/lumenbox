/**
 * Answering an approval, for the page (`POST /api/approve`, `/api/deny`), the client API
 * (`POST /api/v1/approvals/{id}`, INV-2214) and a chat (a card's button or a one-word reply,
 * INV-2342): one path, so what a phone or a chat answers is recorded and followed through exactly
 * as a click on the page is. Within `src/web` this file is the only one that settles an approval
 * (architecture-guard.test.ts); an Outbox draft's is settled by `outbox-answer.ts`.
 *
 * The gate records who answered (`decider`, auth.ts `deciderOf`: `user:<person>`, and for a device
 * `user:<person> device:<id>`), the page and the chat's card hear that it settled, and the agent is
 * told — unless the harness continues by itself (an extension's confirmation, INV-861) or the call
 * is parked and resumes on its own.
 */

import { MAIN_CONVERSATION } from "../agents/registry.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import type { ApprovalReply } from "../channels/commands.ts";
import { consentAnswered, consentRefusedTo } from "../channels/strings.ts";
import { approvedCallNotice } from "../host/approval-notice.ts";
import type { PendingApproval, PolicyGate } from "../host/policy.ts";

export interface ApprovalAnswerDeps {
  policy: Pick<PolicyGate, "pending" | "grant" | "deny">;
  /** A call parked on this approval resumes by itself once it is answered. */
  parked(id: string): boolean;
  broadcast(event: { type: "approval_settled"; id: string; agentId: string; how: "allowed" | "refused"; scope?: "once" | "session" | "always" }): void;
  deliverSystem(agentId: string, text: string, conversation: string, work?: WorkStamp): void;
}

/** Allows or refuses the approval `id`. False when it is not waiting (answered already, expired, or never). */
export function answerApproval(deps: ApprovalAnswerDeps, input: { id: string; allow: boolean; scope: "once" | "session" | "always"; reason?: string | undefined; decider: string }): boolean {
  const waiting: PendingApproval | undefined = deps.policy.pending().find(item => item.id === input.id);
  const parked = deps.parked(input.id);
  const answered = input.allow ? deps.policy.grant(input.id, input.decider, input.scope) : deps.policy.deny(input.id, input.decider, input.reason);
  if (!answered) return false;
  // The answer reaches the agent as a message, so it goes on by itself. It used to sit until the person typed
  // something — the strip even said so — which read as the approval not having worked (docs/41 §4, 2026-09-08).
  if (waiting !== undefined) {
    deps.broadcast({ type: "approval_settled", id: input.id, agentId: waiting.agentId, how: input.allow ? "allowed" : "refused", ...(input.allow ? { scope: input.scope } : {}) });
    // An extension's confirmation is continued by the harness itself (INV-861): the agent hears the result from there,
    // and a "go ahead" here would send it to retry nothing.
    if (waiting.harnessResumes !== true && !parked) {
      deps.deliverSystem(
        waiting.agentId,
        input.allow ? approvedCallNotice(waiting.description, input.scope) : `[The person refused it: ${waiting.description}. Do not retry it; do without, or say what cannot be done.]`,
        waiting.returnTo?.conversation ?? MAIN_CONVERSATION, waiting.returnTo?.work,
      );
    }
  }
  return true;
}

export interface ChatAnswerDeps extends ApprovalAnswerDeps {
  /** The roster person a chat identity belongs to; undefined for an identity nobody on the roster holds. */
  personOf(identity: string): { id: string } | undefined;
  /** Whether that person may answer this agent's approvals: the page's rule (a driver who may see the agent, INV-2083). */
  mayAnswer(agentId: string, personId: string): boolean;
}

/**
 * An answer from a chat, on the page's path. The decider is the person, and the door they answered
 * through: `user:<person> channel:<type>`, as a device is `user:<person> device:<id>`. An identity
 * nobody on the roster holds answers nothing — it is told why — because a decision nobody can be
 * named for is the gap this closes. `always` stands, as the card offers it (docs/manual/approvals.md).
 * Undefined when the approval is not waiting.
 */
export function answerFromChat(deps: ChatAnswerDeps, input: { approvalId: string; reply: ApprovalReply; identity: string }): string | undefined {
  const waiting = deps.policy.pending().find(item => item.id === input.approvalId);
  if (waiting === undefined) return undefined;
  const person = deps.personOf(input.identity);
  if (person === undefined) return consentRefusedTo("unlinked", waiting.agentName);
  if (!deps.mayAnswer(waiting.agentId, person.id)) return consentRefusedTo("not-yours", waiting.agentName);
  const allow = input.reply !== "deny";
  const decider = `user:${person.id} channel:${input.identity.split(":")[0] ?? "chat"}`;
  if (!answerApproval(deps, { id: input.approvalId, allow, scope: input.reply === "deny" ? "once" : input.reply, decider })) return undefined;
  return consentAnswered(input.reply, waiting.agentName);
}

/** The host refusing an approval nothing waits on any more, or one that waited a day (approval-wait.ts `staleApprovals`, INV-1622). */
export function expireApproval(policy: Pick<PolicyGate, "deny">, id: string, reason: string): boolean {
  return policy.deny(id, "host", reason, "approval-expired");
}
