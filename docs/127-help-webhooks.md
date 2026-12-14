<!-- doc: 127-help-webhooks
     title: The help webhook: what the host posts when something needs a person, and how to check it
     family: guide
     status: current
     audience: user
     updated: 2026-12-11
-->
# The help webhook: what the host posts when something needs a person, and how to check it

An organisation installation can post an event to one HTTPS address of its own whenever something
needs a person, and again when it clears (INV-3000). It is a channel of the host, not of an agent: an
agent only says why a person must step in — a routine run that ends blocked, failed or asking for a
person, an approval it waits on — and the host decides what is news, signs it, retries it and says
when it is over. No agent posts these itself, and no routine needs a script for it.

## Where it comes from

There is one list of what is wrong: the exception list (`src/host/exceptions.ts`, Issues on the
page). Each entry there is one failure window: the same thing failing again counts on the same entry,
and the entry closes when the same thing works again or a person dismisses it. An event is an entry
opening, and its resolution is the entry closing. What was told as open is kept on disk (`help-webhook-told.json`):
after a restart, once the host has started, an entry or condition that cleared while it was down is
told cleared once, and one still open is not told again. A transient error being retried stays in run history until retries end.
Repeated failures of the same kind for one alert share a window. Completing another alert
cannot clear it. Without an alert ID, a healthy run can clear a service failure, but it cannot
confirm a previous uncertain send. Dismissing an entry records a human decision, not delivery.

Three things need a person without failing, and the host watches them itself: an approval still
waiting fifteen minutes after it was asked (it expires at sixty), a chain of agents the bus stopped,
and a turn that stopped because it was going in circles. A spend alert arrives on the same path as
the other declared reasons (INV-3002). On an organisation it is sent once per window for a daily or
per-wake spend line, for the emergency ceiling refusing calls, for a Goal past its budget,
continuations or active time, and for a run that has gone past what a personal install allows. A
`spend.alert.resolved` follows when the window ends. The admins' chat line for the alert comes from
the same declaration: one event, two outputs, so a window already open sends neither again. The end
of a run that gave up because three fresh turns brought nothing new, and a Goal paused for making no
progress, are each an `agent.stuck`, like any other stuck turn.

Events go out through the outbox, the same receipts the host's chat messages go out under
(`src/host/outbox.ts`): each is written down before it is tried, tried three times with a backoff
(5 s, then 10 s), picked up again after a restart, and retried by a person from Issues. A receiver
that keeps failing is one entry in Issues and one line under "Needs you", however many events wait
behind it; the next event it accepts clears both and sends what was waiting.

## Setting it up

Settings → Team → "Webhook for what needs a person": an Admin enters the HTTPS address and saves.
The signing secret is shown once, then; "Rotate the signing secret" shows a new one once and the old
one stops verifying with the next request. "Send a test event" posts a `webhook.test`. The latest
deliveries are listed under it with how each went.

The same routes take an agent's own address: `POST /api/help-webhook` with `{ "scope": "<agent id>",
"url": "https://…" }`. That agent's events go there instead of to the organisation's address.
`AGENTBOX_ROUTINE_HELP_WEBHOOK`, read at start, becomes the organisation's address when none is set;
its secret is the host's, and an Admin reads it by rotating it.

Only `https://` addresses are taken, without a user name, password or `#fragment`. Before each
request the name is resolved and refused when it points at a private, loopback, link-local or cloud
metadata address — the same rule the sandbox's browser is held to. The request is resolved once and opened to the address that was checked, with the name kept for TLS and the Host header, so a second DNS answer never reaches a socket. A redirect is not followed: it counts as a failed try. A personal
installation sends nothing.

## The request

```
POST <your address>
Content-Type: application/json
Idempotency-Key: evt_…
X-Lumenbox-Event-Id: evt_…
X-Lumenbox-Event-Type: run.failed
X-Lumenbox-Timestamp: 1765443600
X-Lumenbox-Signature: sha256=<hex>
```

Answer any 2xx once the event is accepted. Anything else, or no answer within ten seconds, is a
failed try. Deduplicate on `eventId`: an event that is delivered twice — after a restart, or a retry
whose first answer was lost — has the same id and the same body.

## The payload (schemaVersion 1)

```json
{
  "schemaVersion": 1,
  "eventId": "evt_3f1c0a9b7d2e4f6a8b0c1d2e",
  "type": "run.failed",
  "occurredAt": "2026-12-11T09:00:00.000Z",
  "subject": "x8a51c0f3d2e1",
  "agent": { "id": "ada", "name": "Ada" },
  "routine": { "slug": "daily-report" },
  "summary": { "en": "A routine run of Ada failed.", "zh": "Ada 的例行任务运行失败。" },
  "link": "https://lumenbox.example.org/?view=system"
}
```

| Field | What it is |
| --- | --- |
| `schemaVersion` | `1`. Fields are only ever added; a change that is not an addition is a new version. |
| `eventId` | Stable for the event. An event and its resolution have different ids. |
| `type` | One of the types below, or the same with `.resolved`, or `webhook.test`. |
| `occurredAt` | When the window opened; on a resolution, when it closed. |
| `subject` | The window's key, the same in an event and its resolution, to pair them. |
| `agent`, `routine`, `approval` | Identifiers and the agent's name, when the event has them. |
| `resolution` | On a resolution: `cleared` (it worked again, or the condition is gone) or `dismissed` (a person saw it and dismissed it). |
| `summary` | One fixed sentence in English and Chinese. |
| `link` | The page that deals with it, under `AGENTBOX_PUBLIC_URL` when that is set. |

Types: `run.blocked`, `run.unreported`, `run.failed`, `run.needs_human` (a routine asked for
credentials, input or a review of a risk), `approval.waiting`, `agent.stuck`, `channel.down` (a host
message could not get into a chat), `spend.alert`.

What is never in it: a model's words (a routine's own reason for failing stays on the page the link
opens), a tool's output, a chat message, a credential or the address of a chat.

The JSON Schema is `HELP_EVENT_JSON_SCHEMA` in `src/host/help-events.ts`, beside the type
`HelpEvent` it describes.

## Checking the signature

The signature is HMAC-SHA256 of `<timestamp>.<raw body>` with the secret, in hex, after `sha256=`.
Check it on the raw bytes before parsing, compare in constant time, and refuse a timestamp more than
five minutes old.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verified(secret, headers, rawBody) {
  const timestamp = headers["x-lumenbox-timestamp"];
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`);
  const given = Buffer.from(headers["x-lumenbox-signature"] ?? "");
  return expected.length === given.length && timingSafeEqual(expected, given);
}
```

## What this is not

The control plane's sandbox-health notice (`src/control/notify.ts`) stays where it is: it runs in the
control process, which has no exception list and no outbox, and it is about a sandbox answering at
all, which the host inside that sandbox cannot say. It is unsigned and best-effort, and documented as such.
