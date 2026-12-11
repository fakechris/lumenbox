import type { Operation } from "./schema.ts";
import { flag, idParam, known, object, request, text, time } from "./schema-types.ts";

export const REPLY_SCHEMAS = {
  InboxReply: object("The reply preview; read only when the reply is yours to settle. Never cache it.", {
    id: text("The inbox item id."),
    destination: text("Where the reply will be resent."),
    at: time("When the send was found unconfirmed."),
    content: text("The reply preview, with credentials redacted; empty when no preview is available."),
    fate: known("Whether the previous attempt may have arrived.", ["not-sent", "unknown"]),
    canResend: flag("Whether the reply can be resent now."),
    canDiscard: flag("Whether the reply can be discarded now."),
    recoveryToken: text("Pins the preview to this version of the reply."),
  }, ["id", "destination", "at", "content", "fate", "canResend", "canDiscard", "recoveryToken"]),
  InboxReplyDecision: request("Resend the previewed reply or discard it. Neither changes the original text or destination.", {
    action: known("The recovery action.", ["resend", "discard"]),
    recoveryToken: text("The token from the preview.", { maxLength: 128 }),
  }, ["action", "recoveryToken"]),
  InboxReplyAck: object("The outcome of the attempt. If unconfirmed, the reply remains in the inbox and is not resent automatically.", {
    id: text("The inbox item id."),
    outcome: known("Whether the reply was sent, discarded or not confirmed.", ["sent", "discarded", "unconfirmed"]),
    at: time("When the operation finished."),
  }, ["id", "outcome", "at"]),
};

export const REPLY_OPERATIONS = [
  {
    operationId: "getInboxReply", method: "GET", path: "/inbox/{id}/reply", auth: "credential", scope: "work:decide", tier: "stable", response: "InboxReply", secret: true,
    pathParams: [idParam("inbox item")], errors: ["api-not-found", "api-role-needed"],
    summary: "Read an undelivered reply",
    description: "Only the person the reply answers, or an Admin if it belongs to nobody, may read it. The preview and token are not stored by the client or sent in notifications.",
  },
  {
    operationId: "recoverInboxReply", method: "POST", path: "/inbox/{id}/reply", auth: "credential", scope: "work:decide", tier: "stable",
    response: "InboxReplyAck", requestBody: "InboxReplyDecision", idempotencyRequired: true,
    pathParams: [idParam("inbox item")], errors: ["api-not-found", "api-role-needed", "reply-recovery-refused", "admin-ledger-failed"],
    summary: "Resend or discard an undelivered reply",
    description: "Requires the same permission as the preview, its recovery token, and an idempotency key. A stale preview is refused; re-read it before making another decision.",
  },
] as const satisfies readonly Operation[];
