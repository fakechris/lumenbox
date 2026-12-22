/**
 * What a person said to an agent that it has not taken in yet (INV-2386).
 *
 * The bus's queue is the one record of it. A message leaves the queue at the moment a turn takes it — drained to
 * open the next turn, or taken as steering into the running one at a round boundary — and that is the moment it
 * goes into a model request. A message the bus holds back for another reason (its work waits on someone, the
 * agent is paused, a colleague's errand is on the side lane) is still in the queue, so it is still not read. No
 * timer and no second list: whoever asks reads the queue as it is now.
 */

import { messagePerson, type InboundMessage } from "./admitted-message.ts";
import { MAIN_CONVERSATION } from "./registry.ts";
import { personMessage } from "./work-attention.ts";

export interface NotReadYet {
  /** The message's id: what the transcript's `causedBy` names once a turn has taken it. */
  messageId: string;
  text: string;
  at: string;
  canSendNow?: true;
}

/** What one of an agent's conversations has not read yet, from the bus that holds the queue. */
export const unreadIn = (bus: { snapshot(): { queued: { agentId: string; message: InboundMessage }[] } }, agentId: string, conversation: string, sender?: { id: string | undefined }): NotReadYet[] =>
  notReadYet(bus.snapshot().queued, agentId, conversation, sender);

/** The person's messages queued for one of an agent's conversations, oldest first. */
export function notReadYet(queued: readonly { agentId: string; message: InboundMessage }[], agentId: string, conversation: string, sender?: { id: string | undefined }): NotReadYet[] {
  return queued
    .filter(row => row.agentId === agentId && (row.message.conversation ?? MAIN_CONVERSATION) === conversation && personMessage(row.message))
    .map(row => ({ messageId: row.message.id, text: row.message.text, at: row.message.receivedAt,
      ...(sender && sender.id === messagePerson(row.message) ? { canSendNow: true as const } : {}) }));
}
