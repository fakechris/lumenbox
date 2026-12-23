<!-- doc: 121-what-needs-you
     title: What needs you: four kinds of output, three questions per item, and when acceptance exists
     family: decision
     status: current
     updated: 2026-12-23
-->
# What needs you: four kinds of output, three questions per item, and when acceptance exists

2026-12-05. A decision record, backed by an audit of the code at `origin/main` 8bf54538. It fixes
what an agent's output becomes for the person — a line they may read, or something that waits on
them — and what every item that waits on them must say. It builds on the user-work spec
([docs/99](99-user-work.md) §4.1 and §6), the result-and-request cards ([docs/115](115-conversation-interaction-polish.md)),
the event intake ([docs/118](118-event-intake.md)) and the attention projection (`src/host/attention.ts`).
Where this record changes a rule another document states, §9 says which; the spec is brought in
line by the change that implements it, not by this record.

The owner's principle, which every rule below applies: **ask the person only at the moments that
need them; ask for information only where it is truly required; for each situation, decide what
the person should see and what they can do.**

## 1. The problem, as it was met

Four views of the rebuilt page on 2026-12-05, one piece of work:

1. **"1 needs you" did not lead to where it happened.** Pressing the count opened a short summary
   card in a popover over the conversation. The message it was about — where the person asked and
   where the agent answered — was not shown, scrolled to or marked.
2. **One delivered file appeared as three results.** The agent delivered `pending-confirmations.md`,
   then delivered it again after fixing one reference. The panel's Result listed both deliveries as
   separate files, plus a third line holding the file's absolute path in the box.
3. **A question became a sign-off.** The person had asked a question ("what are the seven things
   waiting for me? I have nowhere to see them"). The agent answered it and wrote the answer into a
   file. The work then read "Finished, waiting for you to look", with **Confirm and close** and
   **Send back** — as if an answer to a question needed acceptance.
4. **Files under Result could not be opened.** Pressing one did not show it.
5. **The process list was commands.** Lines such as `bash cd /home/box/work && …` — true, and
   meaningless to a person.
6. **"Stop this work" was offered everywhere and explained nowhere.** It did not say whether
   messages already sent are recalled, whether monitoring stops, whether other routines keep
   running, or whether the work can be resumed. A button that might do any of those is one a
   person is afraid to press.

## 2. What the code does today (summary of the audit in §8)

- **Every message a person sends becomes a task.** Admission creates an "automatic" task for each
  new request, titled with its first line (`src/host/work-root-store.ts:266-278`).
- **Whether an answered question then asks for sign-off depends on which tool the model happened
  to call.** If the turn simply ends, the automatic task closes as `done`
  (`src/host/turn.ts:1603-1606` → `src/host/tasks.ts:479-481`). If the agent calls `Tasks` with
  `submit` — which the tool's description tells it to do to "deliver your result"
  (`src/host/tools.ts:1687-1689`) — the task moves to `review` (`src/host/task-delivery.ts:36`), and
  the settle rule keeps it there because **a file was handed over** (`src/host/review-settle.ts:65`,
  the `files` reason, INV-1904). Stage `person/review` (`src/host/task-stage.ts:81`) becomes phase
  `review` (`src/host/work-reading.ts:99-102`), which the page draws as a result to confirm
  (`src/web/next-logic-ui.ts:70`, `src/web/next-result-ui.ts:191-243`) and counts in "N needs you"
  (`src/web/next-dock-ui.ts:55-66`, `src/web/next-focus-ui.ts:85-97`).
- **"Needs you" holds 21 kinds of item from 29 sources**, of which 13 are information, not
  decisions; the sidebar counts all of them (`src/web/next-focus-ui.ts:207`), although the server
  already marks which are decisions (`src/web/server.ts:5903`, `DECISION_KINDS` at
  `src/host/attention.ts:138`).
- **Only an AskUser question lands on its message.** Its id is carried to the transcript read and
  scrolled to (`src/web/request-thread.ts:64-71`, `src/web/next-chat-ui.ts:589-599`,
  `src/web/next-views-ui.ts:317-331`). Every other item opens the work's panel or a popover.

## 3. Four kinds of output, and the rule that sorts them

What an agent produces is one of four kinds. The kind is decided by **what happens if the person
does nothing**, not by where the item came from:

| Kind | What it is | What the person sees | What they can do | Reaches "Needs you" |
|---|---|---|---|---|
| **For your information** | A question answered, a routine's report, something done, a notice, a default about to apply | A line in the conversation (or the place it concerns) and an unread count | Read it. Where it carries a default, one button that undoes or vetoes it ("Keep it open") | No |
| **Worth a look** | A file delivered, an analysis or verification report, a supervisor's note | A line plus the thing itself, openable in one press | Open it. Say in the conversation if it is wrong | No |
| **Needs something from you** | Something only the person has: a secret or credential, a fact, a choice only they can make, an action outside the box, a concrete decision requested about unfinished work | Asked in the conversation, saying what is missing, why it is them, and what happens if they do not answer | Answer, act, or put it off | **Yes** |
| **Needs your approval** | The agent wants to do something that leaves the box, cannot be undone, costs money, or widens what it may do | Exactly what will happen, to what, on whose behalf | Approve or refuse | **Yes** |

**The classification rule.** An item reaches "Needs you" only when **silence is not safe**: the work
cannot go on without the person, or what would happen next leaves the box, cannot be undone, costs
money or changes a permission. An item that carries a default which is safe and reversible — "it
closes on Friday", "it resumes tomorrow", "it will be archived" — is information with the default
stated, not a decision, however useful a button on it is. Work that was **set up to be accepted**
(§5) is the one further thing that waits on the person.

Two consequences, both deliberate:

- A message from the person never produces acceptance by being a message. The host cannot tell a
  question from a request by reading it, and must not try; it can tell whether the person **set up**
  acceptance (§5). An answered question, a routine's report, and a reply into a chat are therefore
  information or worth a look, never "done, waiting for you".
- The unread count and "Needs you" are two numbers. A person with forty unread lines and zero items
  under "Needs you" has nothing they must do.

## 4. Three things every "Needs you" item answers

Each item, wherever it is shown (the sidebar, the conversation's count, the inbox, a phone), says:

1. **What it asks of you, in one sentence.** The action, not the category: "Paste the API key for
   the billing account", not "Delivered, waiting for you to confirm".
2. **Where it is.** Pressing the item opens the conversation it belongs to, loads the window that
   contains its message, scrolls to that message and marks it. The answer is given there. Items that
   are not about a message (a routine paused by the host, a door that cannot deliver) open the place
   that resolves them — the routine, the door's settings — never a dead row.
3. **What happens if you do nothing.** A stated default and when it applies: "With no answer it goes
   with the second option at 18:00", "Refused automatically tomorrow at 09:12", "Stays paused until
   resumed; nothing else is affected". An item that cannot state one is not ready to be shown.

The anchor for (2) is already in the record: a transcript entry carries the turn that produced it
and the ids of the messages that caused it (`turnId`, `causedBy`: `src/web/transcript.ts:144`,
`src/host/turn.ts:2023`); a task carries the message that opened it (`sourceMessageId`,
`src/host/work-root-store.ts:272`) and, per change, the turn that made it (`TaskChange.run`). An
item points at the message that asked — the agent's message for a question or a request, the
delivering turn for a result to accept. The AskUser path (`questionId`, §8f) is the mechanism; it is
generalised, not replaced. The focus popover (`src/web/next-focus-ui.ts:58-134`) stops being where
"N needs you" leads; whether it survives as a second way in is left to the implementation (§10).

**What waits on the person ends where it is shown** (INV-3415, INV-3416): its row, and the message a press landed on, carry a
press that settles it or sets it aside — count the work as done, leave the routine off, dismiss the entry until it happens
again. A button the host would refuse is not drawn, and work already answered never asks for permission again.

**A request put to one person is theirs** (INV-3422). When a member asks, the board keeps whom the request waits on with the
request itself (`TaskWait.on`), and every surface reads that one fact: the list, the card in the conversation, the work's
panel, the phone and the chat. A shared sandbox shares the place of work, its files and the conversation; it does not share a
person's decisions, and neither does managing the installation.

- Only the person it waits on answers it, puts it off or moves its card. The board decides, so no door can differ.
- Anybody else who can open the conversation may still write: what they write stays on the work as a remark, the member can
  use it, and it settles nothing. The request stays on its person's list with the answers it offered.
- A request that names no person (an agent asked for the work) is read as it was. Nothing here says everybody may answer it.
- On a personal installation there is one person, at the page and in every chat.
- What was asked and the answers offered are the kept fields (`wait`, `choice`), never the newest line of the history: a
  flag, a nudge or a remark written afterwards takes no button away.

There is no way to answer on somebody's behalf and no setting for one. Work handed over, a question put to a whole team and
a duty rota are different things, each needing its own record, and none exists yet.

## 5. When acceptance exists

**Confirm / Send back is offered only for work that was set up to be accepted**, and nowhere else:

- the person asked to see it first (`Task.signOff`), or wrote acceptance criteria
  (`contract.acceptance`), or a person is named as its reviewer — today's `asked` reason
  (`src/host/review-settle.ts:66`);
- other live work waits on this result and would start on it (`blocks`, `review-settle.ts:64`).

It is **never** offered for an answered question, a routine's report, a reply into a chat, or a
request that was admitted automatically from a message and carries none of the above. For those the
result ends on delivery (`closed: "delivery"`, never counted as accepted, docs/99 §4.1), whether the
agent ended its turn or called `submit`. A task an agent made, for itself or a teammate, follows the
same rule (INV-2941): with none of the above it ends on delivery, unless a reviewer is named on it, a
check was authorized for its goal, or a person has written on the result since. The button itself is
drawn for a person only when the gate that takes the press (`mayDeliverOn`) would take theirs. Today's other reasons change kind:

| Reason today | Becomes |
|---|---|
| `files` — a file was handed over | **Worth a look**: the files are listed on the line and openable; no sign-off |
| `unfinished` — handed back incomplete | Record progress and the reason for stopping. Only an explicit request for a person appears among their decisions. |
| `undecided` — a check could not decide | Acceptance only if the work was set up to be accepted; otherwise worth a look, with the check's words |
| `remarked` — somebody wrote about it after delivery | Not a reason. A person's remark is a message to the agent, which reopens the work as any message does |

The "submit vs. turn end" difference (§2) disappears with this: both end a non-accepted request the
same way.

## 6. What "Stop" must say

**Stop is not a primary button.** It moves into the work's "…" menu. The composer's Stop while a
turn runs (`src/web/next-stop-ui.ts`) is a different act — interrupt this turn — and stays where it is.

When Stop is offered, it says what it does **for this piece of work**, from the record, not from a
fixed sentence:

- **What stops**: read off the cancellation preview the server already computes and the page throws
  away (`src/host/work-control.ts:52-120`; the page uses only its token,
  `src/web/next-panel-ui.ts:217-225`): the running turn, background runs, jobs and commands, open
  questions (cancelled), pending approvals (refused), delegated sessions (closed), model routes
  (revoked). Said as words ("1 background run, 1 approval waiting for you"), not resource kinds.
- **What does not stop or come back**: messages and files already sent are not recalled; anything
  done outside the box is not undone (the preview's own `unknown` line, `work-control.ts:114`);
  other work and other routines are not touched — and, where the work holds its conversation, the
  routines there **start running again** (`src/host/attention.ts:276-288`).
- **Whether it can be resumed: it cannot.** A cancelled root refuses every later move
  (`src/host/tasks.ts:515`, `src/host/work-root-store.ts:182,228`: "begin a new request explicitly").
  The button says so: "To pick it up again, ask again." This corrects the proposal that stopping is
  resumable (§11).
- **No confirmation step when nothing is lost**: when the preview lists nothing running and nothing
  pending, Stop acts at once and says what it ended. When something would be cut off, the list above
  is the confirmation.

**Every person who may stop work gets the same truthful Stop.** Today only an admin gets the preview;
anyone else's press drops the task at once with no confirmation
(`src/web/next-panel-ui.ts:226-228`), and dropping a task whose agent is mid-turn does not cancel
the root (`src/host/task-attention.ts:37` returns while the conversation is active — inferred from
the code, not reproduced). Stopping a background run (`src/web/next-fork-ui.ts:299-317, 381-387`) says
what becomes of the run's partial findings and of the work it was sent for.

## 7. Files and process

**Files.**

- **One entry per file**, keyed by its path in the box: the newest delivery shown, earlier ones under
  it as versions with their time and note. Today a revision is a second entry because the dedupe is
  name and bytes (`src/host/task-deliverables.ts:103-105`).
- **Every file entry opens the file** in the page — the preview the conversation card already has
  (`src/web/next-need-ui.ts:62-88`), with download as a second action. The panel's Result links are
  bare downloads (`src/web/next-panel-ui.ts:81-87`, served `attachment`, `src/web/deliverable-routes.ts:38-42`),
  and so are the Review tab's (`src/web/next-review-ui.ts:217-221`).
- **No absolute paths.** Paths are shown relative to the work directory. The absolute-path "file" in
  Result is not a file: it is a free-text evidence line from `submit` (`src/host/task-delivery.ts:27`,
  `src/host/work-reading.ts:141-146`) drawn with the file style and no link
  (`src/web/next-panel-ui.ts:88`). An evidence line that names a delivered file folds into that file;
  any other evidence is drawn as text, not as a file.
- **A file link in the conversation opens the same thing** as the entry. Today a path in the
  conversation opens the live file in the box (`src/web/next-chat-path-linkifier-ui.ts:5-27`), while
  the panel serves the kept copy. A path that was delivered opens the kept copy's newest version; a
  path that was not opens the box file, as now.

**Process.**

- **Collapsed by default**, a single line ("12 steps · 4 min"). Today it is an open section of up to
  twelve rows (`src/web/next-panel-ui.ts:150-171`), which contradicts docs/99 §6 (process "in plain
  language" at the detail level, tool calls only under diagnostics).
- **Expanded, it says what was done in words.** The words exist: `activity-phrase.ts`
  (`activityPhrases`, line 286) already renders a call as "running a command (git)", "reading
  notes.md", and the conversation uses it (`src/web/transcript.ts:323`,
  `src/web/next-chat-ui.ts:458`). The panel's steps are built without it — `name` plus the first line
  of the raw argument (`src/web/task-execution.ts:138`, drawn at `next-panel-ui.ts:161`). Consecutive
  steps with the same phrase fold to one line with a count; the agent's own narration between steps,
  where it said any, is the line's text. No model call is added to summarise. The raw command stays
  in the diagnostics tab.

## 8. Audit

### a. Every kind of item that reaches "Needs you" today

Sources: `attentionFor` (`src/host/attention.ts:145-409`) over the records `decisionsFor` gathers
(`src/web/decisions.ts:69-103`); items the page adds for admins and from its own ledgers
(`src/web/server.ts:5893-5903`, built by `listedItem`, `attention.ts:438-464`); secrets the client API
adds (`src/web/client-api/inbox.ts:139-146`); and cards held in the conversation's dock
(`src/web/next-cards-ui.ts:176-184`). The client API names 16 kinds (`INBOX_KINDS`,
`src/web/client-api/schema-push.ts:17-20`); the page's list carries 20 `kind` values in `mine`
(`AttentionItem.kind`, `attention.ts:37`, less `waiting`, which is the "owed to me" list), plus
secrets, desktop handovers and credential requests in the dock. Counted by **source**, 29 (row 29 below is the other list, for reference).

"Ignored?" says whether the item states what happens if the person does nothing; "Expires" whether
anything ends it without them. "Press" is the inbox row (`src/web/next-views-ui.ts:200-215`, places at `:179-196`) unless
noted; the sidebar entry opens the conversation and the focus popover for task items
(`src/web/next-focus-ui.ts:216-229`) and the count in the conversation always opens the popover
(`next-focus-ui.ts:98`).

| # | Item (kind · source) | Created by | Today: press · ignored? · expires | Target kind | What changes |
|---|---|---|---|---|---|
| 1 | `outbox` · a draft to send outside | Outbox tool; `attention.ts:154-163` | Buttons on the row; the row itself opens nothing · not stated · rides its approval (inferred) | Approval | Say the expiry; press lands on the agent's message |
| 2 | `approval` · policy gate | `attention.ts:164-173` | Buttons on the row · **not stated** · refused after 24 h (`src/host/approval-wait.ts:25`) | Approval | State "refused automatically at …" — the deadline is known and not put on the item |
| 3 | `secret` · AskSecret | `client-api/inbox.ts:139-146`; dock card `next-cards-ui.ts:178` | Dock card in the conversation; inbox page has no row · not stated · none found | Needs something | State what the agent does without it |
| 4 | dock · desktop handover / credential request | `next-cards-ui.ts:181-182` | Card in the conversation · not stated · not audited | Needs something | Count under "Needs you" by the same rule; state the default |
| 5 | `question` · AskUser | `attention.ts:180-196` | **Lands on the question** (`next-views-ui.ts:317-331`) · stated (fallback) · yes (`expiresAt`) | Needs something | The model for all items; no change |
| 6 | `question` · the agent's written request on blocked work | `attention.ts:353-359`, `person-ask.ts` | Work panel · no default sentence (the request has "meanwhile", `person-ask.ts:33`, not "if unanswered") · no | Needs something (an `approve` ask: still needs something — the gate asks for the real permission) | Add an "if unanswered" sentence to the request; land on the agent's message |
| 7 | `question` · blocked work offering options | `attention.ts:361-368` | Work panel · no · no | Needs something | Land on the message; state the default |
| 8 | `close-proposal` | `attention.ts:312-323` | Work panel · **stated** ("Say nothing and it closes") · yes (`decideBy`, 48 h, `tasks.ts:193`) | Information, with "Keep it open" | Leaves "Needs you": the default is safe and a closed task reopens |
| 9 | `review` · result awaiting the person | `attention.ts:326-336` | Work panel / popover with Confirm · Send back · **not stated** · lapses after 7 days (`review-settle.ts:24,112-118`), not said | Acceptance only when set up (§5); otherwise worth a look, or needs something when explicitly requested | §5. The case of §1.3 |
| 10 | `nudged` · overdue or idle | `attention.ts:337-352` | Work panel · stated (archive time, INV-2680) · yes | Information with the default | Leaves "Needs you" |
| 11 | `reauthorize` · mandate stale | `attention.ts:290-300` | Work panel · not stated · no | Approval (it would act on stale authority) | State "stays stopped"; land on the message |
| 12 | `flagged` · a supervisor's note | `attention.ts:301-311` | Work panel · no · until the status moves | Worth a look | Leaves "Needs you" unless the note asks something, which is then item 6 |
| 13 | `paused` · teammate chain at its hop limit | `attention.ts:200-208` | Row opens nothing (no branch matches, inferred) · no · no | Information with "Let them continue" | Leaves "Needs you": stopped is the safe state |
| 14 | `routine-paused` · host stopped a routine | `attention.ts:211-219` | Automations view (`next-views-ui.ts:179`) · states the way out · no | Needs something | Say "nothing else is affected" |
| 15 | `exception` · routine windows skipped | `attention.ts:224-228` | The card in its way or the agent (`next-views-ui.ts:182-188`) · states the way out · no | Needs something | — |
| 16 | `exception` · urgent event (INV-2643) | `exceptions.ts:446-453`, `attention.ts:231-239` | Row opens nothing (inferred); "Dismiss it once you have seen it" · n/a · until dismissed | Information, urgent: told at once past quiet hours (unchanged) | Leaves "Needs you"; if the event's own work asks something, that ask is the item |
| 17 | `exception` · notice no door could carry (INV-2680) | `exceptions.ts:472-478`, `attention.ts:231-239` | Row opens nothing (inferred) · n/a · until dismissed | Information | Leaves "Needs you"; an unread line where the person looks |
| 18 | `exception` · failure handed to a person | `attention.ts:242-245` | Text says "in Issues"; the row opens nothing (inferred) · no · no | Needs something (the person took it on) | Press opens Issues on that entry |
| 19 | `exception` · a record nobody asked for holds a conversation (INV-2676) | `attention.ts:276-288` | Its panel, to stop it (`next-views-ui.ts:187`) · states routines are skipped · no | Needs something, admins only, when the host cannot release it itself | The host releases what it can by rule, as it does a stranded plan (`work-root-store.ts:37-41`); Stop says routines resume |
| 20 | `undeliverable` · a message a door could not deliver | `attention.ts:247-254` | Row opens nothing · stated ("stays pending") · no | Needs something (admins) | Press opens the door's settings |
| 21 | `unanswered` · outside work nobody answered (operator only) | `attention.ts:256-265` | Work panel · no · deadline if any | Information (operator) | Leaves "Needs you" |
| 22 | `verification` · a verification report | `attention.ts:452-456`, `server.ts:5900` | Report page · n/a · no | Worth a look | Leaves "Needs you" |
| 23 | `org-knowledge` · an owned item due or stale | `attention.ts:457-463` | — · stated (marked stale) · no | Information with the default | Leaves "Needs you" |
| 24 | `box-update` | `attention.ts:439-440` | Settings → Boxes · n/a · no | Information (admins) | Leaves "Needs you" |
| 25 | `spend-limit` | `attention.ts:441-443` | The agent · stated ("resumes tomorrow") · yes | Information with "Resume now" | Leaves "Needs you" |
| 26 | `provider-resting` | `attention.ts:444-445` | Settings → Model · stated (until when) · yes | Information (admins), prominent | Leaves "Needs you" |
| 27 | `boundary-probe` | `attention.ts:446-449` | The agent · n/a · no | Information, urgent (admins); the host pauses nobody for it, so it never needs a decision | Narrowed |
| 28 | `team-memory` | `attention.ts:450-451` | Settings → Team · not stated · no | Approval (it changes what every agent is told) | State "not remembered until approved" |
| 29 | `waiting` | `attention.ts:370-386` | — | Not "Needs you" today (the "owed to me" list) | — |
| 30 | dock count · every `review` row in the conversation | `next-dock-ui.ts:55-66` via `nextNeedOf` (`next-logic-ui.ts:70`) | Popover (`next-focus-ui.ts:98-107`) | Follows row 9 | The count follows the rule; press lands on the message |

**Headline.** Today **21 kinds from 29 sources** (rows 1-28 and 30; row 29 is the other list) can put
something under "Needs you"; **13 sources are information or worth a look** (rows 8, 10, 12, 13, 16,
17, 21-26, and row 9 whenever acceptance was not set up). Under this record **11 kinds from 16
sources** remain (rows 1-7, 9 narrowed, 11, 14, 15, 18, 19 narrowed, 20, 27 narrowed, 28). Of those 16,
**2 state what happens if ignored** (rows 5, 20; rows 14-15 state the way out, not the consequence),
**1 carries its deadline** (row 5; row 2 has one, 24 hours, and does not say it), and **1 lands on its
message** (row 5).

### b. Why the person's question became "waiting for you to check"

The path, message to card:

1. The person's message is admitted as a new request; with no task selected, admission creates one —
   `automatic: true`, title from the first line, requester the person
   (`src/host/work-root-store.ts:252-278`; INV-1801, 2026-11-10).
2. The agent writes the answer to `pending-confirmations.md` and calls `DeliverFile`. That records a
   deliverable and does not move the task (`src/host/deliver-file-tool.ts:86-91`).
3. The agent calls `Tasks` `submit`, as the tool tells it to deliver a result
   (`src/host/tools.ts:1687-1689`): `deliverTask` moves the task to `review`
   (`src/host/task-delivery.ts:36`), with any evidence lines it passed — here the file's absolute path.
4. On every move into review the settle rule runs (`src/host/orchestrator.ts:823` →
   `settleDelivered`, `src/host/review-settle.ts:121-124`). It closes a delivered result **unless** a
   sign-off reason holds; `files` holds, because a deliverable exists (`review-settle.ts:65`; INV-1904,
   PR #734, 2026-11-16). The task stays in `review`.
5. No agent reviews it, so its stage is `person/review` (`src/host/task-stage.ts:81`), its phase
   `review` (`src/host/work-reading.ts:99-102`), the page's family `delivery`
   (`src/web/next-logic-ui.ts:70`): the result card with "Finished, waiting for you to look",
   **Confirm and close**, **Send back** (`src/web/next-result-ui.ts:191-243`), the inbox's `review`
   item (`src/host/attention.ts:326-336`) and one of "N needs you" (`src/web/next-dock-ui.ts:55-66`).
6. The second delivery (the fixed reference) is a new deliverable with the same name and different
   bytes (`src/host/task-deliverables.ts:103-105`): two files. The evidence line is the third.

Had the agent **not** called `submit`, step 3 would have been the turn's end: `closesWithTurn`
(`src/host/task-attention.ts:21-22`) → `turnFinished` → no hold reason
(`src/host/tasks.ts:56-61`) → `done` (`tasks.ts:481`). The same answered question would have ended
quietly. **The sign-off is decided by the model's choice of tool, filtered through the `files` rule.**

**Not introduced or widened by the event intake (INV-2643, `7e7721b8`, 2026-12-04).**
`src/host/event-intake.ts` and `src/web/event-intake-wiring.ts` contain no reference to tasks at all;
the intake records events and hands background work to forks. The rule dates from INV-1904
(2026-11-16), applied to the automatic task of INV-1801 (2026-11-10). What is recent is the
presentation: the count in the conversation and the popover it opens (INV-2546, `3a13f38d`,
2026-12-01), which made the old rule louder.

### c. Where "Stop this work" is offered and what it does

| Where | What runs | What it actually does | What the page says |
|---|---|---|---|
| Work panel foot, every live task, red (`next-panel-ui.ts:215-231`), plus a hint line under it on every panel (`:233`) | Admin with a preview token: `POST /api/work-control/cancel` (`src/web/work-control-routes.ts:27-58`) | Revocation recorded first, then the turn interrupted, queued messages dropped, questions cancelled, approvals refused, jobs/commands/delegate sessions stopped, model and tool routes revoked, linked tasks dropped or pursuits cleared (`src/host/work-control.ts:121-237`). Final: later moves are refused (`tasks.ts:515`) | A fixed sentence: "will not continue on its own; what already happened outside is not undone" (`src/i18n/ui-next.ts:99`). The resource list and the preview's own warnings are not shown |
| Same button, the host's own record | Admin: `withdraw` (`work-control-routes.ts:51-55`) | Drops the record; its hold on the conversation goes, so skipped routines run again | Same sentence; a non-admin is told only an admin may (`next-panel-ui.ts:211-214`) |
| Same button, anyone who is not an admin | The preview is refused; the page falls back to `status: dropped` **with no confirmation** (`next-panel-ui.ts:226-228`) | Drops the task; `taskAttentionChanged` cancels the root only when the conversation is idle (`task-attention.ts:37-43`) — a running turn is not interrupted (inferred) | "Stopped" |
| Background run inspector (`next-fork-ui.ts:381-387`) | `POST /api/forks/cancel` (`src/web/fork-routes.ts:128-148`) | Cancels that run; one press, no confirmation | Nothing about its findings or the work it served |
| Composer while a turn runs (`next-stop-ui.ts`) | `POST /api/stop` | Interrupts this turn | "Stop" — a different act; out of scope here |
| Held-record item text (`attention.ts:284`) | — | — | "Open it and stop it" |

### d. How delivered files are listed

- Recorded by `DeliverFile` with the absolute `path`, `name` = basename, the bytes kept as a snapshot
  (`deliver-file-tool.ts:36,64,81-91`). A second delivery is a new entry unless name **and** sha match
  (`task-deliverables.ts:103-105`).
- Drawn three ways: the conversation card previews in place (`next-need-ui.ts:62-106`); the panel's
  Result and the Review tab are plain download links (`next-panel-ui.ts:81-87`,
  `next-review-ui.ts:217-221`), served as `attachment; application/octet-stream` unless `inline=1`
  (`deliverable-routes.ts:38-42`) — in the app a press downloads or does nothing visible, it never
  opens (the app has no download handler, `electron/main.cjs:522-525`; inferred); evidence lines are a
  `div` styled as a file (`next-panel-ui.ts:88`).
- The absolute path is the evidence line from `submit` (`task-delivery.ts:27`, `work-reading.ts:141-146`).
- A file link in the conversation opens the live file in the box through the workspace-path linkifier
  (`next-chat-path-linkifier-ui.ts`); a Tell's file card downloads (`next-chat-ui.ts:312-316`).

### e. How the process list is built

`loadPanel` reads `/api/tasks/execution` and keeps tool steps (`next-panel-ui.ts:274-277`); each step's
`name` is the tool and `detail` the first 160 characters of the call's first argument line
(`task-execution.ts:138`); the panel prints `name detail` for the last twelve
(`next-panel-ui.ts:156-167`). Words instead of commands need: the step to carry
`activityPhrases(tool, input)` as the transcript's tools already do (`transcript.ts:323`), the panel to
draw the phrase and fold repeats, and the raw detail to move to diagnostics. No new vocabulary is
needed for the tools the table knows (`activity-phrase.ts:122-126`); an unknown tool gets the generic
phrase with its name.

### f. Whether pressing an item can land on the message

- **No stable per-message id on the page.** A drawn message's `data-entry` is its index in the loaded
  window (`next-chat-ui.ts:494`), which changes as the window does; it is used only for the "your
  requests" list (`next-result-ui.ts:146-160`).
- **The record has what is needed.** Entries carry `turnId` and `causedBy` (`transcript.ts:144`;
  `causedBy` is the admitted message ids, `turn.ts:2023`); tasks carry `sourceMessageId` and per-change
  `run`.
- **One anchor mechanism exists, for AskUser only**: the question's id is sent with the transcript
  read, the server centres the window on it (`request-thread.ts:64-71`), the page scrolls to
  `[data-question-id]` (`next-chat-ui.ts:589-599`). There is no `?message=` parameter; the page reads
  only `view` and `pane` from its URL (`next-views-ui.ts:489-490`). Quoting ("Replying to") binds to a
  piece of work, not to a message (`next-dock-ui.ts:12-15`).
- **So**: generalise the AskUser path to "an anchor" — a turn id or a message id — on the server's
  window and the page's scroll, and give every item its anchor.

## 9. What stays as it is, and what other records this changes

Stays:

- The policy gate, the Outbox, AskUser and their expiries; the event intake's three ways of handling
  an event and its quiet-hours rule (docs/118 §2) — only where an urgent event is *listed* changes.
- The decision that a delivered result is never counted as accepted unless a person accepted it
  (docs/99 §4.1, docs/75).
- Composer Stop; the "Remind me later" times; the card's buttons for the agent's own requests
  (INV-2384, INV-2422, INV-2546) — they now appear only for items that pass §3.
- The projection's single home (`attention.ts`, `decisions.ts`): the kinds are reclassified there,
  not filtered again on each surface.

Changes, by the implementing pull requests, not here:

- docs/99 §4.1: the `files` and `remarked` rows leave the table; `unfinished` alone records progress.
- docs/118 §2-3: "one entry under 'Needs you'" for an urgent event becomes an urgent line the person
  is told about; the entry under "Needs you" is only what the event's work asks.
- `DECISION_KINDS` (`attention.ts:138`) and the client API's `decision` flag become what §3 says, and
  surfaces count only those.

## 10. Deliberately not decided here

- Whether the focus popover survives as a second way in once items land on their message.
- How the unread line looks and where an item with no conversation (a box update, a provider at
  rest) is listed when it leaves "Needs you" — the visual rules are docs/92's.
- Whether a stopped piece of work should become resumable. Today it is final; this record makes the
  button say so rather than change it.
- The phone's notification policy beyond "only what reaches 'Needs you', and urgent information past
  quiet hours" (docs/110).
- Any model call to classify output or summarise the process: none is added.
- Chat-door specifics: a door renders the same four kinds with whatever it can carry.

## 11. Where the proposal this record started from was changed

The four kinds, the three questions, acceptance only where set up, Stop in a menu, folded files and
worded process were proposed by the owner and are kept. The audit changed five things:

1. **Sorted by the consequence of silence, not by origin.** Several items the proposal would have
   kept as "needs something" carry a safe default (a close proposal, a nudge, a paused chain, a spend
   limit); they are information with one button.
2. **"An answered question" is not something the host can detect.** The rule that holds is
   structural: a request admitted from a message carries no acceptance unless the person set it up.
3. **Stopping cannot be resumed.** The proposal said Stop should say "it can be resumed"; the code
   makes cancellation final. The button says "ask again to start over".
4. **Stopping can start things.** Stopping a record that holds a conversation lets that conversation's
   routines run again; the button says so.
5. **"Where it is" is a message or a place.** Items not about a message (a paused routine, a door)
   open what resolves them; and the anchor of a result is the delivering turn, of a request the
   agent's asking message.
