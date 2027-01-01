<!-- doc: 99-user-work
     title: A person's work: requests, work, and what happens inside it
     family: spec
     status: current
     domain: user-work
     updated: 2027-01-01
-->
# 99. A person's work: requests, work, and what happens inside it

2026-11-12 (INV-1824, under INV-1821). This document owns one question: when a person asks an
agent for something, what records exist, who writes each, and what a person is shown. It was
written after two fast rounds of change (INV-1776, the long-run work; INV-1797–1814, attention and
work roots) that each fixed a real failure and together left the idea "work that outlives a turn"
implemented twice, on one table that also held four other things. No document owned the area; the
design lived in handoff notes outside the repository.

It does not replace [docs/74](74-goal-mode.md) (why a goal has a gate nobody on the executing side
controls) or [docs/16](16-long-work.md) (the protocol and the stop). It says where those mechanisms
sit in one model. Where this document and older prose disagree about records and their writers,
this one stands.

## 1. What went wrong, in one paragraph

A turn is not a piece of work, and the system protected turns. An agent with an unfinished request
was woken by an audit, adopted the audit as its plan, and reported the audit complete (INV-1797).
The repair gave every request a durable root and held unrelated messages while it was unfinished —
correct — and then stored the root on the task board, so every chat message became a card; cut the
transcript per request, so a follow-up no longer saw what the last turn read; and left goals, which
are also work that outlives a turn, as a second mechanism with its own identity, status and
recovery. The page then had to show all of it. INV-1822 and INV-1823 repaired the three worst
symptoms. This is the model they were repairs toward.

## 2. Three records

| Record | What it is | Lives | Written by | A person sees |
|---|---|---|---|---|
| **Request** | One thing a person said to an agent: the words, who, where, when. Immutable. | The inbound ledger (`inbox.jsonl`), admitted before the reply is promised | The door that admitted it | The message, in the conversation |
| **Work** | A request that was not settled in its own turn, or that a person made a card for. One identity across turns, slices, restarts and collaborators. | The task board (`tasks.jsonl`) | The work lifecycle (§4), and nothing else | One row: title, who has it, one state, one reason |
| **Activity** | Something that happened inside a piece of work or inside the system: a turn, a tool step, a check, a message between agents, a probe. | The turn ledger, the transcripts, the check and message ledgers | Whatever did it | Nothing by default; the work's process on request; the raw record under diagnostics |

Three rules follow, and each removes something that exists today.

**A request is not work until it has to be.** A question answered in its own turn is a chat
exchange. It is recorded as a request; it has no card. A request becomes work when its first turn
ends with something still owed — a budget line with work done, a tool that was unavailable, a
question back to the person, an unfinished plan, a collaborator's result — or when it produced
something to inspect, or when a person asked for a card. Until the board stops being where roots
are stored (§7, stage 3), the same effect is had by closing the card when the turn settles and
keeping such cards off every list (`answeredInChat`, INV-1822).

**An activity is never work.** A result check, an audit, a probe an agent invents, a message
between agents: each belongs to a piece of work, or to the system, and is recorded as such. None
creates a card. `origin.kind: "internal"` on a task is the mark of a record in the wrong store; new
code does not write one, and `architecture-guard.test.ts` holds that line.

**A goal is work with two more fields.** What made a goal different was never a mode: it was a
budget (how far the host may carry it unattended) and a completion standard (who says it is
finished). Both are fields of work:

| Field | Values | Meaning |
|---|---|---|
| `completion` | `answer` | Finished once the agent has answered and no work remains outstanding for this request. The default for a request. |
|  | `gate` | Finished when the checklist is proven to an independent verifier (docs/74). What `/goal` asks for. |
| `limits` | slices, active time, optional token budget | The ceiling on unattended continuation. Installation default from `longWork`; a person may set it per work. |

Since INV-1823 this is literally how it runs: a request that outgrows its turn is given a pursuit
with `completion: "answer"` and the continuation loop carries it. `/goal` remains, as the way to ask
for the gate.

## 3. One conversation, one thread

A conversation is a place. Everything a person says to an agent in one conversation, and everything
the agent did in answer, is one transcript, per context epoch; `/new` starts another. Each piece of
work keeps its own plan, todo list and checkpoints, because a plan is about one objective.

Activities do not write to the person's thread. An audit runs in its own conversation with
read-only tools; a message between agents is handled in a conversation derived from the work it
belongs to. This is the isolation the incident needed. It is achieved by routing what is not the
person's somewhere else — never by cutting the person's thread.

## 4. One lifecycle, two axes, one writer each

Work has an **execution** state and an **acceptance** state. Nothing else is a state of work;
everything else is a reason.

| Axis | States | Writer |
|---|---|---|
| Execution | `queued` → `running` ⇄ `waiting` → `finished` \| `stopped` | The lifecycle module, from facts the host observed: a turn started, a turn ended and how, a dependency opened or closed, a person stopped it |
| Acceptance | `none` → `submitted` → `accepted` \| `changes-requested` | The delivery commands (`submit`, `accept`, `request changes`), each by the party allowed to give it |

Each `waiting` reason in `WORK_WAITS` names the event that ends it and whether another slice may run.
The agent chooses whether to request another slice with `SetTodos.next=continue`. The wording of
a reply never forces a tool or a retry. The host checks authority and budget, then reads the
registration back from the board. A `plan` wait needs an active pursuit. A `scheduled` wait needs
a date that will wake the assignee. A question, approval or dependency waits for its own event.

The host binds each automatic continuation to the request, task, owner, conversation, generation
and epoch that authorised it. It checks that identity again before executing or recovering the work.
A stale wake cannot authorise a later revision of the same request. When a turn ends normally with an
unfinished plan and no registration, `handoff` requires explicit continuation. A turn stopped by
a limit with no registration waits in `execution` and can accept an ordinary follow-up. Child reports
without a verdict go back to the parent for assessment. Acceptance remains a separate decision.

The host routes turn endings, released cards, completed dependencies, job availability
and channel dispatch waits through `request-settlement.ts` (INV-4020). Only Work can
issue a retry notice. An owner must first commit the disposition for that request.
An empty execution stays in diagnostics. A pending question, scheduled wake or outstanding
dependency retains its own reason. Opening an internal result turn preserves the prior
disposition. An empty, failed or interrupted reading leaves that decision intact.
The execution record alone cannot prove that the evidence was assessed. A person who received no reply can still need a retry notice even if a
connection loss before the first tool released the conversation.

Today the same facts are spread over `Task.status`, the root's `status` and `wait`, the pursuit's
`status`, the delivery record, the check plans and the request states, and `taskStage` reconciles
them for the page. The target is that `taskStage` reads two fields. Until then, the mapping below is
the contract and `taskStage` is its one implementation:

| Shown | Is |
|---|---|
| 进行中 | execution `running`, or `waiting` on the next slice |
| 等你回答 / 等你批准 | execution `waiting` on the person |
| 卡住了 | execution `waiting` on a tool, a computer, or after repeated failure; or a ceiling reached |
| 待验收 | acceptance `submitted`, and a reason from §4.1 holds |
| 完成 | acceptance `accepted`; execution `finished` where nothing was submitted; or ended without asking (§4.1) |
| 已停止 | execution `stopped` |

A model ending its turn, a command exiting 0, and a process being killed are observations. None of
them is `accepted`.

### 4.1 When acceptance is asked for (INV-1904, INV-2737)

On 2026-11-17 the inbox asked for an Accept on an answer given in a Feishu chat 27 days earlier.
Nothing waited on it, nothing had been handed over, and the answer had been read the day it was
given. Every request a person made ended in `submitted`, so every finished request became a button.
On 2026-12-05 an answered question still did, because the agent wrote the answer to a file and
called `submit` (docs/121 §1, §8b). Acceptance is asked for only where the work was **set up to be
accepted** (docs/121 §5; `src/host/review-settle.ts`, `signOffReasons`):

| Reason | Why the word matters | Shown |
|---|---|---|
| `blocks` | Live work waits on this result and would start on something nobody looked at | 确认后，等着它的 n 件事会开始 |
| `asked` | The person asked to see it first (`Task.signOff`, set from the conversation), wrote acceptance criteria (`contract.acceptance`), or a person is named to review it | 你要求做完先给你过目 |
| `undecided` | On work set up to be accepted, a check could not settle it and said a person decides (`TaskChange.decide`); on other work the check's words are worth a look | 检查没能下结论，需要你来判断 |

Otherwise a person's request ends when its result is delivered — whether the agent called `submit`
or only ended its turn, after any check of it, and after a named agent reviewer's verdict. A file
handed over is not a reason: it is listed and opened, worth a look. A remark after delivery is not a
reason either: a person's word is a message to the agent, which reopens the work. A request nobody
answered for seven days (`AGENTBOX_REVIEW_LAPSE_DAYS`) ends too, unless live work waits on it.
Neither is `accepted`: the change carries `closed: "delivery"` or `closed: "lapsed"` and says no
person accepted it, so a count of accepted work (docs/75) never includes it. A person who says the
result is wrong reopens it (the agent moves it back to `doing`).

Work **handed back unfinished** (`handoff`: out of budget, stuck) is not a result and is never
accepted: it waits on the person as a request (等你回答), in the agent's words of where it stopped
and why, with three answers — continue, change the plan, stop (`handedBack`,
`src/host/task-delivery.ts`). The side door still reads it `incomplete` with its reason.

This is the one exception to "silence is never consent to close work" (docs/51 §0, INV-532): the
ending is recorded as the end of asking, never as agreement. Goals and pursuits keep the rule
whole — they close only by the gate or the person's word.

## 5. Attention

An agent serves one person's unfinished work in a conversation before anything else addressed to
that conversation. That is custody, and it is the rule INV-1797 established. Three limits keep it
from becoming a lock, and a fourth rule says what an agent does while it waits:

1. **A colleague is answered beside a waiting person, never instead of one.** A message from
   another agent that is not part of the person's work runs on a side lane — one errand at a time
   per agent, in a conversation of its own — and only while the person's work waits on something
   outside the agent: the person's answer, an approval, a tool, a colleague's result. While one of
   the person's turns is running, or their work is between two slices of its own, nothing starts
   beside it. When the person's work can move again, the errand in flight is interrupted and tried
   again afterwards; that is not a failure and its sender is not told it was. An errand the host
   did not stamp as part of somebody's work gets a small call budget, so answering a colleague
   cannot spend what the person's work needs. The errand sees none of the person's work — not its
   thread, its plan, nor its card on the board — cannot address the person, and shows nowhere on a
   default surface. Everything else addressed to the person's conversation — a routine's result, a
   notice from the host, an informational note — still waits for it.
2. **A person's new request always gets in.** It moves the focus; the earlier work waits with the
   reason "focus moved" and is resumed, not lost.
3. **Custody ends with the work**, by the lifecycle — not by the model tidying its todo list. A
   plan left unfinished keeps the work open and visible; it does not silence the agent's
   colleagues.

4. **Waiting on a person is not stopping** (INV-1923). An agent whose work waits on a person —
   their answer, something only they can do, a look at a result — keeps doing whatever else it
   has that does not need them, and says so in the request: the person reads what the agent is
   doing meanwhile on the card that asks them, so a request never reads as "everything stopped
   until you answer". The first three limits already allowed this; this one makes it the rule and
   makes it said.

Stopping work is revocation first: the stop is recorded durably, then executors are interrupted,
and anything that arrives late under the old identity is refused. What had already happened in the
world is reported as unknown where it is unknown.

## 6. What a person is shown

Three levels, the same in every context. [docs/92](92-web-ui.md) owns how they look; this section
owns what belongs at each.

| Level | Holds | Reached |
|---|---|---|
| Default | What the person needs to know or decide: a state and a reason per item | Without a click |
| Detail | The substance: the result rendered, progress with where each number came from, the plan, the process in plain language | One click, in place or in the work's panel |
| Diagnostics | The record as it is: tool calls with input and output, tokens and cost per turn, compactions, retries, messages between agents verbatim, identifiers, export | An explicit tab inside the detail; never on a default surface |

Consequences: the only place that asks for a person's attention is the inbox, and it holds only
things a person can decide. A list of work holds work (§2) and nothing else. Records with no
verified source — the residue of earlier versions — are reached from the system page, described as
what they are, and archived in bulk; they are not a view beside the person's work.

### 6.1 What asks for a person is written by the agent that asks (INV-1923)

The card that said "needs you" was assembled from a table: one sentence per category of reason
(§4.1) and the same buttons whatever was in the way. A person could not tell what exactly they
were to do, why it had to be them, or whether the agent had stopped because of it. The agent
knows all three, so it writes the card (`src/host/person-ask.ts`, the one home of the names and
their reading):

| Part | What it says |
|---|---|
| Title | The action, as an imperative with its object. Its name says what is in the way: *Please do*, *Please tell me*, *Please approve*, *Please check* |
| What happened | Where the work got to |
| Why you | Why it has to be this person |
| How | The exact step, with a link or a location |
| Meanwhile | What the agent keeps doing (§5, limit 4) |
| Still yours to check | What was not verified; on a delivery this is the part the delivery order already requires ([delivery-report.ts](../src/host/delivery-report.ts)). A person is shown it as *Not verified* (*没有核实的*): the name the agent writes is its format, the plain fact is what is read (INV-2422) |

It is written like a delivery: as labelled lines of the note on the task, read back on demand.
Nothing is validated and nothing is refused. A note with no title line is not a request, and
the fixed sentences of §4.1 and the plain note are shown, as before.

**The names are how the agent writes, not what the person reads first.** At the default level
(§6) the card is the action as its title and the buttons (INV-2422): the agent has just said the
rest in the thread, and a card that said it again took two thirds of the conversation. One *Show
more* away, in place, are the agent's sentences as one running paragraph and what it did not verify
set apart from it. The breakdown under the names is in the work's panel. A delivery that also asks is one card: the request's action
is its title and the delivery's short form says the rest, because the request's sentences and the
delivery's parts tell the same facts; what was not done or not verified is on the card in every
case. Files are one row of names. A chat is sent the same three things: the action, the running
text, what stays theirs.

**The buttons follow what is in the way, not the category.** Something only the person can do
elsewhere: *Done*. Words only the person can give (*Please tell me*:
"paste the template", "which name?"): *Reply below* — no *Done*, since words are answered by
replying (below). There is no *Skip* (INV-2491): it posted a canned sentence as the person's
message and started a turn the agent spent deciding what a sentence nobody wrote meant. To have
the agent go on without it, the person says so in the conversation, which answers the request;
to set it aside quietly, *Remind me later*, which says nothing and starts nothing (INV-2398). A go-ahead: the two outcomes in the agent's words
where it named them ("Send it" / "Don't send"), else *approve / refuse*; a refusal may carry a
sentence of why and does not have to. A result to look at: *confirm and close / send back*, as
§4 has it. Each can be put off (*Remind me later*) to one of a few ready times, and comes back
then. Each button says in its title what follows; no paragraph under the buttons explains them, as a
button that needs one is misnamed (INV-2422). It grants nothing: what the policy gate holds is asked for by the gate, on its own card,
and no table of standing approvals is touched.

**A person's word is written on the work it answers, and the agent hears it**
(`src/host/person-word.ts`). A press on the card, a reply written after pressing *Reply* on it,
and a result sent back are each one write to the task. The host delivers it to the assignee in
the conversation the work belongs to, under the work it answers, and starts its turn: the word
of a person on waiting work, a reason for sending a result back included, is never left on the
board for the agent to find (INV-2378). An acceptance, a drop, and what the host ends on its own
start nothing.

**Speaking in the conversation is the response to what the agent waits on there** (INV-2491;
INV-2384 began it for requests for words). One rule, where there were three: a card answered only
by its buttons or after *Reply*, a request for words answered by the next message, a question
answered by the person speaking again. A person cannot keep three rules, and does not need to:
in every chat product you answer by writing. On 2026-11-30 Chris answered a *Please do* request
in his own words in the conversation and the card kept waiting, because he had not pressed
*Reply* first.

- **What is typed is the person's message, always** (INV-2379): their bubble in the thread,
  delivered to the agent as they wrote it, once — never swallowed, never rerouted.
- **It also settles the newest unanswered request** the agent wrote in that conversation, whatever
  it asks — *Please do*, *Please tell me*, *Please approve*, *Please check* — when it waits on the
  person who wrote (the person whose work it is, else whoever asked for the task; somebody else in
  the sandbox speaking settles nothing, INV-2329/2340). It is written on the task as their word by
  the same write a press on the card makes (`answerTyped`, `src/host/person-word.ts`), marked
  `heard`, so the host does not deliver it a second time; the card becomes its answered line under
  the bubble and leaves "needs you"; the agent's turn starts under the work the request is part of.
  A message sent while the agent is busy settles it when it is admitted, before the agent reads it.
  If the words did not settle the matter, the agent asks again, on a new card. Older requests keep
  waiting; the agent may take them up in the same turn.
- **Reply** on a card marks the box "replying to: …" for one message (× or Esc leaves it): the way
  to answer one particular card among several, not a condition for being heard. On a request for
  words its place is taken by *Reply below*, the card's first button, since the reply is all that
  request can be answered with; on another request it is the one whose answer typing would not
  reach.
- **Never settled by typing**, because they are not answered with words: a result delivered for
  acceptance (accepting ends a piece of work — *confirm and close*); and what is not a request on a
  task at all — the policy gate's consent card and the local computer's command and write cards
  (they grant a permission, which a sentence in passing must not), a secret asked for (it goes
  into the vault, not the conversation), and a handover of the desktop. What the person says
  beside them still reaches the agent; the cards stay. A request put off is not on show, and is
  not settled by typing either; a message sent to other work in the conversation settles nothing.
- A question an agent asked with `AskUser` follows the same rule: the person who was asked
  speaking again in that conversation, typed or written on a card of the work it belongs to,
  settles it; a wordless press or somebody else's words do not (`question-expiry.ts`, INV-2387).
- In an outside chat a message reaches the agent as a chat task of its own, not as the next message
  in the work the request is part of, so there a request is still settled by the agent moving it
  on; the same rule there is separate work (INV-2402).

**What waits is one entry; what was said on it is the person's message.** Everything an agent
waits on the person for in a conversation — results, requests, a consent it holds — is one entry
at the end of the conversation, directly above the box the person types in, where what an agent
asks stands in any chat: one card on show, "2 of 4", and the way to the next. It is redrawn in
place as the work moves. The thread scrolls above it and ends where it begins, so it covers no
message and is always on screen; a person reading the end stays at the end when it appears or
grows. Folded (INV-2422) it is the card's title (two lines at most), what that kind must always show
— a consent's action, a command's text in two lines, a field being typed in — and one row of
buttons: about a quarter of the window, never over 200px. *Show more* or Esc opens and folds the
rest, which scrolls inside the entry with the buttons kept in view; the thread keeps at least half
the window either way. Keys reach the thread, then the entry, then the box. Being always
on screen, it needs no pointer at the top of the conversation (INV-2383). Once answered, what
the person wrote is their bubble in the thread at the time they wrote it, quoting the work it
answers (read from the record where the agent heard it, `transcript.ts`); a decision with no
words — confirmed, dropped, or ended by the host with nobody's word — is one line there. The
work's panel holds everything the card said, and its badge says the agent's move once answered.
The inbox across agents stays the second way in.

**What the agent has not read yet says so** (INV-2386). A message the person sends while the
agent cannot take it — a turn running, a pause, a hold — is their bubble at once, quieter, with
"not read yet" under it, until a turn takes it: as steering at a round boundary, or by opening the
next turn. The bus's queue is the one record of it (`agents/not-read-yet.ts`), so a reload shows
the same, and `/api/v1` lists the ids as `Conversation.unreadSentIds`. An idle agent takes a
message before the request that sent it is answered, so it is never marked; one the queue let go
unread is said not to have reached the agent. **A message keeps its place** (INV-2495): until the
record holds it, it stands at the end, below what the agent is saying now; what the agent said
before a step stays where it was said, live and in the record alike (`transcript.ts` `live`), so
taking the message in, the turn ending or a reload never puts it above anything that was on
screen above it when it was sent.
The next page coordinates history and SSE through one snapshot boundary (INV-2550): a snapshot
contains the transcript, the server's current transient conversation state, and their event cursor.
While reading, events are buffered; only events after that cursor are applied. Discarded drafts and
execution changes belong to that transient state, not guessed from transcript text. A reset invalidates
pending reads. Tells are drawn from the durable heard ledger as soon as delivered, even before the
rest of their tool batch finishes. Request generations are scoped to both agent and conversation.


**A consent answered is a line where it was decided** (INV-2385). The policy gate's card asks
for one exact action; once it is answered — on the page, in a chat, from a phone — or ended by
the host (nobody answered in time, or nothing waits on it any more), the conversation holds one
line at the time of the answer: what was allowed or refused, in the words the card showed, the
exact text it covered one press away; for how long (this once, for this session, always); who
answered — "you" for the reader — and through which door; and when. A refusal with a reason
shows the reason. The line is read from the gate's own record (`policy.jsonl`, through
`src/host/consent-record.ts`) and placed among what was said by the transcript's merge
(`src/web/sent-in-thread.ts`), so it is there after a reload and for every person who may read
the conversation. It belongs to the conversation holding the step that waited on it; a consent
no step waited on (an extension's confirmation, a draft) to the conversation its answer was
taken back to. It grants and reveals nothing the card did not. `/api/v1` does not carry it yet:
a v1 message's id is its place among the drawn entries, so a line set among them would move the
ids of the messages after it; it needs a message kind of its own whose id does not take a place.

The card carries what was handed over — the files by name, the conclusion of a check of the
result — and a picture, a recording or a text opens where the card stands. When the work is
blocked the chat is sent the request as the line that announces it; when it is delivered, under
the reply that left it out.

## 7. Getting there

Each stage is independently shippable and leaves the suite green.

1. **Done.** The person's thread is continuous; answered requests leave no card; a bad record does
   not stop the host (INV-1822). An ordinary request crosses turn budgets under a ceiling the
   operator sets (INV-1823).
2. **Done: a side lane instead of holding.** A colleague's errand runs beside a person's waiting
   work and yields to it (§5); the hold remains for what must enter the person's thread. Scenario: a person's work waits on a tool; a colleague's unrelated message is
   handled; the person's plan and context are unchanged.
3. **One writer.**
   - **Done: the card follows the root, and the three records are read in one place.** A request
     that started is `doing` and one a person stopped is `dropped`, written where the root is
     written (`followRoot`) instead of corrected for by each reader. `work-execution.ts` puts
     `Task.status`, the pursuit's status and the root's side by side — the root is the
     conversation's focus, so `answered` means released, which a finished request and a parked one
     both are — and an episode that ends with them contradicting each other fails. Nothing new
     creates a card marked internal: the guard test names the two places that still do.
   - **Not done, on purpose: one stored field.** Making the pursuit's and the root's statuses one
     field changes every reader and writer of a goal for no difference a person or an agent can
     see: since the card follows the root and an episode fails when the three records contradict
     each other, they are already one state said three ways. It is done when something needs it.
   - **Done: ended internal records can be archived.** An admin moves them, from the system view,
     to the month's archive beside the ledger (`task-archive.ts`): appended and checked on disk
     before anything leaves the board, and put back with one press. Nothing is deleted.
4. **Requests leave the board.**
   - **Done: an answered request leaves the ledger.** It was already off every list
     (`answeredInChat`). A record carrying a work root was never retired, so every chat message
     stayed in the file for good; a request that was answered or stopped now leaves it a month
     after it closed, for the archive, like any closed card (`closedLongEnough`). Closed records
     past their time are archived, where they used to be dropped.
   - **Not done, on purpose: no record at all for an answered request.** The record is where the
     request's root lives while its turn runs, and how a message delivered twice is recognised as
     the same one (`TaskWorkRoots.prepare`). Promotion instead of create-then-retire would move
     both elsewhere and buy nothing a person sees. If it is taken up, the inbound ledger has to
     carry the root and the duplicate check first.
5. **Done.** The page is rebuilt on the three levels (INV-1825) and is the one a person gets;
   [docs/92](92-web-ui.md) is its rule.

## 8. What this document refuses

- A second store that mirrors the board "for the new model". There is one table of work; it gets
  smaller.
- Deciding what is internal from a title, or what is a person's from a flag the model can set.
  Provenance is host-issued.
- A status the page computes for itself. The page reads; `taskStage` decides.
- Unbounded unattended spend. Every continuation runs under a ceiling a person chose or accepted
  (`longWork`), because the model budget is the operator's own.

## 9. Whose work it is: standing (INV-1844)

Between 2026-11-02 and 2026-11-10 the agents of one installation made 1,633 cards for themselves
and each other and a person made 39; nothing was delivered to anyone. The audit dispatch that drove
it is closed (a check is asked for explicitly, granted by a person per card, and runs with read-only
tools). What this section adds is the rule underneath.

**Work reaches an agent with standing in four ways**, and only these: a person says it; a routine
a person set fires; the host continues either; or a teammate working on one of them asks. The last
is carried, not inferred: a message or an assignment sent from a turn somebody asked for is marked
`asked` by the host, and the turn it wakes has standing because of it.

**A turn none of those opened is unrequested** (`src/host/turn-standing.ts`): woken only by
teammates or by the board, with no request behind any of it. It is not forbidden, and it is not
counted or capped. What it wants done is a *proposal*: a card it creates is filed for a person to
commit, and nobody is told to start. Standing does not travel from it, so what it sends to others
leaves them unrequested as well.

**Not limits.** A routine may run every day and a request may take a thousand steps; neither is
bounded here. The question is only whether the work has a request behind it.

**What it cost is said.** Every usage row written in an unrequested turn is marked
(`UsageRecord.unrequested`), and the spend report gives that share beside the total, for a day or
for everything on file. It is a figure for a person to weigh, not a trigger: nothing is paused by it.

**How far a request is carried is one choice, and the judgement is the agent's.** Chris,
2026-11-13: a person's control over spend is how they pay and one rough preference; beyond that the
agent decides whether the work is worth going on, and does not ask. Settings → Long work offers
*Lean / Standard / Open* (8, 30, 120 continuations; 4, 12, 48 active hours); numbers written by hand
are folded beneath and win while they are set. At continuations 2, 4, 8, 16 … the wake hands the
agent the account — slices and time spent, of how many — and asks it to decide itself: continue,
deliver what it has and say what is left out, or stop and say why; the choice goes in its plan.
Nobody is asked and nothing is paused by it.

A card remembers the standing it was made with (`origin.asked`), so the board's wake for it — its
blockers are done — keeps it: a request's cards stay work, a proposal is never woken.

**Not done here**, and not required by INV-1844 as amended: the billing mode (plan or metered)
shaping the daily spend line with the level; telling the person once when a routine an agent wrote
for itself first runs.