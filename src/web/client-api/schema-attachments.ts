/**
 * Files sent in a conversation, in `/api/v1` (INV-2735): `Message.attachments` and the two operations that open one, part of the
 * one schema source (schema.ts spreads them into `SCHEMAS` and `OPERATIONS`; everything there says of the schema holds here).
 */

import type { Operation } from "./schema.ts";
import { flag, known, object, text, time } from "./schema-types.ts";

const attachmentParam = { name: "id", description: "The attachment's id (`Message.attachments[].id`).", schema: { type: "string" as const, maxLength: 1200 } };

export const ATTACHMENT_SCHEMAS = {
  MessageFileReference: object("A link to a delivered snapshot (files:read).", {
    href: text("Markdown destination as rendered (URL-encoded). Match within this message only."),
    name: text("The delivered filename."),
    deliverableId: text("Opaque id for GET /deliverables/{id}."),
  }, ["href", "name", "deliverableId"]),
  MessageAttachment: object([
    "A file sent with these words, in the order and at the place of its name in `files`. The host keeps a copy of each agent attachment as it is sent",
    "(at most 25 MB: a file past that is refused before anything is sent), so `GET /attachments/{id}` opens what was sent, whatever the sandbox does next.",
    "For a person’s image, the reference can open the conversation inbox copy if it still exists (files:read; personal or device credentials only).",
  ].join(" "), {
    id: text("What `GET /attachments/{id}` names. Opaque."),
    name: text("Its file name: the same as `files` at this place."),
    sizeBytes: { type: "integer", format: "int64", description: "Its size, as sent. Absent when no copy was kept (`unavailableReason` `not-kept`)." },
    mimeType: text("Its type, by its name, as `Deliverable.mimeType` says it: `application/octet-stream` unless a client may show it."),
    deliverableId: text("When the file is a deliverable of the work the agent was on: what `GET /deliverables/{id}` names."),
    unavailable: flag([
      "There is no copy as it was sent to open: `GET /attachments/{id}` answers `attachment-missing`, and `unavailableReason` says why.",
      "A client shows the name; with `deliverableId` it may open the deliverable instead.",
    ].join(" ")),
    unavailableReason: known([
      "Why `unavailable`, when it is: `not-kept` — none was kept when it was sent (sent before this server kept them, or keeping one failed);",
      "`space-limit` — let go to keep",
      "this installation's kept files under their limit, the copies sent longest ago first; `removed` — removed since (a Forget, or lost).",
    ].join(" "), ["not-kept", "space-limit", "removed"]),
  }, ["id", "name"]),
  Attachment: object([
    "A file sent in a conversation and a short-lived link to its bytes. The link needs no credential, works for five minutes, for this one file,",
    "while the credential that asked still works and its person may still reach the agent; then ask again.",
  ].join(" "), {
    id: text("The attachment."),
    conversationId: text("The conversation it was sent in."),
    name: text("Its file name."),
    mimeType: text("Its type, by its name: what it is sent as when it is one a client may show (an image, a recording, text); otherwise `application/octet-stream`."),
    sizeBytes: { type: "integer", format: "int64", description: "Its size." },
    sha256: text("The SHA-256 of its bytes, hex: the link's answer carries the same in `X-Content-SHA256`."),
    url: text("Where its bytes are: a path on this server, `GET` with no credential."),
    urlExpiresAt: time("When `url` stops working."),
  }, ["id", "conversationId", "name", "mimeType", "sizeBytes", "sha256", "url", "urlExpiresAt"]),
};

/** Under `API_PREFIX`, as every operation of `OPERATIONS`. */
export const ATTACHMENT_OPERATIONS = [
  {
    operationId: "getAttachment", method: "GET", path: "/attachments/{id}", auth: "credential", scope: "chat:read", tier: "stable", response: "Attachment",
    pathParams: [attachmentParam], errors: ["api-not-found", "attachment-missing"],
    summary: "A file sent in a conversation, and a short-lived link to its bytes",
    description: [
      "Read as its conversation is: one the caller may not read (for a service token, a view without conversation text) answers 404, as one that does not",
      "exist. No copy kept, or the copy lost: `attachment-missing`. The link is good for five minutes; asked again while it has more than a minute left, the same link.",
    ].join(" "),
  },
  {
    operationId: "downloadAttachment", method: "GET", path: "/attachments/{id}/content", auth: "none", tier: "stable", response: "Attachment", download: true,
    pathParams: [{ ...attachmentParam, description: "The attachment's id." }],
    query: [{ name: "link", description: "The link's secret, as `Attachment.url` gives it.", schema: { type: "string", maxLength: 100 }, required: true }],
    errors: ["api-not-found", "link-expired", "attachment-missing"],
    summary: "A sent file's bytes, by its link",
    description: [
      "What `Attachment.url` names, answered as a deliverable's link is: no credential, `application/octet-stream` unless the file is one a client may show,",
      "`Content-Disposition` with its name, `X-Content-SHA256`, `Cache-Control: no-store`. Unknown link: 404; over: 410; the copy lost: 404 `attachment-missing`.",
    ].join(" "),
  },
] as const satisfies readonly Operation[];
