import type { Operation } from "./schema.ts";
import { CONTINUATION_ERRORS } from "./errors.ts";
import { list, object, request, text, time } from "./schema-types.ts";

export const SEND_SCHEMAS = {
  SidechatLink: object("A separate writable thread, not a delegated fork.", {
    conversationId: text("Use this conversation for subsequent reads and sends."),
    title: text("The first line of the side chat, possibly empty."),
  }, ["conversationId", "title"]),
  StartSidechat: request("Send the first text in a new side chat.", {
    sidePoint: text("Message.sidePoint from this main conversation.", { pattern: "^[a-f0-9]{32}$" }),
    clientMessageId: text("As in SendMessage. Reuse on retry; change to start another side chat.", { pattern: "^[A-Za-z0-9_-]{8,128}$" }),
    text: text("The first question.", { minLength: 1, maxLength: 20_000 }),
  }, ["sidePoint", "clientMessageId", "text"]),
  SendMessage: request("A person's message to the agent. Sent twice with one `clientMessageId` (or one `Idempotency-Key`) within 24 hours, it reaches the agent once.", {
    clientMessageId: text("The client's own id for this message, kept across retries: a UUID.", { pattern: "^[A-Za-z0-9_-]{8,128}$" }),
    text: text("The words: empty only when `attachmentIds` names a file — a message of files alone.", { maxLength: 20_000 }),
    attachmentIds: list(text("An `Upload.id`."), "Files uploaded to this conversation to send with it (`POST /uploads`), at most 10."),
  }, ["clientMessageId", "text"]),
  CardAction: request("A press on a card the agent drew (ShowUI): it reaches the agent as the page's press does, and continues the work the card was drawn for.", {
    clientMessageId: text("As in `SendMessage`.", { pattern: "^[A-Za-z0-9_-]{8,128}$" }),
    surfaceId: text("The card's `surfaceId`.", { maxLength: 200 }),
    action: text("The action's name, as the card's A2UI names it.", { maxLength: 200 }),
    contextJson: text("The action's context, a JSON object in a string, when the card gives one.", { maxLength: 4000 }),
  }, ["clientMessageId", "surfaceId", "action"]),
  MessageSent: object("The message is in the agent's queue. It appears in `/messages` once the agent starts on it, with `messageId` in its `sentIds`.", {
    messageId: text("The message's id on the record."),
    clientMessageId: text("The `clientMessageId` that was sent."),
    conversationId: text("The conversation."),
    acceptedAt: time("When it was taken."),
  }, ["messageId", "clientMessageId", "conversationId", "acceptedAt"]),
};

export const SIDECHAT_OPERATION = {
  operationId: "startSidechat", method: "POST", path: "/conversations/{id}/sidechats", auth: "credential", scope: "chat:write", tier: "stable", response: "MessageSent", requestBody: "StartSidechat",
  pathParams: [{ name: "id", description: "The main conversation.", schema: { type: "string", maxLength: 400 } }],
  errors: ["api-not-found", "api-role-needed", "console-context-command", "model-not-configured", "fork-read-only", ...CONTINUATION_ERRORS],
  summary: "Branch from a main message",
  description: [
    "Also requires chat:read. The host quotes visible text through sidePoint as background only. No thread until the first send.",
    "Use the returned conversationId for follow-ups. Retry with the same clientMessageId within 24 hours. If the source is unavailable (404), refresh main and select again.",
  ].join(" "),
} as const satisfies Operation;
