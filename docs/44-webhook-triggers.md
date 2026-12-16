<!-- doc: 44-webhook-triggers
     title: Webhook triggers
     family: decision
     status: current
     updated: 2026-11-05
-->
# 44 · Webhook triggers

*2026-09-09. A URL per routine, so anything that can make an HTTP request can set an agent
working. Companion to the skills/routines mechanism (a routine is a skill file; the SKILL.md contract
is [docs/93](93-skills.md)).*

## What was missing

Three ways to start work existed: a person typing, a timer (`schedule:`), and a chat message
(`trigger: message`). There was a fourth door in the MCP face — `assign_task` — but it speaks
JSON-RPC, which a phone cannot.

The shape that was missing is the one every automation tool on earth already speaks: **POST a
body to a URL with a header**. An iOS Shortcut on a share sheet, a Zapier step, a GitHub Action,
a button on a page, a cron on another machine. Without it, "I saw something on my phone and want
it filed" cannot be built, however capable the agent behind it is.

## The mechanism

A routine declares it:

```
---
name: File it
description: reads whatever arrives and writes it into the knowledge base
trigger: webhook
agent: Ada
deliver: feishu:oc_...      # optional, for a chat that should hear the result
---
1. Read what arrived. It is a link, or a note, or a share sheet payload.
2. ...
```

The host mints a URL and a secret the first time it sees the routine, and shows them in
Settings → Automations, with a Copy button that gives you a working `curl`. The URL never
changes; the secret can be rotated without changing it, so a leak does not mean rebuilding the
shortcut on your phone.

```
POST https://your-host/hooks/<id>
Authorization: Bearer lmbxhook_...
<any body>
```

The body arrives in the routine's turn verbatim, fenced, and labelled as data — whoever holds
the URL can put any words in it, and the prompt says so plainly rather than hoping.

## The decisions

**Per routine, not per installation.** A secret that goes into a phone will end up in a
screenshot. The blast radius has to be one routine.

**The secret is not in the skill file.** Skill files live in the box: readable by every agent,
copied into templates, shared with whoever the box is shared with. It lives in
`~/.agentbox/webhooks.json`, mode 600, which is the only place it exists.

**202, immediately.** The caller is a phone on a train or a CI step with a two-second timeout.
The work is started and the response says "accepted" — which is the truth. What happened is in
the app, where the person is.

**Refusals are uniform.** A wrong secret and an id that does not exist answer identically, so
the endpoint cannot be used to find out what runs on this machine. Only the ledger knows which
it was.

**Overlapping calls.** An ordinary call arriving during a run is recorded in the
local schedule ledger (including the body) before HTTP 202. It waits for the original
runner and trigger settings, then passes the current checks. When the host can confirm
that the binding changed or the routine switched to observe mode, it records the old
input as skipped. A temporary catalog outage leaves the input queued. Automations
shows queue length and the oldest wait. Age alone never expires an event. A queued direct reply stays
direct even after restart. Check Automations for pending work. Two requests without a
stable incident ID are separate inputs, even if their bodies match. Avoid retrying on 202.

**64 KB.** Beyond that it is a file transfer, which is not what a trigger is for. Send a link.

**GET does nothing.** A link preview, a crawler, or a browser opening the URL out of curiosity
must not start work.

**Same rails as everything else.** The turn runs through the ordinary path: the routine's agent,
the policy gate, the budget, the pause switch, the automations list, the same records. A webhook
routine that is paused does not fire, and a box over budget stops rather than draining.

**During a Host restart**, once the port is listening, an authenticated request can wait up to
25 seconds for recovery before it starts. A full queue or an expired wait returns HTTP 503 and
doesn't run the routine; retry after the delay in the `Retry-After` header. A disconnected request
that was still waiting is discarded. If your proxy or sender times out sooner, configure retries
for periods when the Host is down or still recovering. In Kubernetes, the Service routes only
to ready Pods, so a sender using that Service still needs retries across a restart.

## Reaching it from a phone

The URL points at whatever this installation is reachable at. On a laptop that is
`127.0.0.1:7777`, which a phone on mobile data cannot reach. Set `AGENTBOX_PUBLIC_URL` to an
address that resolves from outside — a tunnel, or a host on your network — and the page shows
that instead. Until then, the automations page says plainly that the URLs are local.

## Waiting for the answer

`?wait=<seconds>` (up to 55) holds the connection until the routine finishes and returns what it
said:

```
POST /hooks/<id>?wait=30
→ 200 {"done":true,"said":"Filed at /home/box/work/inbox/2026-09-09-webhook.md"}
```

A shortcut can then show the result instead of trusting that something happened. If the routine
outlives the wait the answer is `202 {"done":false}` — the work is not cancelled, and the run is
in the app. Time spent waiting for Host recovery uses this budget too. If it uses up the budget,
the request can still start the routine and return `202` without waiting for its answer.
The timeout doesn't turn a refused start into acceptance or send the result to the routine's chat.
Omit `wait` if you only need the acceptance response.

## Signed bodies

GitHub, Stripe and everything shaped like them do not send the secret; they sign the body with it.
Both are accepted: `Authorization: Bearer <secret>`, or an HMAC-SHA256 of the raw body in
`X-Hub-Signature-256` (also `X-Signature-256`, `X-Lumenbox-Signature`), with or without the
`sha256=` prefix. The routine's own secret is the shared secret, so a GitHub webhook needs no
proxy in between. The body is compared as received — re-serialising JSON breaks every signature,
which is why the handler keeps the raw text and authenticates after reading it.

## How often

Thirty calls per ten minutes per routine, on top of one run in flight. Over that is `429` with a
`Retry-After`. The counter is in memory, so a restart forgives — the right side to err on for
something whose real backstop is the budget. What this stops is the pathological case: a
misconfigured shortcut, a retrying CI job, or somebody with the URL firing it until the month's
spend is gone.

## When (INV-115)

A signed body proves who sent it, not when. A sender that can put the time into what it signs
gets a replay window, Stripe's shape: send `X-Lumenbox-Timestamp: <unix seconds>` (an ISO instant
is read too) and sign `<timestamp>.<body>` instead of the body. The door refuses a timestamp more
than five minutes from its own clock, in either direction, and refuses it the same way it refuses
a bad secret. Without the header the body-only signature is accepted as before, because GitHub
does not send one; the replay window is the sender's to opt into, and a shortcut on a phone can.

## Rotation has an overlap (INV-116)

"New secret" keeps the old one working for a day. A secret that went into a phone is updated
when somebody gets to the phone, and a rotation that cut it off at that instant broke every
shortcut until then. A second rotation inside the day replaces the previous secret — there are
never three — and "Stop it now" beside the old secret's expiry ends the overlap at once, for the
rotation that was because of a leak.

## Still open

(Nothing recorded here at the moment.)


## Commitments a routine writes down are checked (INV-528, 2026-09-14)

A weekly retro said "send the reminder before 9/11" and did not; the sentence lived in a
document. Now a delivering routine's report may carry a `## 下周改` / `## Next week`
block, one item per bullet with a date; when the report is delivered the host reconciles
each item against the board and the scheduler (`src/host/commitments.ts`): a commitment
is held by a task card that matches it (shared key words, or its id named) with a due
date on or before the item's, or by an `@at` routine due by then. What nothing holds is
reported in the same chat. Report text cannot start work or create reminders.
Every run's commitments and checks go
to `~/.agentbox/commitments.jsonl`, and the next run of the same routine opens with where
last time's stand — a commitment repeated without a card is a finding the person reads.
`SchedulerDeps.run` carries the routine's slug; `priorCommitments(slug)` is the prompt line.

**What a card has to be to count (INV-534, 2026-09-14).** The first reconcile searched
the whole board by word overlap and took the first hit, whatever state it was in — so a
weekly retro promising "send the weekly reminder" every week was satisfied by the card it
had finished, or dropped, weeks ago. A carrier must now be live, or finished after the
commitment was written (`canCarry`); a card due the 20th no longer satisfies "by the
19th" (the day of slack is gone; both sides are end-of-day UTC); and each item is bound
to the task id the last run tied it to, so a repeated commitment keeps meaning the same
card instead of drifting onto whatever shares the most words today (`bindingsOf`). The host records the cards that exist at delivery. A commitment nobody restated this week does not
disappear: unfinished items are carried forward on the record with the run that made them,
and the next opening lists them under "Still open from before". `runNow` and webhook runs
go through the same path as the timer — same slug, same opening, same reconcile — because
"run it now" being a different code path meant clicking it tested everything except this.
