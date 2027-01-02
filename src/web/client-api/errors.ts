/**
 * Every code `/api/v1` answers with, and its status (docs/106 §4.1): part of the one schema, kept in its own file so
 * `schema.ts` stays readable; `schema.ts` re-exports it, and nothing else declares a code. The words are `err.<code>`
 * in `src/i18n/server-errors.ts`. Inside v1 a code is added, never removed or given another status.
 */

import type { ErrorCode } from "../../i18n/server-errors.ts";
import type { Operation } from "./schema.ts";

/** Every code `/api/v1` answers with, and its status. The words are `err.<code>` in `src/i18n/server-errors.ts`. */
export const ERRORS = {
  "api-operation-unknown": { status: 404, meaning: "No operation has this method and path." },
  "api-method-not-allowed": { status: 405, meaning: "The path exists and does not take this method; `Allow` names those it takes." },
  "api-credential-needed": { status: 401, meaning: "The operation needs `Authorization: Bearer <token>`." },
  "api-credential-invalid": { status: 401, meaning: "The token is not one this installation issued, or it was revoked." },
  "api-credential-expired": { status: 401, meaning: "The token's lifetime is over." },
  "access-removed": { status: 401, meaning: "The person the token acts for no longer has access, or this device was removed or signed out. A client drops what it stored for this installation." },
  "api-scope-needed": { status: 403, meaning: "The token does not carry the scope the operation needs." },
  "api-param-invalid": { status: 400, meaning: "A parameter has a value the operation does not take." },
  "api-param-unknown": { status: 400, meaning: "The operation takes no parameter of this name." },
  "api-cursor-invalid": { status: 400, meaning: "The cursor is not one this list gave, or was given for other filters. Start the list again without it." },
  "api-not-found": { status: 404, meaning: "No such resource, or none the credential may read: the two are one answer." },
  "api-idempotency-key-invalid": { status: 400, meaning: "`Idempotency-Key` is 8 to 128 of A–Z, a–z, 0–9, `_ . : -`." },
  "api-idempotency-conflict": { status: 409, meaning: "This `Idempotency-Key` was used for a different request — another body or another target — within the operation's replay window (its `Idempotency-Key` says how long)." },
  "api-rate-limited": { status: 429, meaning: "Too many requests; wait the seconds `Retry-After` names." },
  "sign-in-limited": { status: 429, meaning: "Too many tries with tokens that did not work from this address; wait the seconds `Retry-After` names." },
  "api-internal": { status: 500, meaning: "The server failed; `requestId` names the failure in its log." },
  "auth-provider-unknown": { status: 400, meaning: "No sign-in channel of this id signs a device in here; `GET /auth/providers` lists those that do." },
  "auth-redirect-invalid": { status: 400, meaning: "`redirectUri` is not an app's own address: a `lumenbox:` address, or for a desktop client `http://127.0.0.1:<port>/…`." },
  "auth-code-invalid": { status: 400, meaning: "The code is not one this server gave, was used, is over a minute old, or `codeVerifier` does not match the challenge. Start the sign-in again." },
  "join-declined": { status: 400, meaning: "An Admin declined the request this wait was for, and the wait is over. The person may sign in and ask again. Since 1.38; before, it was `join-wait-over`." },
  "join-wait-over": { status: 400, meaning: "This wait for an Admin is over: the request is no longer waiting, seven days passed, the channel changed, or the token is not one of this server's. Sign in again." },
  "pairing-code-invalid": { status: 400, meaning: "The pairing code is not one this server showed, was used, or is over two minutes old. Show a new one on the page." },
  "refresh-superseded": {
    status: 409,
    meaning: "This refresh token was used in the last 30 seconds, and nothing was ended: the device holds the new pair where it keeps them, and a retry with the first request's `Idempotency-Key` answers it again.",
  },
  "device-credential-needed": { status: 403, meaning: "Only a device credential signs itself out or asks to be woken; a personal or service token is revoked on the page, and is never woken." },
  "api-role-needed": { status: 403, meaning: "The person's role does not allow this answer: answering for an agent takes a driver, saving a secret an Admin." },
  "approval-always-refused": { status: 403, meaning: "`always` is not granted through v1: a standing grant is made on the page. Answer `once` or `session`." },
  "step-up-required": { status: 403, meaning: "Allowing this needs a step-up proof (`stepUp`) from a device that registered a step-up key; a token without one cannot allow it." },
  "step-up-invalid": { status: 403, meaning: "The step-up proof is not this device's registered key's signature over this decision." },
  "inbox-answer-invalid": { status: 400, meaning: "The answer does not fit this item: `INBOX_ACTIONS` it takes are in its `actions`." },
  "admin-ledger-failed": { status: 503, meaning: "The administration record could not be written, so nothing was done: an Admin's act is recorded before it takes effect." },
  "decision-refused": { status: 409, meaning: "The board refused this decision for the work as it is now (for example done work cannot be put off); `error` says why." },
  "reply-recovery-refused": { status: 409, meaning: "This reply changed or cannot be recovered now. Open it again to see what you can do." },
  "console-context-command": { status: 409, meaning: "A context command (`/new`, a recovery, a retry, a goal) is not a message: it is given in a connected private chat." },
  "model-not-configured": { status: 409, meaning: "No model is set up for this agent: an Owner or Admin chooses one on the page." },
  "surface-work-unavailable": { status: 409, meaning: "The card's work has ended or changed, so the press did nothing and made no new work; `error` says why." },
  "work-continue-paused": { status: 409, meaning: "The task is paused; the message started no work. Check Work for the reason and whether it can resume." },
  "work-continue-withdrawn": { status: 409, meaning: "Authorization was withdrawn; no work continued or started." },
  "goal-resume-stopped": { status: 409, meaning: "The task or its agent was stopped; no work continued or started." },
  "box-not-running": { status: 503, meaning: "The agent's sandbox is not running, so a file cannot be put there now." },
  "upload-too-large": { status: 413, meaning: "Larger than this kind of file may be: an image 10 MB, a voice note or another file 20 MB." },
  "upload-type-refused": { status: 415, meaning: "`Content-Type` is not one taken here, or an image's bytes are not the image type it names." },
  "upload-unknown": { status: 400, meaning: "An `attachmentIds` entry is not an upload this person made to this conversation in the last 24 hours." },
  "link-expired": { status: 410, meaning: "This download link's five minutes are over, or its credential or its person's access ended: ask `GET /deliverables/{id}` or `GET /attachments/{id}` for a new one." },
  "deliverable-missing": { status: 409, meaning: "The deliverable is on the record but its kept copy is missing or does not match its digest." },
  "attachment-missing": {
    status: 404,
    meaning: "The file was sent, but no copy of it as sent is kept here: none was kept when it was sent, it was let go to keep the installation's kept files " +
      "under their limit, or it was removed, is lost or does not match its digest.",
  },
  "desktop-control-refused": { status: 403, meaning: "Driving a desktop is not offered through v1: a ticket is `view` only." },
  "desktop-clipboard-refused": { status: 403, meaning: "Using a desktop clipboard takes a driver or an Admin." },
  "desktop-clipboard-failed": { status: 502, meaning: "The sandbox could not complete the desktop clipboard operation." },
  "desktop-unavailable": { status: 409, meaning: "The agent's sandbox has no desktop to watch now." },
  "fork-read-only": { status: 409, meaning: "A background run's own conversation is read-only: what it finds goes back to the conversation that started it. Write there; stop it with `POST /forks/{id}/cancel`." },
  "fork-cancel-failed": { status: 409, meaning: "The background run could not be stopped, or its stop could not be confirmed (it finished, or its sandbox is not reachable); `error` says why." },
  "skill-placeholders": { status: 409, meaning: "The routine's file still has placeholders nobody filled in, so it is not turned on; `error` names them. Fill them in on the page." },
} as const satisfies Record<string, { status: number; meaning: string }>;
export type ApiErrorCode = keyof typeof ERRORS & ErrorCode;
export const CONTINUATION_ERRORS = ["work-continue-paused", "work-continue-withdrawn", "goal-resume-stopped"] as const satisfies readonly ApiErrorCode[];

/** The codes every operation may answer, by what it needs: what the frame itself refuses with. */
export function commonErrors(operation: Operation): ApiErrorCode[] {
  const codes: ApiErrorCode[] = [];
  if (operation.auth === "credential") codes.push("api-credential-needed", "api-credential-invalid", "api-credential-expired", "access-removed", "sign-in-limited");
  if (operation.scope !== undefined) codes.push("api-scope-needed");
  // Every POST reads a body, and a body that is not a JSON object (or not JSON) is refused with this code.
  if ((operation.query ?? []).length > 0 || (operation.pathParams ?? []).length > 0 || operation.method === "POST" || operation.requestBody !== undefined) codes.push("api-param-invalid");
  codes.push("api-param-unknown", "api-rate-limited", "api-internal");
  // A conflict is the same key on another body: an operation that takes no body cannot have one.
  if (operation.method === "POST" && !operation.freshRead) codes.push("api-idempotency-key-invalid", ...(operation.requestBody !== undefined || operation.upload === true ? ["api-idempotency-conflict" as const] : []));
  return [...codes, ...(operation.errors ?? [])];
}
