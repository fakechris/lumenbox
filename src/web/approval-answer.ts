/**
 * Answering an approval, for the page (`POST /api/approve`, `/api/deny`), the client API
 * (`POST /api/v1/approvals/{id}`, INV-2214) and a chat (a card's button or a one-word reply,
 * INV-2342): one path, so what a phone or a chat answers is recorded and followed through exactly
 * as a click on the page is. Within `src/web` this file is the only one that settles an approval
 * (architecture-guard.test.ts); an Outbox draft's is settled by `outbox-answer.ts`.
 *
 * The gate records who answered (`decider`, auth.ts `deciderOf`: `user:<person>`, and for a device
 * `user:<person> device:<id>`) and tells everyone that it settled (approval-ending.ts; the page through
 * approval-broadcast.ts — nothing here announces it, INV-2849), and the work that asked is told — unless
 * the harness continues by itself (an extension's confirmation, INV-861), the call is parked and resumes
 * on its own, or no work asked (a routine's run: its next run finds the grant, INV-2873).
 */

import { MAIN_CONVERSATION } from "../agents/registry.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import type { ApprovalReply } from "../channels/commands.ts";
import { stepUpRequiredFor } from "./client-api/step-up.ts";
import { tr } from "../i18n/messages.ts";
import { consentAnswered, consentRefusedTo } from "../channels/strings.ts";
import { approvedCallNotice } from "../host/approval-notice.ts";
import { folderAnswerNote } from "../host/local-consent.ts";
import type { PendingApproval, PolicyGate } from "../host/policy.ts";

export interface ApprovalAnswerDeps {
  /** And where it records what was asked and answered: what a receipt is read from (INV-2707). */
  policy: Pick<PolicyGate, "pending" | "grant" | "deny" | "path">;
  /** A call parked on this approval resumes by itself once it is answered. */
  parked(id: string): boolean;
  deliverSystem(agentId: string, text: string, conversation: string, work?: WorkStamp, asked?: undefined, wordOf?: undefined, principal?: undefined, options?: { chatModel?: string; sourcesOf?: string }): void;
}

/** Allows or refuses the approval `id`. False when it is not waiting (answered already, expired, or never). */
/** `prefix`: "always" by the command's first words the card showed, not its exact text (a command on this computer, INV-2394). */
export function answerApproval(deps: ApprovalAnswerDeps, input: { id: string; allow: boolean; scope: "once" | "session" | "always"; reason?: string | undefined; decider: string; prefix?: boolean }): boolean {
  const waiting: PendingApproval | undefined = deps.policy.pending().find(item => item.id === input.id);
  // A request for a folder is answered only by the picker, in the app on that computer (this-computer-routes.ts): from here,
  // a phone or a chat, it can be put aside and never "allowed" — allowing would connect nothing (INV-2394).
  if (waiting?.local?.kind === "folder" && input.allow) return false;
  const parked = deps.parked(input.id);
  const answered = input.allow ? deps.policy.grant(input.id, input.decider, input.scope, { prefix: input.prefix === true }) : deps.policy.deny(input.id, input.decider, input.reason);
  if (!answered) return false;
  // The answer reaches the agent as a message, so it goes on by itself. It used to sit until the person typed
  // something — the strip even said so — which read as the approval not having worked (docs/41 §4, 2026-09-08).
  if (waiting !== undefined) {
    // An extension's confirmation is continued by the harness itself (INV-861): the agent hears the result from there,
    // and a "go ahead" here would send it to retry nothing.
    if (waiting.local?.kind === "folder") deps.deliverSystem(waiting.agentId, folderAnswerNote(undefined), waiting.local.conversation ?? MAIN_CONVERSATION);
    // The answer goes back to the work that asked (`returnTo`), the only record that anybody waits on it. A turn with no
    // work — a routine's run, a listener's — asked and ended; its answer stays on the record, where its next run's same
    // call finds the grant, and is not handed to whatever the main conversation is doing (INV-2873).
    else if (waiting.harnessResumes !== true && !parked && waiting.returnTo !== undefined) {
      deps.deliverSystem(
        waiting.agentId,
        input.allow ? approvedCallNotice(waiting.description, input.scope) : `[The person refused it: ${waiting.description}. Do not retry it; do without, or say what cannot be done.]`,
        waiting.returnTo.conversation, waiting.returnTo.work,
        // The turn this opens keeps what the asking turn read: an answer, a refusal too, is not a clean start (INV-3435).
        undefined, undefined, undefined, { ...(waiting.chatModel ? { chatModel: waiting.chatModel } : {}), ...(waiting.askingTurn ? { sourcesOf: waiting.askingTurn } : {}) },
      );
    }
  }
  return true;
}

/**
 * An agent's request for a folder, answered by the picker in the app (this-computer-routes.ts): allowed when a folder was
 * connected for the agent since it asked — what the list shows, never what a page claims — and put aside otherwise; the
 * agent is told which, in the conversation it asked in. False when it is not waiting.
 */
export function answerFolderRequest(deps: ApprovalAnswerDeps, input: { id: string; decider: string; connected: { name: string; path: string } | undefined }): boolean {
  const waiting = deps.policy.pending().find(item => item.id === input.id && item.local?.kind === "folder");
  if (waiting === undefined) return false;
  // The line it leaves names the folder (prototype B3): kept with the answer, so it outlives a later disconnect.
  const answered = input.connected !== undefined ? deps.policy.grant(input.id, input.decider, "once", { note: input.connected.name }) : deps.policy.deny(input.id, input.decider);
  if (!answered) return false;
  deps.deliverSystem(waiting.agentId, folderAnswerNote(input.connected), waiting.local?.conversation ?? MAIN_CONVERSATION);
  return true;
}

export interface ChatAnswerDeps extends ApprovalAnswerDeps {
  /** The roster person a chat identity belongs to; undefined for an identity nobody on the roster holds. */
  personOf(identity: string): { id: string } | undefined;
  /** Whether that roster person may answer this specific wait. */
  mayAnswer(approval: PendingApproval, personId: string): boolean;
  /** Organisation approvals must be answered by somebody on the roster. */
  rosterRequired?(): boolean;
  /** Whether a chat identity may drive at all: the door's own check (the channel manager's `mayDrive`). */
  mayDrive(identity: string): boolean;
}

/**
 * An answer from a chat, on the page's path (docs/manual/approvals.md, "In a chat").
 *
 * A sender who is a roster person answers as that person, through the door: `user:<person> channel:<type>`,
 * as a device is `user:<person> device:<id>`, under the page's rule. A sender nobody on the roster holds but
 * whom the door lets drive answers as the account, `channel:<identity>`, and `once` or `session` only: a
 * standing grant needs somebody the record can name (Chris, 2026-11-29; docs/106 §5). A sender who could not
 * drive answers nothing. Each refusal says why. Undefined when the approval is not waiting.
 */
export function answerFromChat(deps: ChatAnswerDeps, input: { approvalId: string; reply: ApprovalReply; identity: string }): string | undefined {
  const waiting = deps.policy.pending().find(item => item.id === input.approvalId);
  if (waiting === undefined) return undefined;
  const person = deps.personOf(input.identity);
  if (person === undefined && (deps.rosterRequired?.() || !deps.mayDrive(input.identity))) return consentRefusedTo("unlinked", waiting.agentName);
  if (person === undefined && input.reply === "always") return consentRefusedTo("always-needs-member", waiting.agentName);
  if (person !== undefined && !deps.mayAnswer(waiting, person.id)) return consentRefusedTo("not-yours", waiting.agentName);
  const allow = input.reply !== "deny";
  if (allow && stepUpRequiredFor(waiting.tier)) return tr("consent.app");
  const decider = person === undefined ? `channel:${input.identity}` : `user:${person.id} channel:${input.identity.split(":")[0] ?? "chat"}`;
  if (!answerApproval(deps, { id: input.approvalId, allow, scope: input.reply === "deny" ? "once" : input.reply, decider })) return undefined;
  return consentAnswered(input.reply, waiting.agentName);
}
