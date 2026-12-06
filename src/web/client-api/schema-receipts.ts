/**
 * What became of what waited on a person in `/api/v1` (INV-2707): the receipts' resources and operations, part of the one schema
 * source (schema.ts spreads them into `SCHEMAS` and `OPERATIONS`; everything there says of the schema holds here).
 */

import type { Operation } from "./schema.ts";
import { flag, idParam, known, limit, list, object, ref, text, time } from "./schema-types.ts";

/** How it ended, in `DecisionAck`'s words where the same thing happened; the rest only a receipt sees (receipts.ts). */
export const RECEIPT_OUTCOMES = ["allowed", "denied", "answered", "done", "stopped", "returned", "closed", "lapsed", "expired", "withdrawn"] as const;
/** Where a person answered from, as the dock says it (consent-in-thread.ts `whoAnswered`, web/transcript.ts `ConsentBy`). */
export const RECEIPT_DOORS = ["web", "phone", "app", "feishu", "dingtalk", "telegram", "chat", "host"] as const;
/** How a consent ended (host/consent-record.ts `ConsentDecision`). */
export const CONSENT_DECISIONS = ["once", "session", "always", "refused", "expired", "withdrawn"] as const;

const WORDS = "Present with `chat:read`, and for a service token a view with conversation text.";

export const RECEIPT_SCHEMAS = {
  InboxReceipt: object([
    "Something that waited on a person, answered or ended: what the Mac's dock reads of it, from the same records — the work's history for a",
    "question or a result, the gate's record for an approval. An answer is a receipt of its own: answered, then sent back, is two.",
  ].join(" "), {
    id: text("The receipt: what `GET /inbox/receipts/{id}` names and a `receipt` change record's `id`. Opaque; never changes."),
    itemId: text("The `GET /inbox` item it settled, as that list named it."),
    kind: known("`approval`: a consent. `question`: work that asked the person something. `review`: a result set up to be accepted.", ["approval", "question", "review"]),
    outcome: known([
      "`allowed`, `denied`, `answered`, `done` (the result accepted), `stopped` (the work dropped): what `DecisionAck` says of the same answer.",
      "`returned`: the result sent back. `closed`, `lapsed`: the host ended the work's wait with nobody's word. `expired`: nobody answered the consent",
      "in time. `withdrawn`: the consent was no longer wanted (its work stopped).",
    ].join(" "), RECEIPT_OUTCOMES),
    at: time("When it was answered or ended."),
    by: ref("InboxReceiptBy"),
    agentId: text("The agent it was from."),
    agentName: text("That agent's name."),
    workId: text("The work it was on: `GET /work/{id}`."),
    title: text("What was asked, as the card said it."),
    text: text(`What the person wrote with the answer, or as the reason a result went back. ${WORDS}`),
    files: list(ref("InboxReceiptFile"), `The files the person handed with the answer. ${WORDS}`),
    approval: ref("InboxReceiptApproval"),
  }, ["id", "itemId", "kind", "outcome", "at", "by"]),
  InboxReceiptBy: object("Who answered: the host when nobody did, an agent, or a person by the door they came through.", {
    kind: known("`person`, `agent` or `host`.", ["person", "agent", "host"]),
    name: text("The person's or the agent's name, when the record names somebody on the roster or an agent."),
    you: flag("The caller answered it."),
    door: known([
      "Where it was answered: `web` (the page), `phone` (a device signed in to `/api/v1`), `app` (a token), a chat (`feishu`, `dingtalk`, `telegram`,",
      "`chat`), or `host`. On work it is known only for the page's own writer and the host: a work's record names the person, and the identity a",
      "person signs in to the page with is the one a chat writes too, so no door is guessed from it.",
    ].join(" "), RECEIPT_DOORS),
    agentId: text("For `agent`: which."),
    deviceId: text("For the caller's own answer from a device: which of theirs (`GET /devices`)."),
  }, ["kind"]),
  InboxReceiptFile: object("A file the person handed with the answer.", {
    name: text("Its name."),
    mimeType: text("Its type, when the record says."),
    sizeBytes: { type: "integer", format: "int64", description: "Its size, when the record says." },
  }, ["name"]),
  InboxReceiptApproval: object("For an `approval`: the consent as it was answered.", {
    id: text("The approval: what `POST /approvals/{id}` named."),
    decision: known([
      "`once`, `session` or `always` (allowed for that long; `always` is given only on the page), `refused`, `expired` or `withdrawn`.",
    ].join(" "), CONSENT_DECISIONS),
    action: text("What kind of action it was, as the card's first line said."),
    detail: text(`The exact text the consent covered. ${WORDS}`),
    reason: text(`What the person said refusing it. ${WORDS}`),
  }, ["id", "decision"]),
  InboxReceiptPage: object([
    "Receipts after `since`, in the order they were recorded, each once. `reset` is true when receipts were let go between `since` and the first listed:",
    "`since` is older than what the server keeps (30 days), and what is listed starts at the oldest kept; or it is from another installation's history,",
    "and nothing is listed — go on from `durableSeq`.",
  ].join(" "), {
    items: list(ref("InboxReceipt"), "The receipts the caller may read."),
    durableSeq: { type: "integer", format: "int64", description: "Send it as `since` next time: everything up to it has been looked at. A `/changes` position." },
    hasMore: flag("Whether more follow `durableSeq` now: ask again at once."),
    reset: flag("Whether receipts were let go before the first listed (see above)."),
  }, ["items", "durableSeq", "hasMore", "reset"]),
} as const;

export const RECEIPT_OPERATIONS = [
  {
    operationId: "listInboxReceipts", method: "GET", path: "/inbox/receipts", auth: "credential", scope: "work:read", tier: "stable", response: "InboxReceiptPage",
    query: [
      { name: "since", description: "The `durableSeq` from the last answer; 0 or absent the first time.", schema: { type: "integer", minimum: 0, format: "int64" } },
      limit("How many receipts.", 50),
    ],
    summary: "What became of what waited on the person",
    description: [
      "Each answer to an approval, a question on work or a result, and each the host ended, newest last, from where `since` left off: what was decided,",
      "by whom, through which door, when, and — with `chat:read` — what the person wrote. Listed by the position of the `receipt` change record that",
      "announced it in `/changes`, so a receipt recorded later never comes before one already read. Seen as `/changes` routes it: its work as the",
      "caller may read work, an approval as the caller reaches its agent, narrowed by a service token's view.",
    ].join(" "),
  },
  {
    operationId: "getInboxReceipt", method: "GET", path: "/inbox/receipts/{id}", auth: "credential", scope: "work:read", tier: "stable", response: "InboxReceipt",
    pathParams: [idParam("receipt")], errors: ["api-not-found"],
    summary: "One receipt",
    description: "A receipt the caller may not read answers 404, as one that does not exist.",
  },
] as const satisfies readonly Operation[];
