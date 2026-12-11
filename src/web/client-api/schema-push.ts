/**
 * The push half of the client API's one schema source (docs/110 §5): how a device is woken, the words for a wake, and
 * what became of its recent wakes. Declared here and spread into `SCHEMAS` and `OPERATIONS` in schema.ts, which
 * everything else reads; the same rules hold (additions only, open enumerations, absent never null).
 *
 * Its own file because schema.ts is at the size limit. It reads nothing of schema.ts but types: schema.ts reads it.
 */

import type { Operation } from "./schema.ts";
import { flag, known, list, object, ref, request, text, time, type Schema } from "./schema-types.ts";
import { GATEWAY_REFUSALS, PUSH_OUTCOMES } from "./push-log.ts";

/**
 * What waits on a person (`InboxItem.kind`): the page's own kinds (host/attention.ts), and a secret an agent asked for. Since 1.28
 * a desktop an agent handed over (`handover`) and credentials a started task lacks (`credentials`), both done on the page.
 * Open: a newer server adds kinds, and a client shows an unknown one by its words and offers the page.
 */
export const INBOX_KINDS = [
  "approval", "outbox", "question", "secret", "close-proposal", "review", "reauthorize", "flagged", "nudged",
  "paused", "routine-paused", "exception", "undeliverable", "unanswered", "verification", "org-knowledge",
  "team-memory", "boundary-probe", "box-update", "spend-limit", "provider-resting", "handover", "credentials",
] as const;
/** What a client may do about an item here; anything else is done on the page (`open-on-page`). */
export const REPLY_ACTIONS = ["read-reply", "resend-reply", "discard-reply"] as const;
export const INBOX_ACTIONS = ["allow", "deny", "approve", "edit", "reject", "answer", "save", "dismiss", "done", "keep-open", "put-off", "stop", "resume", "open-on-page", ...REPLY_ACTIONS] as const;
/** What a device is woken for (docs/110 §5): what waits on the person, and with it work they asked for ending. */
export const PUSH_LEVELS = ["needs-you", "needs-you-and-completions"] as const;
/** What a notification is about: what waits on the person (an `InboxItem.kind`), `work` they asked for that reached its end, or a `test`. */
export const NOTIFICATION_KINDS = [...INBOX_KINDS, "work", "test"] as const;
/** Where work ends: the states a completion is woken for. */
export const ENDED_WORK_STATES = ["done", "dropped"] as const;

const QUIET = [
  "Quiet hours hold back completions only: what needs the person still wakes the phone, and `GET /notifications/{seq}` says `silent`",
  "so it is shown without sound. A completion held back is not sent again when they end (`quietCatchUp` `none`).",
].join(" ");
const quietCatchUp = known("What happens to completions quiet hours held back once they end: `none`, they are not sent again. Present with quiet hours.", ["none"]);
const asInbox = (field: string) => `As the inbox item's \`${field}\` (\`GET /inbox\`), from the same reckoning; absent for \`work\` and \`test\`.`;

export const NOTIFICATION_SCHEMAS = {
  Notification: object([
    "What a wake-only push is about (docs/110 §5): the push carried only `seq`; the words come from here, to a device that may read them.",
    "Discriminated by `kind`: an inbox item's kind, `work` (work the person asked for reached its end), whose `work` says which and how,",
    "or `test` (`POST /devices/self/push/test`). For an inbox item it carries what the inbox item does to act on it, so a handler needs no second request.",
  ].join(" "), {
    seq: { type: "integer", format: "int64", description: "The position in the change record the push named." },
    itemId: text("The inbox item; for `work`, the work's id; for `test`, `test:<seq>`."),
    kind: known("Its kind.", NOTIFICATION_KINDS),
    title: text("A line for the notification's title."),
    body: text("A line for its body."),
    at: time("When it arrived."),
    work: ref("NotificationWork"),
    actions: list(known("An action.", INBOX_ACTIONS), asInbox("actions")),
    stepUpRequired: flag(asInbox("stepUpRequired")),
    agentId: text(asInbox("agentId")),
    agentName: text(asInbox("agentName")),
    conversationId: text(asInbox("conversationId")),
    workId: text(asInbox("workId")),
    ifIgnored: text(asInbox("ifIgnored")),
    silent: flag("For a device that asked to be woken: whether this arrives in its quiet hours, to be shown without sound or vibration."),
    urgent: flag("Raised as urgent: woken past quiet hours and the daily allowance, never silent, and worth showing as such (a time-sensitive alert)."),
  }, ["seq", "itemId", "kind", "title", "body", "at"]),
  NotificationWork: object("Work the person asked for that reached its end (kind `work`).", {
    id: text("The work: what `GET /work/{id}` names."),
    state: known("Where it ended.", ENDED_WORK_STATES),
  }, ["id", "state"]),
} as const satisfies Record<string, Schema>;

export const DEVICE_PUSH_SCHEMAS = {
  DevicePushRequest: request("How this device is woken (docs/110 §5): the gateway's capability for it, its own handle, and what for. Replaces what it said before.", {
    pushToken: text("What the push gateway gave this app for this phone: `LumenPushToken[…]`. Kept here, sent only to the gateway.", { pattern: "^LumenPushToken\\[[0-9A-Za-z]{22}\\]$" }),
    connId: text("The app's own name for this connection, which the wake carries back to it so it knows whom to ask.", { pattern: "^[A-Za-z0-9._:-]{4,128}$" }),
    level: known("What it is woken for: `needs-you` (the default), or `needs-you-and-completions`.", PUSH_LEVELS),
    quietFrom: text(`Quiet hours start, local time \`HH:MM\`, until \`quietUntil\`. With \`quietUntil\` and \`timeZone\`. ${QUIET}`, { pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" }),
    quietUntil: text("Quiet hours end, local time `HH:MM`.", { pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" }),
    timeZone: text("The IANA time zone quiet hours are in (`Asia/Shanghai`).", { maxLength: 64 }),
  }, ["pushToken", "connId"]),
  DevicePush: object("How this device is woken, as the server keeps it. Never the push token.", {
    deviceId: text("The device."),
    connId: text("Its handle, as given."),
    level: known("What it is woken for.", PUSH_LEVELS),
    quietFrom: text("Quiet hours start, `HH:MM`, when it has them."),
    quietUntil: text("Quiet hours end."),
    timeZone: text("Their time zone."),
    quietCatchUp,
    updatedAt: time("When it was said."),
  }, ["deviceId", "connId", "level", "updatedAt"]),
  DevicePushRemoved: object("This device is no longer woken.", {
    deviceId: text("The device."),
    removed: flag("Whether it was woken before this."),
  }, ["deviceId", "removed"]),
  PushDiagnostics: object("Why this device was or was not woken lately: how it asked to be, and its recent wakes. Never a token, never what a wake was about.", {
    deviceId: text("The device."),
    pushOn: flag("Whether this server wakes phones at all: false when it has no push gateway."),
    registered: flag("Whether this device holds a push token here: false before `PUT /devices/self/push`, after `DELETE`, or once the gateway said the app is gone."),
    level: known("What it is woken for, when registered.", PUSH_LEVELS),
    quietNow: flag("When registered with quiet hours: whether they hold now."),
    quietCatchUp,
    items: list(ref("PushDispatch"), "Its recent wakes, newest first: at most 20, of the last 7 days, since the server started."),
  }, ["deviceId", "pushOn", "registered", "items"]),
  PushDispatch: object("What became of one wake for this device.", {
    at: time("When it was decided."),
    seq: { type: "integer", format: "int64", description: "The change it was for: what `GET /notifications/{seq}` names. Absent when nothing was sent and nothing was recorded to send." },
    kind: known("What it was about, by kind only.", NOTIFICATION_KINDS),
    outcome: known([
      "`sent`: the gateway took it. Not sent: `level` (a completion, and this device asked for `needs-you` only); `quiet-hours` (a completion, in quiet hours);",
      "`daily-allowance` (something waiting on the person, from an agent that has spent its day's allowance of unprompted messages; never an urgent one);",
      "`not-registered` (no push token here); `push-off` (no push gateway); `device-not-registered` (the gateway says the app is gone: the token is forgotten);",
      "`gateway-refused` (the gateway took the request and could not deliver it, see `gatewayError`); `gateway-unreachable` (no answer, or an error).",
    ].join(" "), PUSH_OUTCOMES),
    gatewayError: known("For `gateway-refused`: the gateway's reason, when it gave a known one.", GATEWAY_REFUSALS),
    reason: text("The outcome in one sentence for a person, in the request's language."),
  }, ["at", "outcome", "reason"]),
} as const satisfies Record<string, Schema>;

const seqParam = { name: "seq", description: "The `seq` the push carried.", schema: { type: "integer", minimum: 1, format: "int64" } } as const;

export const DEVICE_PUSH_OPERATIONS = [
  {
    operationId: "setDevicePush", method: "PUT", path: "/devices/self/push", auth: "credential", scope: "devices:manage", tier: "stable", response: "DevicePush", requestBody: "DevicePushRequest",
    errors: ["device-credential-needed"],
    summary: "Wake this device",
    description: [
      "The calling device is woken by the push gateway when something waits on the person, and with `needs-you-and-completions` when work they asked for ends:",
      `the gateway is sent \`{ to, connId, seq }\` and nothing else, and the app asks \`GET /notifications/{seq}\` for the words. ${QUIET} A device credential only.`,
      "Forgotten when the device ends, and when the gateway says the app is no longer on the phone.",
    ].join(" "),
  },
  {
    operationId: "clearDevicePush", method: "DELETE", path: "/devices/self/push", auth: "credential", scope: "devices:manage", tier: "stable", response: "DevicePushRemoved",
    errors: ["device-credential-needed"],
    summary: "Stop waking this device",
    description: "The calling device's push token is forgotten: nothing wakes it until it says again. A device credential only.",
  },
  {
    operationId: "getPushDiagnostics", method: "GET", path: "/devices/self/push/diagnostics", auth: "credential", scope: "devices:manage", tier: "stable", response: "PushDiagnostics",
    errors: ["device-credential-needed"],
    summary: "Why this device was or was not woken",
    description: "The calling device's push settings as the server reads them, and what became of its recent wakes, each with a reason. Only this device's own. A device credential only.",
  },
  {
    operationId: "testDevicePush", method: "POST", path: "/devices/self/push/test", auth: "credential", scope: "devices:manage", tier: "stable", response: "PushDispatch",
    errors: ["device-credential-needed"],
    summary: "Wake this device as a test",
    description: [
      "Wakes the calling device now through the same path as any wake — `{ to, connId, seq }` to the gateway — and answers what became of it.",
      "`GET /notifications/{seq}` then answers a notification of kind `test`. Never held back; shown silently in quiet hours. Recorded in the diagnostics.",
    ].join(" "),
  },
] as const satisfies readonly Operation[];

export const NOTIFICATION_OPERATION = {
  operationId: "getNotification", method: "GET", path: "/notifications/{seq}", auth: "credential", scope: "work:decide", tier: "stable", response: "Notification",
  pathParams: [seqParam], errors: ["api-not-found"],
  summary: "The words for a wake-only push",
  description: [
    "For a phone's notification handler: what the change at `seq` is about, while it still concerns the person — an item still waiting on them,",
    "work they asked for still ended, or this device's own test. Gone, answered, reopened or not theirs: 404, and the generic banner stays.",
    "For an item, its `actions`, `stepUpRequired` and the ids to open are what `GET /inbox` says of the same item.",
  ].join(" "),
} as const satisfies Operation;
