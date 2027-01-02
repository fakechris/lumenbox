/** How a device's sign-in ends, and the wait for an Admin that can come before it (auth.ts `checkJoinRequest`, join-waits.ts). */

import type { Operation } from "./schema.ts";
import { DEVICE_PLATFORMS, known, object, ref, request, text } from "./schema-types.ts";

export const SIGN_IN_STATUSES = ["authenticated", "asked_to_join"] as const;

export const SIGN_IN_SCHEMAS = {
  DeviceSignIn: object([
    "The end of a device's sign-in. `authenticated`: `tokens` and `me` are present, and the person's own computer is on its way if they have none yet.",
    "`asked_to_join`: the person is not let in yet; their request is with the organisation's Admins, `message` says so, and no credential is issued.",
  ].join(" "), {
    status: known("`authenticated` or `asked_to_join`.", SIGN_IN_STATUSES),
    tokens: ref("DeviceTokens"),
    me: ref("Me"),
    message: text("For `asked_to_join`: what to tell the person, in the request's language."),
    wait: ref("JoinWait"),
  }, ["status"]),
  JoinWait: object([
    "For `asked_to_join`: what lets this device finish its sign-in once an Admin lets the person in, without signing in again. Absent from a server",
    "that does not offer it, and then the person signs in again. Keep it as you keep a refresh token.",
  ].join(" "), {
    token: text("`lbxw_…`, for `POST /auth/join/check`. It proves the sign-in just made and lets nobody in by itself."),
    checkAgainInSeconds: { type: "integer", description: "How long to wait between two checks while the page that waits is open. Check at once when the app is opened again." },
  }, ["token", "checkAgainInSeconds"]),
  JoinCheck: request("A wait for an Admin, to be told whether the person was let in.", {
    waitToken: text("`wait.token` from the last answer.", { maxLength: 200 }),
    deviceName: text("What the person calls this device.", { maxLength: 60 }),
    platform: known("The device's system.", DEVICE_PLATFORMS),
    stepUpKeyId: text("As in `OAuthExchange`.", { maxLength: 100, pattern: "^[A-Za-z0-9._:-]{1,100}$" }),
    stepUpPublicKey: text("As in `OAuthExchange`.", { maxLength: 400, pattern: "^[A-Za-z0-9_-]+$" }),
  }, ["waitToken", "deviceName", "platform"]),
} as const;

export const JOIN_WAIT_OPERATION = {
  operationId: "checkJoinRequest", method: "POST", path: "/auth/join/check", auth: "none", tier: "stable", response: "DeviceSignIn", requestBody: "JoinCheck",
  secret: true, signIn: true, repeats: true, errors: ["join-declined", "join-wait-over", "sign-in-limited"],
  summary: "Whether an Admin let this device's person in, and the end of its sign-in if so",
  description: [
    "For a device whose sign-in was answered `asked_to_join` with a `wait`. Still with the Admins: `asked_to_join` again, with the same `wait`. Let in: `authenticated`,",
    "with the device's tokens and `me` as `POST /auth/oauth/exchange` answers them, and the wait is spent. Send each check with its own `Idempotency-Key` and a retry",
    "with the same one, so a lost answer is not a lost sign-in. `join-declined`: an Admin declined the request. `join-wait-over`: the request is no longer waiting and the person was not let in, the wait is over",
    "seven days old or spent, or the channel signs people in to something else now; the person signs in again. A token this server never gave counts as a sign-in try.",
  ].join(" "),
} as const satisfies Operation;
