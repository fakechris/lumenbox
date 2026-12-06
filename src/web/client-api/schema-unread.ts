/**
 * A person's unread in `/api/v1` (INV-2708): the fields `Agent` and `Conversation` gain, the resources they name and the mark-read
 * operation, part of the one schema source (schema.ts spreads them in; everything there says of the schema holds here).
 *
 * The count is the page's own (agent-facts.ts `AgentRowFacts`, read off the one conversation-state ledger), each person's: a look
 * from the page, from a phone or from another device of the same person clears it everywhere, and another member's look clears
 * nothing of theirs. A service token is nobody's reader, so it is told no unread and marks nothing read.
 */

import type { Operation } from "./schema.ts";
import { flag, known, list, object, ref, text, time } from "./schema-types.ts";

/** Each counted the way the page's row counts: the agent's words and a message through a door, never the person's own, a teammate's or the host's. */
const count = (description: string) => ({ type: "integer" as const, minimum: 0, description });

/** What `Agent` gains: the row's unread, folded over its conversations. */
export const AGENT_UNREAD_FIELDS = {
  unreadCount: count([
    "How much arrived in the agent's conversations since the caller last looked at each — the page's own count for its row. Internal threads",
    "(background runs, a routine's own conversation, threads between agents) are not counted. Absent for a service token.",
  ].join(" ")),
  unreadIn: list(ref("AgentUnreadIn"), "Where the unread are, one entry per conversation with any. Absent when there are none, and for a service token."),
} as const;

/** What `Conversation` gains: the caller's own unread in it, and who said the latest. */
export const CONVERSATION_UNREAD_FIELDS = {
  hasUnread: flag("Whether anything arrived since the caller last looked (`unreadCount` above 0). Absent for a service token."),
  unreadCount: count("How much arrived since the caller last looked: what `Agent.unreadIn` says of it. 0 in an internal thread. Absent for a service token."),
  lastActivityAt: time("When the agent, a door or a person last said something in it."),
  lastViewedAt: time("When the caller last looked at it, here or on the page. Absent for a service token."),
  latest: ref("ConversationLatest"),
} as const;

export const UNREAD_SCHEMAS = {
  AgentUnreadIn: object("Unread in one of the agent's conversations.", {
    conversationId: text("The conversation: what `Conversation.id` names."),
    count: count("How much arrived there since the caller last looked."),
  }, ["conversationId", "count"]),
  ConversationLatest: object("The latest thing said in a conversation, without its words: who said it, in `Message`'s own terms.", {
    messageId: text("That message: a `Message.id`."),
    kind: known("What it is, as `Message.kind`: `person`, `agent`, `teammate`, `question` or `card` — a step, a status or a notice is not said by anyone.", ["person", "agent", "teammate", "question", "card"]),
    from: text("Who, as `Message.from`: a teammate's name, or the chat a person wrote in. Absent for the agent, and for a person on the page or a phone."),
    at: time("When."),
    summary: text("One line saying what it was, never its words, e.g. \"Sent 2 files\" — in the request's language. Absent for a service token whose view leaves out conversation text."),
  }, ["messageId", "kind"]),
} as const;

export const UNREAD_OPERATIONS = [
  {
    operationId: "markConversationRead", method: "POST", path: "/conversations/{id}/read", auth: "credential", scope: "chat:read", tier: "stable", response: "Conversation",
    pathParams: [{ name: "id", description: "The conversation's id.", schema: { type: "string", maxLength: 400 } }], errors: ["api-not-found"],
    summary: "Mark a conversation read for the caller",
    description: [
      "What the page writes when the person looks at it, for this person alone: the conversation's and its agent's unread drop to 0 here, on the page",
      "and on the person's other devices; another member's are untouched. Answers the conversation as it now stands. An internal thread keeps no unread,",
      "and marking one changes nothing. A service token has no unread of its own: 404.",
    ].join(" "),
  },
] as const satisfies readonly Operation[];
