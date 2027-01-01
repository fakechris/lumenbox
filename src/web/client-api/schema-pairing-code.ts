/** What a scanned pairing code is, asked before the person confirms (pairing-code.ts). */

import type { Operation } from "./schema.ts";
import { known, object, ref, request, text, time } from "./schema-types.ts";

/** What a scanned pairing code can be: one that works, or one of three that do not. */
export const PAIRING_CODE_STATUSES = ["ready", "expired", "used", "unknown"] as const;

export const PAIRING_CODE_SCHEMAS = {
  PairingCodeQuestion: request("A scanned pairing code, to be told what it is. Nothing is spent.", {
    code: text("The code from the QR code.", { maxLength: 200 }),
  }, ["code"]),
  PairingCodeDescription: object([
    "What a scanned pairing code is, for the page that asks the person to confirm. `ready`: the installation, whose account it signs in to and how",
    "long it still works. Any other status comes alone: a code that does not work names neither the installation nor the account. A Mac answers the same",
    "fields inside the pairing channel (docs/110 §3.2.1). Show a status you do not know as a code that does not work.",
  ].join(" "), {
    status: known([
      "`ready`: it works now.", "`expired`: its two minutes are over, or the sign-in it was shown from is.", "`used`: a phone used it already.",
      "`unknown`: neither live nor remembered: not shown here, over for more than an hour, or from before a restart.",
    ].join(" "), PAIRING_CODE_STATUSES),
    installation: ref("Installation"),
    account: object("Whose account the code signs in to.", { name: text("The person's name as the installation shows it.") }, ["name"]),
    expiresInSeconds: { type: "integer", description: "How long the code still works, in whole seconds: count down from this, not from the phone's own clock." },
    expiresAt: time("When the code stops working."),
  }, ["status"]),
} as const;

export const PAIRING_CODE_OPERATION = {
  operationId: "describePairingCode", method: "POST", path: "/auth/pair/describe", auth: "none", tier: "stable", response: "PairingCodeDescription", requestBody: "PairingCodeQuestion",
  secret: true, signIn: true, freshRead: true, errors: ["sign-in-limited"],
  summary: "What a scanned pairing code is, without spending it",
  description: [
    "For the page between scanning a code and signing in: which installation, whose account and how long is left, or why the code does not work.",
    "A code that does not work is an answer, not an error. The code still works after it, once, for `POST /auth/pair`; ask again when that answers",
    "`pairing-code-invalid`, for which of the three it was. A code this server never showed counts as a sign-in try. A server without this operation",
    "(`GET /meta`, `capabilities`) is paired with as before.",
  ].join(" "),
} as const satisfies Operation;
