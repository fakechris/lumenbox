/**
 * What the page is told when something that waited on a person ends, and what ends with an agent (INV-2849).
 *
 * A secret request, a desktop handover and a question each end through their own one exit (host/person-waits.ts,
 * host/question-expiry.ts). This file listens to the three and sends one event, `wait_settled`, with the wait's id, its
 * conversation and how it ended, so a card and "Needs you" lose the wait together whichever way it went. Before, a
 * request withdrawn by its agent or deleted with a cancelled work sent nothing, and `question_expired` named a
 * question by its words alone: the page could not tell which conversation it was asked in, or that the same words
 * asked again were a new question.
 */

import { withdrawApprovalsOf } from "../host/approval-owners.ts";
import type { WaitEnding } from "../host/person-waits.ts";
import type { PolicyGate } from "../host/policy.ts";
import type { Expiry, QuestionWatch } from "../host/question-expiry.ts";
import type { HandoverWaits } from "./handover-requests.ts";
import type { SecretWaits } from "./secret-requests.ts";

/** A question ran out of time. `questionId` and `conversation` say which (INV-2849); `question` stays for a page that keys by its words. */
export interface QuestionExpiredEvent {
  type: "question_expired";
  agentId: string;
  agentName: string;
  question: string;
  verdict: "default" | "skipped";
  questionId: string;
  conversation: string;
}

export function questionExpired(expiry: Extract<Expiry, { verdict: "default" | "skipped" }>): QuestionExpiredEvent {
  const { question } = expiry;
  return { type: "question_expired", agentId: question.agentId, agentName: question.agentName, question: question.question, verdict: expiry.verdict, questionId: question.id, conversation: question.conversation };
}

/** Something that waited on a person ended. `id` is the wait's own; `name` is a secret's or setting's name. */
export interface WaitSettledEvent {
  type: "wait_settled";
  kind: "secret" | "handover" | "question";
  id: string;
  agentId: string;
  conversation?: string;
  how: WaitEnding["how"];
  name?: string;
}

export interface PersonWaitParties {
  secrets: SecretWaits;
  handovers: HandoverWaits;
  questions: QuestionWatch;
}

/** Sends `wait_settled` for every ending of the three, from now on. */
export function broadcastWaits(waits: PersonWaitParties, broadcast: (event: WaitSettledEvent) => void): void {
  const at = (conversation: string | undefined) => (conversation !== undefined ? { conversation } : {});
  waits.secrets.on(({ wait, ending }) => broadcast({ type: "wait_settled", kind: "secret", id: wait.waitId, agentId: wait.agentId, ...at(wait.conversation), how: ending.how, name: wait.id }));
  waits.handovers.on(({ wait, ending }) => broadcast({ type: "wait_settled", kind: "handover", id: wait.waitId, agentId: wait.agentId, ...at(wait.conversation), how: ending.how }));
  waits.questions.endings.on(({ question, ending }) => broadcast({ type: "wait_settled", kind: "question", id: question.id, agentId: question.agentId, conversation: question.conversation, how: ending.how }));
}

/**
 * An agent was removed: everything it was waiting on a person for is withdrawn, each through its own exit — its
 * approvals, its secret requests, its handovers, its questions. Said by whoever removes it; nothing is read off an
 * agent's absence from the roster.
 */
export function agentRemoved(parties: PersonWaitParties & { policy: Pick<PolicyGate, "pending" | "end"> }, agentId: string, by: string): void {
  withdrawApprovalsOf(parties.policy, agentId, by);
  parties.secrets.withdraw(wait => wait.agentId === agentId, "agent-removed", by);
  parties.handovers.withdraw(wait => wait.agentId === agentId, "agent-removed", by);
  parties.questions.agentRemoved(agentId, by);
}
