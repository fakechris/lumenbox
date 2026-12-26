<!-- doc: 134-work-causality
     title: Work causality: whose a result is, and what may run because of it
     family: spec
     status: current
     domain: work-causality
     updated: 2026-12-25
-->
# Work causality: whose a result is, and what may run because of it

2026-12-23. A design (INV-3507), read against main `c54f20a3`. It contains no implementation.
Where it says "today", the code was read, and run only where a test or probe is named.
It builds on [docs/132](132-design-principles.md) ("焦点、身份、授权分别判断", "有独立生命周期的工作要有稳定身份和事实记录")
and stays inside [docs/130](130-box-authority.md): the host records execution facts and relations;
what the work means, and whether it is good enough, stays with the agent and its skills.

## The problem in one case

A request starts something that finishes later: it asks a colleague, starts a fork, or starts a
background command. By the time the result comes back the request may have been set aside, taken
up again, answered, or stopped. That is one situation. The three paths give it three endings:

| What comes back | Request set aside | Request taken up again since | Record after |
|---|---|---|---|
| A colleague's answer | kept under the request, read later | kept, opens a turn under the request | delegation settled by the kept message |
| A fork's report | kept under the request, read later; nobody is run for it. Until INV-3529's first batch: **the fork was cut off, and a notice arrived saying it said nothing** (INV-3505, real path) | kept, opens a turn under the request as it is now. Until then: **dropped as superseded** | fork ledger closed |
| A background command's end | **nothing is sent** | **nothing is sent** | **ledger says told** (INV-3486, reviewer's probe) |

These are not three delivery defects. One rule has no single place to live, because one value —
the captured `WorkStamp` with its generation — is asked to answer "whose is this" and "may this
run", and each path asks it in its own way.

## Four layers

| Layer | Owns | Does not own |
|---|---|---|
| Business work | what was promised, whether it is done, what to do with a late result | identity, delivery, recovery |
| Work causality (this document) | which request, which obligation, which execution, what caused what | whether the work is good; any step the agent must take next |
| Durable execution | create, wait, resume, cancel, retry, deduplicate — one mechanism in the host, used by every path | a workflow engine; replay of model calls |
| Durable storage | that a recorded fact survives a crash, and that facts which must change together do | what the facts mean (INV-3508 evaluates this layer; nothing here depends on its outcome) |

Authority and audit cross all four: every record below says who it was issued to and on what
basis, and nothing in the causality layer grants anything.

## Four identities

| Identity | What it names | Lives as long as | Today |
|---|---|---|---|
| Work | a request, and each **obligation** it took on: a delegation, a fork, a background command, an engine session brief, a routine run, a delivery | the request or obligation, across restarts, retries, resumes | request id; delegation id (the message id); fork id; job id; run id |
| Execution | one run of something: a turn, a fork child's run, a process | that run | turn `executionId`; job process; routine run boot |
| Attempt | the n-th try at the same obligation | one try | implicit or absent |
| Authority version | the basis on which an execution was let in | until the basis changes | `generation` and `epoch` on the stamp, tool scope, principal, routine run state |

Two rules follow, and the rest of the design is their application.

- **An obligation keeps its id for life.** A retry is the same obligation with the next attempt
  number. A new errand is a new obligation. Nothing downstream may tell them apart by words,
  order, or who sent it.
- **A request's generation is an authority version, never part of its identity.** Taking a request
  up again ends what was running under the old generation; it does not make the request another
  request, and it does not disown what the request had already asked for.

## The origin record

Every asynchronous exit records, when it starts something, where that thing came from. The host
builds this record, carries it, and checks it. The model never writes an id into it.

```ts
interface Origin {
  request: string;                      // the root request: work identity
  obligation: { kind: "delegation" | "fork" | "command" | "session" | "routine-run" | "delivery"; id: string };
  attempt: number;                      // 1 for the first try; the same obligation id on every retry
  startedBy: string;                    // the execution that started it
  cause?: string;                       // the message or event that led to it, when the host knows one
  issued: {                             // the authority basis at the moment of issue — kept, never used to decide ownership
    generation: number; epoch: number; principal?: string; tools?: readonly string[]; routineRun?: string;
  };
}
```

What comes back carries `{ request, obligation.id, attempt }` and nothing else that decides
anything. `issued` stays with the obligation's record. It answers two questions only: what the
obligation's own execution may still do while the obligation is open (never more than was issued,
and never more than the holder has now), and, for audit, on what basis it was started.

Today's fields map onto it without a new store: `settles` on a member's message is already
`{request, delegations}`; `forkReceipt` is the fork's obligation id; a watched job has `jobId` and
`work.id`. What is missing is that Fork and Jobs pass the captured stamp as the thing that decides.

## Four judgments, asked separately

| Judgment | Question | Facts it reads | Never reads |
|---|---|---|---|
| **Ownership** | whose is this result | the request exists, is neither answered, cancelled, stopped nor of an earlier epoch; the obligation id is a record of that request | generation, focus, text, order, sender's membership alone |
| **Owed** | is that obligation still open | the obligation's record: open, or settled with a reason and a reference | a list of names, a count |
| **Authority** | what may execute now, and as whom | the request at its **current** generation and focus; the participant; for an open obligation's own execution, what was issued narrowed by what holds now; stop, withdrawal, routine run state, tool scope | that a result arrived |
| **Focus** | what is this conversation on | the conversation's current request | anything about results |

Ownership and Owed decide what is **kept and settled**. Authority and Focus decide what is
**started**. A result never brings authority with it: when it opens a turn, that turn is let in by
the host under the request as it is now, exactly as any other turn under that request would be.

## The decision table for a returning result

One function decides this for every path. Its inputs are host observations only.

| # | Request | Epoch | Obligation | Focus | Authority now | Keep the result | Settle the obligation | What starts |
|---|---|---|---|---|---|---|---|---|
| 1 | standing | same | open | on it | held | under the request | yes, by the kept message | a turn under the request at its current generation |
| 2 | standing | same | open | on it, taken up again since issue | held | under the request | yes | the same as row 1 — the generation at issue is not consulted |
| 3 | standing | same | open | elsewhere | — | under the request, as a notice | yes | nothing; a notice carries no tools, and the turn that keeps it ends before any model call (`noticeKept`). The owner reads it when the request has the focus again |
| 4 | standing | same | open | on it | withdrawn (stop, withdrawn mandate, routine run no longer taken) | under the request, as a notice | yes — that the work came back is a fact | nothing, with the reason recorded where the request can read it |
| 5 | standing | same | settled before | any | any | no second copy | no | nothing: a replay is the same message |
| 6 | standing | same | not named, or not this request's | any | any | yes, when it comes from a member to the owner; readable | **no** | row 1 or row 3 by focus, for reading only what it says |
| 7 | answered | same | closed with the request | — | — | recorded for diagnosis, not queued | no | nothing |
| 8 | cancelled or stopped | any | closed with the request | — | — | recorded for diagnosis, not queued | no | nothing |
| 9 | any | earlier | any | — | — | recorded for diagnosis, not queued | no | nothing |
| 10 | unknown to the host | — | — | — | — | recorded for diagnosis, not queued | no | nothing |

Three rules sit under the table.

- **Settled means a kept message says so.** An obligation is closed as returned only with the id of
  the message that was kept (`settled(receipt, ref)` does this for delegations). A path that could
  not keep a message leaves the obligation open and tries again; it never writes "told".
  This is INV-3486's rule, and row 3 and row 4 are where it breaks today.
- **Unknown stays unknown.** Rows 6 and 10 keep or record; they do not guess an obligation.
- **Revocation wins over arrival.** Rows 4, 8 and 9 start nothing whatever came back, and a restart
  reaches the same answer from the same records: the decision reads no in-memory closure.

`scripts/check-host-decision.mjs` was run on every combination of the six observations — request,
epoch, obligation, focus, authority, and whether the generation moved since issue: 192 cases, six
distinct decisions, no contradiction (input and output are attached to INV-3507). The generation
is among the observations to show that it changes no decision. The check proves consistency only;
that the observations are available is argued below, and enforcement is the implementation's to show.

## Two invariants over time

The table decides one moment: the arrival. It says nothing about what happens to a result after it
was kept, and all 192 combinations agreeing does not show that a sequence of events ends well. The
first fix made under this document decided the arrival rightly and still lost the result, because
the queue's cleanup asked a different question a moment later. Two invariants close that.

1. **What was kept stays kept.** Once the host has reliably received a result, whose it is does not
   lapse with the focus or with the request's generation. Whether it may be read now, and what may
   run because of it, are judged again each time; the kept fact is not. Every later stage — the
   queue, its cleanup, recovery at start, the read — asks ownership the same way the arrival did,
   and drops a kept result only for what would have refused it on arrival: the request answered,
   stopped, of an earlier epoch, or unknown.
2. **Open work is bound to the one who runs it.** That an obligation is still open shows only that
   the work has not ended. To go on under the request, an execution must match all three: the work
   (this obligation), the one running it (who it was issued to, in the context it runs in), and the
   authority that holds now. A name that happens to equal an open hold gives nothing.

### Orders of events, not only combinations

Each fix under this document carries its path through these orders, on the real bus, focus and
inbox, with read timing held by the test:

| Order | Must hold |
|---|---|
| arrive → switch → read | still kept; read as a notice of its request |
| arrive → switch → take up again → read | still kept; read under the request as it is now |
| arrive → withdraw (stop, epoch) → read | nothing kept, nothing started |
| arrive → restart → recover (with and without a switch before) | found again, once |
| settle → replay → ask again | the replay settles nothing; the new errand is a new obligation |
| same request, another participant, the same local name | no authority from the name |

### What the obligation's own execution may do

The other half of the reviewer's caution on the Fork fix: replacing the stamp by the request id
everywhere would hand a fork child, or a late notice, whatever the request may do now.

| Who is running | Under what | May act while |
|---|---|---|
| The owner's turn | the request, current generation, focus on it | the owner only. Nobody else acts by this row: being among the request's participants gives no standing (INV-3521) |
| A member answering a delegation | the open delegation | the delegation is open, wherever the focus is and whatever the generation (shipped, #1673) |
| A fork child, a watched command | its open obligation, as the one it was issued to | the obligation is open, it is this participant's to run, and the request stands; with at most what `issued` gave, narrowed by what the holder has now. A fork child has this since INV-3529's first batch (`mayAct`, asked by `lineageCurrent` and the box guard): its obligation is the open ledger record of this agent whose own conversation the turn runs in, kept for this request. A turn started in this process also names its fork and the two must agree; one picked up after a restart names the interrupted turn, so the conversation is the fact both have. A watched command does not have it yet |
| A turn opened by a returned result | the request, current generation | row 1 or 2 only; under row 3 or 4 there is no such turn |
| Anything whose request was stopped, or whose epoch passed | — | never |

## Paired cases for the three paths

Each pair keeps a path that worked and names one that must be refused. They are the acceptance
matrix INV-3505 and INV-3486 share; each fix adds its path's column, not its own rules.

| | A member's answer | A fork's report | A command's end |
|---|---|---|---|
| **Worked, must still work** (row 1) | answer named for an open delegation, request has the focus: kept, settled, owner's turn opens | fork reports while the parent request has the focus: kept, ledger closed, parent's turn opens | command ends while its request has the focus: note sent, ledger closed as told |
| **Must work, fails today** (row 2) | — (works since #1673) | request set aside, then taken up again, then the fork reports: kept and a turn opens (holds since INV-3529's first batch) | request taken up again, then the command ends: note sent under the request as it is now (holds) |
| **Must work, fails today** (row 3) | — (works since #1673) | request set aside while the fork runs: the fork goes on, and its report is kept as a notice (holds since INV-3529's first batch) | request set aside, command ends: kept as a notice, ledger closed by that message (holds); kept while it had the focus and unread when the focus moves, it stays as that notice (holds since INV-3529's first batch, as for a fork's report) |
| **Must be refused** (row 8) | answer after the person stopped the request: nothing queued, no turn | report after the request was cancelled: nothing queued, no turn, fork child stopped | command ends after cancel: no note, ledger closed as gone |
| **Must be refused** (row 6) | an answer naming no delegation settles none, though two are open | a report whose fork id the ledger does not hold settles none | a receipt for a job the ledger does not hold settles none |
| **Must be refused** (row 4) | — | report while the routine run that owns it is no longer taken: no turn | end note while the owning run is no longer taken: no turn |
| **Replay** (row 5) | the same answer after a restart settles nothing again | the same report after a restart opens no second turn | the same receipt after a restart sends no second note |

## A fork's report is a record before it is a message (INV-3603)

The table above keeps what came back by keeping its message: converted when the request is set aside, rewritten at the
queue's cleanup, found again by its mark after a restart. For a fork's report that is no longer how it is kept.

| | |
|---|---|
| The fact | `fork.handed` on the fork's record (`fork-events.ts`): the report as its starter is to read it, its own id, the request it is for. Written before anybody is told, and the ledger row is settled then: the fork ended when it ended |
| Telling | a reminder, sent only while the request has the focus, carried under the report's id. Refused, dropped, never sent: nothing is lost, and nothing waits on it |
| Reading | a turn that opens for the request is handed what it has not read (`fork-report.ts` `withReports`). Read is the report's id being named in that turn's opening entry (`forkReceipts`), never one time being later than another |
| Owed | a request with an unread report is owed it (`work-owed.ts` `reports`), whether or not anything is queued. Until this, "owed" counted the queue, so every path had to queue before it settled |
| Nobody coming | waiting on nothing but an unread report, nothing queued, nothing running: the page shows it where it shows an interrupted request, with which report and what to do: the person goes on or stops. It does not say that nothing else is running; other work of the request may be |
| Too long | cut with how much is missing and where the whole of it is (the fork's conversation). The record holds exactly what was handed over |

So a stop, a switch, the queue's cleanup, a failed write and a restart do nothing for a fork's report: there is nothing of
it in the queue to convert. What a restart says of a fork it dropped, and that a fork was cancelled, are that fork's report
too. A fork has one report at a time: reporting again after a steer replaces it. A routine's fork reports to its Run, and
only a turn of that Run reads it.

The fork record began as history, which may be lost or forgotten. Holding reports, it is held to more:

| | |
|---|---|
| A fork that cannot be put on the record | is not started, and its starter is told it failed to start: nothing later written for it could be read back as its |
| A report that cannot be written | is not believed, in this process or the next. The fork's row stays open, so the request is still owed it; its starter is told at once, whatever the focus, with the words that the message is the only copy. That notice is sent under no report's mark, so it is never taken for a reminder of an earlier report. The next start reads what the fork concluded from its conversation, the way it reads any fork that had finished unread. Nothing is retried here and nothing is run twice |
| Cleaning old history | keeps, whatever their age, a fork whose row is open and a report that a request still standing has not read (`fork-report.ts` `owedForks`). Read, or its request answered or stopped, it goes with the rest. A question that cannot be answered keeps the fork |
| A steer cut off by a restart | the row opened again for a steer names the report it was opened over. A restart that finds that report still the fork's latest knows a steer was under way, by the report's identity, and continues the fork as it does any background fork, instead of closing it as reported |

A colleague's answer and a command's end are still kept by their messages, as the table says.

## Waiting and arriving cannot cross

"Has it finished" and "wake me when it does" are asked in one uninterrupted step on the obligation's
record: no `await` between reading the record and registering the wait. Likewise "record the result"
and "find who waits" are one step. With both, a result that lands a moment before the wait was
registered is found by the registration, and one that lands after is delivered by the arrival.
INV-3508 decides whether the storage layer can make the pair of writes behind each step atomic;
until then the order is: keep the message, then settle the obligation, and at start settle again
from every kept message (what #1673 does for delegations).

## When the parent ends

What becomes of child work when its request ends is declared when the child is created, as one of
four policies, and recorded on the obligation.

| Policy | Request answered | Request cancelled or stopped |
|---|---|---|
| `stop` | child is stopped; obligation closed `request-ended` | child is stopped; closed `request-cancelled` |
| `hold` | the request cannot be answered while the obligation is open | child is stopped; closed `request-cancelled` |
| `detach` | child goes on; what it returns is unbound (row 7: recorded, settles nothing) | child goes on unless it was started under a grant the stop withdraws |
| `release` | child goes on and belongs to the agent, not the request | the same |

Defaults keep what each entry does today, as read from the code and not yet run entry by entry:

| Entry | Default | Read from |
|---|---|---|
| Asking a colleague | `stop` (delegations close with the request either way) | `work-attention.ts` `settle`, `cancel` |
| Fork | `hold` (the fork holds the request; a cancel tells the child) | `fork-tool.ts` |
| Background command | `hold` (a hold on the request; a cancel stops the job) | `job-watch-host.ts`, `job-watch.ts` |
| A verified Box service | `release` (belongs to the agent) | `work-executor.ts` |
| Engine session brief, routine run, delivery | not decided here; read and declared when each is brought in | — |

A person's stop, a withdrawn grant and an epoch change override every policy: none of them lets a
child keep running on authority that was taken away.

## Told is not asked

Who may execute under a request (INV-3521):

| Who | May execute under the request |
|---|---|
| Its owner | yes, within stop and cancel as before |
| A member holding an open delegation | yes |
| A member who was only told something (`expect_result: false`) | no |
| A member whose delegation has ended | no |
| A fork holding an open execution record | by the fork rules above |
| A watched command ending after its starter left the request | the starter is not started again; the owner is told under the request |

A message that expects no reply creates no standing and no piece of work of its own. Sent to somebody who holds no open
delegation of the request, it arrives without the request and with no tools: its reader reads it. Whoever needs that
member to act asks them, which opens a delegation. The request's participants (`peers`, `member`) stay as they were:
they record who has had to do with the request and whose a result is, so a result handed back after its delegation
ended is still the request's own. They are no longer read as permission.

This is about a person's request. A no-reply message sent where there is no request to act under, as from a routine's
run, is delivered as before.

## One question becomes four readings

`WorkAttention.valid(stamp, participant)` answers identity, obligation, authority and focus at once.
The class already has the parts (`request`, `focused`, `live`, `member`, `asked`); the split names
them and makes each caller say which it asks.

| Reading | Asks | Built from |
|---|---|---|
| `standing(id)` | is it still that request (ownership) | `request`, by id and epoch, no generation |
| `owes(id, obligation, holder)` | is that obligation open | the obligation's record |
| `mayAct(stamp, participant)` | may this participant execute under it now | `valid`: the owner at the request's generation with the focus, or the holder of an open delegation. Not `peers` (INV-3521, below) |
| `onFocus(id)` | is the conversation on it | `focused` |

The synthesis counted 27 callers; the count is 26 — one line it counted is the task progress
check in `turn.ts`, a different `valid`. All 26, by what each one needs:

| Caller | Asks today | Should ask | Changes behaviour |
|---|---|---|---|
| `derived-execution.ts` `lineageCurrent` (target) | authority | `mayAct` | no |
| `derived-execution.ts` `lineageCurrent` (participants, target row) | authority | `mayAct` | no |
| `work-executor.ts` before each box call | authority | `mayAct` | no |
| `work-root-store.ts` explicit work is executable (two sites) | authority | `mayAct` | no |
| `work-attention.ts` `link` | authority | `mayAct` | no |
| `work-attention.ts` `execution`, `capability`, `told` | authority | `mayAct` (written only by a running execution) | no |
| `work-attention.ts` `eligible`, recipient (two sites) | authority | `mayAct` | no |
| `surface-action.ts` card press | authority, after its own id, generation and epoch checks | `mayAct` | no |
| `turn.ts` which inbound stamp the turn runs under | authority, at the stamp's generation | `standing`, then the current stamp, then `mayAct` | yes: replaces `atRequest` rewriting the stamp on the way in |
| `work-attention.ts` `begin`, related stamp when no person spoke | authority | the same three steps | yes, same case |
| `work-attention.ts` `forId` | authority | `standing` and membership; the caller asks authority | yes: INV-3505's second half |
| `bus.ts` `deliverSystem` late-result guard | authority | the arrival decision (ownership, owed) | yes: INV-3505 |
| `job-watch-host.ts` `wake` | authority | the arrival decision | yes: INV-3486 |
| `work-attention.ts` `eligible`, sender (two sites) | authority of the sender, with `asked` and `settles` exceptions | ownership: `owes`, or the sender is a member of a standing request | no, the exceptions become the rule |
| `bus.ts` queue filter before a turn | authority | `standing`; authority is asked when the turn opens | only for a result waiting on a request set aside |
| `bus.ts` `ownWork` priority | authority | `standing` and owner | no |
| `bus.ts` `elsewhere` (which conversation the turn runs in) | authority | `standing` and owner | no |
| `turn.ts` settling its own request at turn end | authority | `standing` and `onFocus` | no |
| `unopened-turn.ts` settling a request left running | authority | `standing` and `onFocus` | no |
| `work-root-store.ts`, `work-attention.ts` joining the previous request (two sites) | authority | `standing` (it came from the focus already) | no |

Fifteen ask authority and keep asking it. Eleven ask something else; five of those change what
happens, and each of the five is a row of the decision table.

## Generation leaves the captured copies

A captured reference to a request keeps `id`, `owner`, `conversation`, `epoch`. Generation is read
from the request when authority is asked. The generation at issue stays on the obligation
(`issued.generation`) and on a running execution's lineage, where it does its one job: an
execution let in at generation *g* loses the right to act when the request moves to *g+1*, unless
it holds an open obligation.

Order of removal, one captured copy per change, each with the pair from the matrix as its test:
the fork closure and `lineage.work` on a returned result; the watched job; approval `returnTo`;
ledger `scope`. Records already written keep their generation field and it is ignored on read;
nothing is rewritten in place, and no reader is left that treats an old generation as "another
request".

## Order of work

| Batch | What | Tests come from |
|---|---|---|
| 1 | The arrival decision as one function; Fork uses it | INV-3505; rows 1, 2, 3, 5, 6, 8 for Fork |
| 2 | Background commands use it; the ledger closes only by a kept message | INV-3486; the same rows for commands, row 4 for routine-owned jobs |
| 3 | `valid` split: the four readings, 26 callers named | existing suites unchanged; the five behaviour changes already covered by 1 and 2 |
| 4 | Origin on engine session briefs, routine runs, deliveries; their parent-end policy declared | to be written with each entry, after reading it |
| 5 | Generation out of captured copies | the matrix, run across a restart |
| 6 | Parent-end policy recorded on every obligation at creation | one case per policy per entry |

Batches 1 and 2 are committed bugs. Batches 3 to 6 are proposed as candidates and wait for a
person. Nothing here needs a storage change; INV-3508 runs beside it and may tighten the
"keep, then settle" order into one commit.

## Checked against the review questions

The five recovery questions of [docs/130](130-box-authority.md#review-questions):

1. *Can removing the obstruction solve it?* Yes for rows 2 and 3: the refusals there are the
   obstruction, and the design removes them. No new restriction is added; rows 4, 7, 8, 9 exist today.
2. *Which independent fact decides?* The request record (status, epoch, termination), the obligation
   record, the focus, and the revocation facts the host already holds. No text, no model output.
3. *Which operation depends on it, and what continues?* Only starting a turn depends on authority.
   Keeping and settling a result continue in every standing row.
4. *Who recovers after failure?* The host, from records: a kept message settles its obligation again
   at start; an obligation with no kept message is still open and is delivered again. Under row 4
   the owner reads the result when authority returns; under 7 to 10 the diagnostic record remains.
5. *Can an existing authority hold the evidence?* Yes. The request record holds delegations; the
   pending-work ledger holds forks and commands. No new store, writer or terminal authority.

What the host cannot guarantee: that a command's process outcome is the business result (the ledger
already says "exit observed; business result not verified"); that an engine session's inner
progress is known; that a result kept before a power loss survives it (the inbox is not synced to
disk — INV-3508's subject).

Against [docs/132](132-design-principles.md): the model adds records and readings, no state machine
— the only transitions are an obligation opening and closing, both facts the host observes. It adds
no step an agent must take. It deletes two special cases (`atRequest`, the sender exceptions in
`eligible`) by making them the rule.
