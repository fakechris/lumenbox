<!-- doc: 118-event-intake
     title: The event intake as built: three ways an event is handled, and what an urgent one may cut off
     family: decision
     status: current
     updated: 2026-12-05
-->

# The event intake as built: three ways an event is handled, and what an urgent one may cut off

2026-12-04 (INV-2643). [docs/117](117-unattended-work.md) §3.3 decided that a question in a chat,
a call to a routine's URL, a message a listener matches and what a routine finds are one thing —
an event — handled one of three ways. This records what was built for it, the choices §3.3 left
open, and what was left out. The code is `src/host/event-intake.ts`; its header is the short form
of this page.

## 1. One function, one ledger

Every source calls `EventIntake.take`. An event has a source, a subject, the conversation the
agent's work on it happens in, where an answer goes (a chat or a thread key; absent, the agent's
own person, else the admins) and an urgency. Each is a line in `events.jsonl`, and so is every
step of how it was handled: `answered`, `silent`, `accepted`, `delivered`, `lost`, `raised`,
`refused`, `reported`, `failed`. The file keeps every open event and the newest closed ones.

| Source | Where it is taken | Urgency |
| --- | --- | --- |
| A message to the agent in a chat | the chat door's `ask` (`answerEvent`) | normal |
| A call to a routine's URL | `Scheduler.fireWebhook` | the routine's |
| A message a listener matched | `Scheduler.heard` | the routine's |
| What a scheduled run reported | after the run, from what its report carried | the routine's |
| A routine that stopped running | the stall notice (`routine-notices.ts`) | urgent only when the routine's is |

A new source is another caller of `take`. Reading a chat's un-addressed lines with a cursor the
host keeps (§3.3's fourth adapter) is not built.

## 2. Which of the three is not a judgment call

§3.3 says "decided by a rule where one exists and by a cheap judgment where none does". No second
model call was built, because none was needed to get the three outcomes:

- **Urgent is declared.** `urgency: urgent` in the routine's file, read in one place
  (`urgencyOf`, `event-urgency.ts`). A message from a person is never urgent in this sense: it
  already opens a turn that waits for nothing.
- **Answered now or taken to the background is what the answering turn does.** The agent answers,
  or forks with `background` and ends its turn. The host observes which (the fork record's events)
  and writes the disposition; it does not predict it.

Rules an administrator writes about which events are urgent (`rules.ts`), and urgency a caller
states per call, are not built.

**Only a person makes a routine urgent.** Urgency lifts two host-enforced limits — the daily
allowance of unprompted messages and the quiet window ([docs/101](101-speaking-unprompted.md)) —
and stops other work. An agent's write that adds the line loses it (`routine-written.ts`).

## 3. Taken to the background: the host delivers

A fork started while a chat's event is being answered is that event's. When the answering turn
ends with such a fork still at work the event is `accepted`: what the turn said is the
acknowledgement, and a turn that said nothing is given the host's own sentence to send. When the
fork's findings reach the agent, what the agent says of them in that turn is the result, and the
host sends it to the event's chat or thread as something owed: not counted against any allowance,
not kept waiting for a quiet conversation. A turn that says nothing falls back to the fork's own
findings.

Where to deliver is in the ledger, so a restart keeps it. A new process looks at every open event
(`recover`): a result that landed while nobody was delivering is delivered; a fork the restart
dropped (docs/32 §1) is said to the asker as lost, by the host, before the agent's own turn on the
dropped fork — whose reply is delivered too. A fork still running across a restart does not exist:
the sweep drops it, and that is the lost case.

## 4. Raised: what makes way, and what never does

An urgent event that starts work — a run of its routine — takes the agent's attention until that
work ends. The rules are `EventIntake.mayCutOff` and `AgentBus.supersede`:

**Cut off**

- a routine's run in its own conversation. It ends at its next round, is written down with
  `superseded_by_urgent`, is not counted toward the failure streak or the exception list, and runs
  at its next window;
- a fork whose parent turn is over (background work). It is held, not read (`urgent-hold.ts`): its
  record says it is waiting on the urgent event, and when the urgent work ends it is told what
  happened and goes on in the same conversation, reporting once;
- the same routine's own run in flight, when a second urgent event for that routine arrives: the
  run in flight makes way instead of the event being refused as "already running".

**Never cut off**

- a turn a person opened, in any conversation. The bus refuses whatever was selected — the rule a
  priority message already keeps. A person being answered in a chat is told that the agent is also
  handling something urgent;
- a fork whose parent turn is still running: it is part of that turn;
- a conversation waiting on a person's approval or answer. The policy gate does not say which turn
  an approval belongs to, so while any approval of the agent's is unanswered nothing of that
  agent's is cut off;
- the event's own conversation; a main conversation; a chat's conversation.

An event that starts no work — a refused call, a stall — cuts nothing off.

The person is told when the event arrives, not when the agent has finished: in the routine's chat,
else to the agent's own person, else the admins; counted as what needs a person and never held. The
routine's own report is exempt the same way. The event is one urgent line the person is told about,
first among what they have to read and open until a person dismisses it; a second event of the same
routine updates that line. It is information, not an entry under "Needs you" (amended 2026-12-05,
INV-2738, [docs/121](121-what-needs-you.md) §3): what needs the person is only what the event's own
work asks of them — a question, an approval, a secret — and that ask is the entry.
An agent that could not take the event (paused, or the routine's own conversation is waiting on a
person) leaves it refused, and the person is told that. (Since INV-2694 once per cause, and so for
a routine that cannot fire: §5.)

## 5. An event its routine could not take

2026-12-04 (INV-2694). As first built, only an agent that could not take an event (paused, or the
routine's own conversation waiting on a person) reached the intake as `refused`. The scheduler's
earlier answers did not: a routine switched off, held by the host, or with `mode: off` gave its
caller a 409 and wrote nothing, and one in observe mode wrote its "would run" row and no event. An
urgent alert was most likely to be lost exactly when its agent or its routine was stopped. The
rule and the fold are `src/host/event-undelivered.ts`.

**Every such event is on the ledger**, `refused`, with the cause as a word (`cause`) and a
sentence (`detail`): `routine_off`, the hold's own code (`consecutive_failures`, a missing
credential, nobody writing), `mode_off`, `mode_observe`, `member_paused`, `member_busy`. Nothing
starts and nothing makes way. This is so for a routine that is not urgent too, and nobody is told
of that one.

**An urgent one is told once per cause.** The urgent events a routine could not take since it
last ran are one thing, as a stall's windows are (docs/117 §3.5): the person is told at the first
event of a cause — by the door every urgent event uses, so past the quiet window and the daily
allowance — with the way out in the stall's own words (`wayOut`). Each later event is recorded
with no `raised` step, updates the one urgent line with its words and the count, and
is said to nobody. A different cause is said once more, and so is the same cause begun again
where the host knows since when it stands (a hold, an agent's pause). The count is folded from
the ledger's own lines and kept when the ledger is compacted, so a restart neither loses it nor
says it twice.

**Observe and off stay what they are.** An urgent event never makes a routine that is off or
observing run. INV-2694 proposed only recording an event that finds its routine in observe mode;
it is told once like the others instead, because a routine an agent creates starts in observe
mode (INV-2654) and a person who then marks it urgent has a monitor
that silently does nothing until somebody reads the Automations page. One message per cause is
the smaller cost.

**The caller is told its call was recorded.** The status is still 409 — the stable surface is
unchanged — and the body says the call was recorded and is not run later (`"recorded": true`
beside `error`). A call to a routine in observe mode keeps the answer it had; it never was a
conflict.

**Nothing is replayed when the cause clears.** Resuming the agent or turning the routine on
starts no run for the events recorded meanwhile: an alert acted on hours late can be wrong, and
nothing says which of them would still be worth acting on — the trade the scheduler already
makes for missed windows. The urgent line stays until a person dismisses it. The
routine's next run, whatever starts it, is told once and in the host's words how many urgent
events it missed, since when and why (`undeliveredNote`); what the missed calls said is not
repeated to it.

Not covered: a call refused because the operator disabled the automation entry, or because no
agent may run the routine, is still a 409 with no event — there is no agent to record it under.
A routine switched off or set to `mode: off` twice, with no event delivered in between, is one
cause: the host does not know when a person changed the file.

## 6. Who reads the ledger, and how

2026-12-04 (INV-2695, INV-2712, INV-2711). The ledger was written and read by nobody but the
server. It is read now in four places, all through one projection, `eventsFor` / `eventView`
(`src/host/event-ledger.ts`): the System page's *Events* view (`GET /api/event-ledger`),
`agentbox events` (from the file, so it answers with the host down), `GET /api/v1/event-ledger`
and `/event-ledger/{id}`, and the event an urgent item of `GET /api/v1/inbox` carries (an urgent event itself with `include=information`)
(`InboxItem.event`, the routine's latest urgent event, `eventOfEntry`). Each says where the event
came from, the words it arrived with, its urgency, where an answer goes, every step, whether
anything is still owed and the background run it waits on — which the page opens.

- **Who may read an event is who may read its agent**, the rule of what waits on a person
  (`web/decisions.ts`). In `/api/v1` an event out of reach is 404, and a credential that may not
  read conversation text gets no words.
- **The words are data.** They are what somebody outside sent; every reader shows them as text,
  and held values are scrubbed from them and from each step's sentence on the way out.
- **The ledger stays a feed.** Every open event and the newest 300 closed ones. What a person later
  has to account for has a record of its own — a routine's runs, a decision, an exception — and an
  event's handling is history, not something anybody signs off. An archive would be a second
  record of the same facts.
- **Waking a phone** is one table (`src/push-gateway/wake-rules.ts`, docs/101 §2.1): an urgent
  item is the class `urgent`, which nothing holds back and which is never silent; an ordinary
  needs-you goes through quiet hours (silently) and nothing holds it back; a completion is held
  only by the device's level and its quiet hours. The daily allowance of unprompted messages
  (`push-budget.ts`) caps an agent's chat messages, never a wake (INV-2795).

A routine's own run history reaches `/api/v1` the same way: `GET /api/v1/routines/{id}/runs` is
`routineRunsFor` (`src/web/routine-runs-routes.ts`), the function the page's
`GET /api/schedules/runs` answers with, and its skipped windows are the stall the exception list
keeps (`routine-stall.ts`). A message in a routine's own conversation carries `routineId`.

## 7. Left out

- A model's judgment of urgency, administrators' rules, and urgency stated per call.
- A switch for urgency on the Automations page: it is a line in the file.
- Holding back routine windows that come due while urgent work is in progress: they start beside it.
- The week-long scenario of docs/117 §5 as one episode. Its three intake assertions are each a
  scenario in `event-intake-scenario.test.ts`.
