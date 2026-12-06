<!-- doc: 101-speaking-unprompted
     title: Speaking unprompted: what a member says to a person nobody asked it to say
     family: spec
     status: current
     domain: unprompted-speech
     updated: 2026-12-04
-->
# 101. Speaking unprompted: what a member says to a person nobody asked it to say

2026-11-20 (INV-1928). This document owns one question: when a member or the host says something
to a person that the person did not just ask for, **how many** of those go out, **whether** anybody
is there to read them, and **when** each one lands. Three pieces of work answered a third each
(INV-1576 and INV-535 the count, INV-741 the audience, INV-1853 the door a member has mid-turn) and
no page said how they fit. The moment — the subject of §4 — had no rule at all.

A reply to what a person asked is not this document's subject: it is the conversation
([docs/99](99-user-work.md) §3), and nothing here stands in its way.

## 1. What counts

A message is *unprompted* when no person is waiting on it:

- a routine's result reported into a chat, and a heartbeat's;
- a notice from the host about what it did or saw: a task's status line, a rescue, a follow-up
  on work that has gone stale, a daily digest, a routine paused because nobody writes any more;
- a `Tell` from a turn nobody is waiting on — a wake, a routine, a finished job.

It is *not* unprompted when a person is owed it or needs it: the reply to their message, the
acknowledgement of it, a question put to them, a request for their approval, a draft they approved,
a `Tell` on a turn they started and are waiting on (they are there, and asked), an operator's own
line typed into the console.

## 2. How many

Unchanged by this document, and owned by the code that counts: each member has a daily allowance
of unprompted messages (`push-budget.ts`), each room a daily allowance of the host's own
(`follow-up-budget.ts`). Past the allowance a message is held for the room's digest. What needs a
person is never held.

A routine that has stopped running behind something only a person can end — its agent is paused,
or its chat is waiting on an earlier request — is one of those: it is said once per cause, not
once per skipped window, counted on the agent's day and never held (`routine-stall.ts`, INV-2646).
It is also what §4.5 calls work that is stuck on the person, so it does not wait for a quiet
conversation.

An urgent event is another (`event-intake.ts`, INV-2643, [docs/118](118-event-intake.md)): what
the host says when a routine whose file declares `urgency: urgent` is fired, and that routine's own
report. Both are counted on the agent's day as what needs a person and never held, and neither
waits for a quiet conversation. Urgency is declared in the routine's file by a person; an agent's
write cannot add it (`routine-written.ts`), so the allowance is not something a member can lift
for itself.

The result of work a person asked for in a chat and the agent took to the background is not
unprompted at all (§1): it is owed, delivered by the host to the chat that asked, and counted
nowhere.

### 2.1 Waking a phone, and its quiet hours

A phone that asked to be woken (`PUT /api/v1/devices/self/push`, docs/110 §5) is woken by three
classes of wake, and which are held back is one table (`wake-rules.ts`, INV-2705) that the device
push path asks for every wake, a test wake included:

| Class | What it is | Held back by | In the phone's quiet hours |
| --- | --- | --- | --- |
| `completion` | work the person asked for reached `done` or `dropped` | the device's `level` being `needs-you`; its quiet hours | not sent |
| `needs-you` | something now waits on the person (an `/inbox` item: approval, question, stall), and a test wake | nothing (§2: what needs a person is never held) | sent, shown without sound (`Notification.silent`) |
| `urgent` | an event raised as urgent (§2, [docs/118](118-event-intake.md)) | nothing, ever | sent, and not silenced |

Quiet hours decide how loud, not whether: what needs the person reaches the phone at night and is
shown silently, so an approval asked at 02:00 is on the lock screen at 07:00. **After quiet hours
end, nothing a completion was held for is sent again** (`quietCatchUp: none`): the work is on
`/work` and `/changes` as ever, and the phone's diagnostics (`GET /devices/self/push/diagnostics`,
INV-2706) say each one was held and why. **The daily allowance applies only to unprompted messages**
(§2, `push-budget.ts`, INV-2795): approvals, questions, and other `needs-you` items are never held
back when an agent's daily unprompted allowance is spent. A completion is owed to the person who
asked and counted on no allowance; `urgent` is never held or silenced. An `/inbox` item that is
urgent (`InboxItem.urgent`) wakes as `urgent`.

## 3. Whether anybody is there

Unchanged: when no person has written to a box for a week, its routines pause and say so once
(`routine-idle.ts`, INV-741).

## 4. When: the conversation is quiet first

An unprompted message does not land in the middle of an exchange.

1. **The check.** Before an unprompted message goes into a conversation, the host looks at that
   conversation. If a person wrote there within the window (3 minutes unless set), or a member is
   in the middle of a turn that answers a person there, the message waits in a queue. It goes when
   neither is true any more.
2. **Order.** Messages for one conversation leave in the order they were queued, word for word.
   A message that arrives while others wait goes after them, even if the conversation is quiet
   by then.
3. **What restarts the wait is a person writing, and nothing else.** A member's reply, a member's
   own unprompted message, a routine's prompt, a teammate's message and a host notice do not.
   "A person wrote" is read from the record the host keeps of who each message was from
   (`heard-record.ts`); nothing in this rule decides it again.
4. **The wait is capped.** After 30 minutes (unless set) a message goes whatever the conversation
   is doing. Waiting never becomes losing: the queue is a file, a restart keeps it, and a message
   leaves it only when the door that carries it has taken it. The doors' own receipts keep it from
   arriving twice.
5. **What cannot wait does not.** Everything §1 lists as not unprompted goes at once. So does an
   unprompted message marked urgent — by policy: what its sender flagged as needing a person (a
   goal's verdict awaiting acceptance), a question's text and its expiry, work that is stuck on the
   person; or by the person: the kinds of notice they listed in the config as never waiting.
6. **A member may take its message back, or reword it.** Something that waits can be overtaken:
   the member's reply to the person says it first, or a later fact makes it wrong. The member is
   told the name its `Tell` waits under and may withdraw it or put new words in its place, where
   it stood in the order. In a live conversation that is how an unprompted line becomes part of
   the answer instead of a second message after it.
7. **One rule, every door.** A chat (Feishu, DingTalk, Telegram) and the page follow the same
   rule from the same queue. The decision is one function (`quietVerdict`, `quiet-delivery.ts`);
   every push into a chat passes the queue at the one sender all of them leave by, and `Tell` asks
   it in its own admission (`admitTell`), because a `Tell` also goes to the page.

What this section leaves alone: a routine's reply inside its own conversation on the page is that
conversation's record, not a message into somebody else's exchange, and is written as it always was.

## 5. What a person's feedback changes

When a person says an unprompted message came at a bad time, what a member learns is about
**time**: that kind of thing goes later, or at another hour. It does not learn silence. A member
stops sending a kind of message only when the person says outright not to be told about that kind.
The member's prompt says so in the paragraph about `Tell`.

Deriving such rules from reactions without being told is not built, and is not decided here.

## 6. Settings

| Setting (`config.json`) | Default | Meaning |
| --- | --- | --- |
| `quiet.minutes` | 3 | How long a conversation has been without a person's message before it is quiet. `0` turns the waiting off. |
| `quiet.capMinutes` | 30 | The longest a message waits. |
| `quiet.urgent` | none | Kinds of notice that never wait, by the leading words of what the notice is about as the log prints it (`"rescued"`, `"report from"`). |

## 7. What this document refuses

- A second place that decides when an unprompted message goes. A new door asks the queue.
- A second test of "is this a person". The heard record answers.
- Dropping a message because the conversation stayed busy.
- Reading "not now" as "never".
