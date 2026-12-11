<!-- doc: 21-dingtalk-wire
     title: The DingTalk wire
     family: spec
     status: current
     domain: dingtalk-wire
     updated: 2026-12-11
-->
# The DingTalk wire

Stream mode in, three roads out — text, cards, files — and what each costs.
The code lives in `src/channels/dingtalk.ts`; this is the operator-facing half:
what to configure, what to build once in the console, and what the wire still
cannot say.

## Configuration

| Variable | Required | What it turns on |
| --- | --- | --- |
| `DINGTALK_CLIENT_ID` / `DINGTALK_CLIENT_SECRET` | yes | the app credentials everything else rides on |
| `DINGTALK_CARD_TEMPLATE_ID` | no | consent requests as an interactive card with three buttons; without it approvals run on the text verbs |
| `DINGTALK_TASK_CARD_TEMPLATE_ID` | no | long tasks as a progress card rewritten in place; without it they get the plain ack line |

Both templates are built once in the DingTalk card console against the same app
(the approval card in this deployment came from the 审批模板 preset). Template
ids look like `73370521-….schema`.

## The task card template's variable contract

A task template binds variables from `taskVarsFor`; all values arrive as strings:

| Variable | Meaning |
| --- | --- |
| `title` | the instruction, first line |
| `agentName` | who is doing it (empty for the default agent) |
| `requesterLabel` | who asked |
| `status` | `queued` \| `working` \| `done` \| `failed` |
| `action` | the current one-line action; blank before start and when finished |
| `ahead` | how many requests are queued ahead; blank otherwise |
| `taskId` / `taskUrl` | board id and workshop link, when the task has one |

A variable the state does not carry is sent **empty, not omitted**, so a template
that binds it re-renders a blank instead of keeping a stale line alive.

Updates ride `PUT /v1.0/card/instances` with the instance's `outTrackId`; the
manager rate-limits them. Group cards land in `dtv1.card//IM_GROUP.<conversationId>`.
A direct session's robot space names a person, not a room — there is no
`IM_GROUP` analogue — so its card addresses who asked, taken from the identity the
manager hands over (the sender of the message that started the task), else the
last sender on record. When neither exists the manager falls back to the text ack
line; in practice that line is nearly unreachable, because a card is always a
reaction to a message that just refreshed the record — the fallback is defensive,
not a path a person normally sees.

## Outside contacts in group chats

A consent card sent to an outside contact without a staff ID uses
[DingTalk's union-ID mode](https://open.dingtalk.com/document/orgapp/interface-for-creating-a-card-instance).
The button callback's [`userId`](https://open.dingtalk.com/document/orgapp/event-callback-card)
then carries a union ID, not a staff ID. LumenBox matches it to the same
`sid:` identity as the person's messages, using the optional
[`senderUnionId`](https://open.dingtalk.com/document/development/receive-message)
on an earlier bot message. It remembers that match across restarts for the same
DingTalk door and app. A match does not grant permission to answer.

If the bot has not seen that ID, the press does not answer the request. The card
also explains how to @mention the bot and reply with `/consent <审批编号> 允许`,
`/consent <审批编号> 一直允许`, or `/consent <审批编号> 拒绝`. The number binds the
reply to that card, even if another request arrived or the host restarted.
Staff cards, including those already sent, keep using staff IDs. Questions
on DingTalk still go out as text, not as cards.
The external-account flow is based on the documented fields and isolated tests;
it has not yet been verified in a live DingTalk group.

## The consent card after its request has ended

A consent request can end without anyone pressing the card: answered in the app,
expired, or withdrawn with its work. The host then rewrites the instance with the same
`PUT /v1.0/card/instances`, by the `outTrackId` it kept when the card was delivered
(kept on disk, so this also happens after a restart). The variables it sends:

| Variable | Value |
|---|---|
| `title` | how it ended, then the agent's name |
| `description` | how it ended, a blank line, then the request as it was asked (without the stakes line) |
| `ended` | `"true"` |
| `mark` | how it ended, by itself |

A template that binds only `title` and `description` already shows the ending. The
buttons are part of the template: they disappear only if the template hides them when
`ended` is `"true"`, which is a change made in the card console. Until then a press on
an ended card is answered with "no longer waiting" and decides nothing.

The card platform refuses a rewrite of an instance it no longer keeps. A refused
rewrite is logged (`could not be redrawn as ended`), the card stays as it was, and the
request has ended regardless. DingTalk has no question card; a question goes out as
text and, when it ends elsewhere, one line follows in the same chat.

## Outbound media, without a public URL

Files and images go up through the legacy `media/upload` endpoint for a
`mediaId`, then out as robot messages: `sampleFile`
(`{mediaId, fileName, fileType}`) and `sampleImageMsg` (`{photoURL}` — the image
key reads the id out of `photoURL`, verified against production usage elsewhere).
Caps follow the endpoint's own buckets: 10 MB images, 20 MB files; past one the
send refuses loudly and the file stays in the chat's outbox. Media has no webhook
road — a session webhook carries neither files nor uploaded keys — so these always
ride the robot REST APIs, which need only the access token the adapter already has.

## Deliver-once guarantees, and the seam left open

The business `msgId` dedupe catches redeliveries across reconnects. It cannot
catch a sender's client retrying a send, because the retry mints a fresh msgId —
observed as one paste arriving as two admitted frames 0.9 seconds apart, the
prompt written into the transcript twice. A second net keys on the words: same
room, same collapsed whitespace, inside ten seconds → the later copy is dropped
and logged. The price is deliberate: a person who genuinely repeats a line inside
the window loses the repeat.
