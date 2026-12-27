<!-- doc: 135-usage-attribution
     title: Usage attribution: whose work a model call was, and what the usage page may say
     family: spec
     status: current
     domain: usage-attribution
     updated: 2026-12-25
-->
# Usage attribution: whose work a model call was, and what the usage page may say

INV-3563. The ledger already said which agent, turn and work id made a call. It did not say which request or routine
that work came from, who asked whom, or which job of an engine a call belonged to, and compaction threw the history away.
Choosing a model by cost is not part of this.

## What each call records

Written with the call, by the host, from facts the turn already has (`src/host/usage-source.ts`). Nothing is added to a
request, a turn or a receipt for the sake of counting.

| Field | Meaning |
|---|---|
| `call` | This call, once. The same id again is one call reported again, for as long as its row is in the detailed record: the last 5,000 rows or 48 hours, whichever is more. A report that comes after its row was added into the sums counts as a new call. A retry is a new call with an id of its own |
| `source.origin` | `request`, `routine`, `event`, `proactive` or `shared`. Absent when the turn was only told the root |
| `source.works` | On a shared turn only: the pieces of work it took in |
| `source.root` | The request's id, or the routine run's. A turn resumed after a restart is a new turn with the same root |
| `source.routine` | The scheduler's key, so two routines with one name are two |
| `source.role` | `main`, `colleague`, `fork` or `delegate` |
| `source.parent` | The agent and conversation that asked for this part |
| `source.job` | For an engine: the job. One start, however many calls |
| `source.execution` | For a fork, its id; for a colleague, the delegation it is answering, which is the id of the message that asked. Absent on the main execution, on an engine (its job is that id), and when nobody recorded which |
| `source.turn`, `.step` | For a fork, a colleague's delegation or an engine: the parent's turn and the tool call in it that started this execution |
| `labels` | `env`, `experiment`, `arm`, from `AGENTBOX_USAGE_ENV`, `AGENTBOX_USAGE_EXPERIMENT`, `AGENTBOX_USAGE_ARM`. They are set for the whole process |

**Origin is read off what a message belongs to, never off who it is signed as.** The host speaks in the person's place
when it resumes a turn. A colleague's result for a request set aside counts to that request, whatever the conversation is on now.

**Only a request that asks a model for work is a call.** An engine's list of models, a prompt count and reading an answer
back go through the same relay and are not recorded.

**A turn that took in messages of two pieces of work is shared from there.** It is one figure under "shared", in no
tree, run or list of calls. It is not split, because no record says how much of a call served which. Its rows name the
pieces of work it took in (`source.works`, by the ids the messages carry), and each of those shows the turn beside its
tree, marked as shared with a number of others. Which others is never said there: whose they are is their own record's to
say. The turn's tokens stay under "shared", once, and in neither work's figures. A piece of work with no call of
its own, served only by such turns, is still listed for whoever may read it, with no figure, so the turn can be found
from it.

**A call made beside a turn's rounds is that turn's.** A summary, a memory note, a review or a brief written inside a turn
carries the turn's id and its source, and is listed with the turn's execution. One made with no turn on record (upkeep of a
whole conversation or a memory between turns) is listed apart by what it was for, and is counted where it already was:
under "shared" for upkeep, else not linked.

## What is not known is said

- **Not linked**: no id on record leads to a request or a run. Time, name and neighbouring calls are never used to guess.
  Rows from before 2026-12-24 have no `source`; they are linked only when their work id is found among the runs or the requests, and the page says how much was.
- **No parent on record**: the execution stands at the top of the tree and says so.
- **Not measurable**: an engine that uses its own account, or an address the operator configured, sends its calls past this
  host. The start is recorded (`unmetered_delegate`), its use is not.
- **No count**: the provider answered without a usable count. The call is counted, its tokens are not.
- **Cache not reported**: that input is outside the hit rate. The rate is cache reads over all input, weighted by input.
- **No rate**: money covers what is priced and names the models and tokens that are not.
- **Not here at all**: development scripts and evaluations that run in another home, and the separate decision model's own log.

Two delegations to the same colleague in one request share that colleague's conversation, and so one node of the tree. Their
rows are told apart all the same: each carries its own `source.execution`.

### Which execution, and what started it

An execution is named by an id that already exists and outlives a restart: a fork's ledger id, the id of the message that asked
a colleague (its delegation, `src/agents/delegations.ts`), an engine's job. The host writes the parent's turn and tool call as it
starts each of them: on the fork's `spawned` record, on the asking message and the delegation recorded from it, on the engine's
route. A colleague's turn is the delegation its opening messages are, by id; the turn that goes on after a restart names the
messages the cut one was opened by, and so is the same execution. A turn opened by two delegations, or by none on record, names
neither, and a row from before this was recorded has no execution and no tool call: both read as not recorded, and nothing is
filled in from a clock, a name or a text. These are records only. Nothing is admitted, refused or resumed by them.

### One reading of who asked whom

Who ran in a piece of work, and under whom, is read off these rows in one place (`chainOf` in `src/host/usage-report.ts`).
The usage page's tree stands on it, and so does the list under a turn's model calls ("Runs under this turn", `belowTurn`):
the executions the turn started, and what those started, all the way down, with the same parents and the same reader as the
tree. An execution is listed under the turn its record names. One whose record names no turn is listed under each turn of
the place that asked for it and says that no record says which. What a reader may not read is a figure with no name in both.
The chain is followed as recorded first and hidden afterwards: what a hidden execution started in turn is in that one
figure, and nothing another turn started is.
A result a call read, and a background result a turn was handed, stay facts of that call and that turn
(`src/host/model-links.ts`); neither puts an execution under a turn. A guard keeps a second reading from appearing
(`src/host/architecture-guard.test.ts`).

### One piece of work on one time axis

The same chain can be read with its times (`executionsOf`, then `src/host/work-timeline.ts`): one row per execution, under
whoever asked for it, with each model call and tool call where it began and for as long as the call record says it took. It
opens from a turn's call details and from a piece of work on the usage page, and is the same answer from both. The rows and
the reader are the tree's; the times are the call record's (docs/136), and the three facts above it are the context view's
own reckoning. Nothing is drawn that is not on record: a call with no end has a start and no length, a tool an engine ran
itself is a ceiling and looks like one, and an execution whose starting tool call is not on record stands apart, under no
call. What a reader may not read is a figure and the stretch it covers, with no name, call or step.

Where an execution was started is one lookup (`startsOf`), used by every reading of the chain that shows it: the parent's
turn and the tool call's id, as the usage record names them, looked for in the parent's own calls. A provider may hand out
the same call id in two turns, so the id alone names nothing. When that does not single out one tool call, the execution
has no start on the axis. It is never hung under the nearest or the latest.

### One piece of work as a file

`agentbox usage export <work>` writes the same chain as an ATIF 2.0 trajectories file (`src/host/work-export.ts`): the work
is the session, each execution a trajectory under whoever asked for it and started by that tool call, each model call a
step, each tool call an action. The executions and the reader are again `executionsOf`'s, and the calls are read the way the
time axis reads them, so the file, the axis and the tree cannot disagree about who ran under whom. A format we did not
define says what a complete chain is; the test validates a file against its published schemas, kept in
`src/host/fixtures/atif-v2.0/`, with nothing fetched.

The file holds structure, times and counts, and no text: each step and action says its content was left out. What is not on
record is absent, never a default, and the file ends with a list of what that was (and the command prints it): executions
with no starting tool call, calls with no end, tools an engine ran itself and nobody measured, executions whose calls are
not all on the call record, and what the reader may not read, which is counted and in no trajectory. An execution has an
end and a length only when every call of it is on the call record and everything of it, a tool the file cannot name
included, has an end there or is known to have ended by then; the work has one only
when every execution does and the file holds them all. A file lists at most a hundred executions. Past that it says so, and
gives the usage record's total for the whole work beside the total of what it lists, so the part is never read as the whole. Our own fields sit
under `io.lumenbox` in the format's `extensions`. How an approval ended is there too, and not in the format's own approval
field: that field must say who decided, and the call record does not hold it.

## The record outlives compaction

Compaction adds the old rows up before it drops them (`src/host/usage-history.ts`; the file is in
[docs/05 §2.4](05-data.md)). If the sums cannot be written, no row is dropped. Each batch names the sequence numbers it
stands for, so a host that stops between the two writes counts nothing twice. A sum has no single calls and no round; the page says from when there are.

**The single rows are kept thirty days.** The rows a batch stands for are set aside as one piece beside the ledger
(`usage.jsonl.detail/`, `src/host/detail-archive.ts`) before the batch is written, and a reader takes a batch's piece in place
of its sum, so each call is read once. The sums file has a size of its own and lets its oldest batches go; a piece
older than its first batch is still read, so the thirty days do not depend on it. A piece is named for the rows it holds
and when they began and ended, and a reader of a shorter time does not open one that ended before it. A piece is removed when its newest row is older than `AGENTBOX_DETAIL_DAYS` (default
30), or, oldest first, when the pieces of the two detailed records together pass `AGENTBOX_DETAIL_MAX_MB` (default 200, half
for each record). Removing a piece loses detail and no number: its sum is already there. If a piece cannot be written, no row
is dropped. Both settings are read when used, so a value in `config.json` holds. The working ledger itself is as short as
before, and the budget reads only that.

## One selection, added up differently

`src/host/usage-report.ts` turns the record into facts and every figure is a sum over one selection of them: the total, the
trend, each grouping, the ranking, a tree and its calls. In a tree, **own** is one execution alone and **with below** adds
everything it handed out; a filter takes away numbers, never the way up to the top.

A call counts when it happened, or, when asked, all of a piece of work counts at the moment it began. Both count a call once.

Every list that is cut (50 groups or pieces of work, 100 runs, 200 calls) says how many there are, and what stands in
it plus what is left out is the total above it.

## Who may see it

The page is an Admin's. Being an Admin does not open somebody else's agent, so before anything is added up, whatever the
reader may not read loses its names and ids and keeps its tokens. No option, filter or id made after that can say what
was hidden, and asking by its id finds nothing. It is decided at each read, so a right taken away is gone at the next one, and the page
then drops the open details and the filters that named it.

Whose a piece of work is comes from its own record (the request's owner and task, the run's agent) and from the agent of a
recorded main turn; every one of them must be readable. A colleague, fork or engine that helped says nothing about it: when
that is all there is, the work keeps its tokens and has no name. The rule is one function, `src/web/work-source.ts`,
shared with `GET /api/spend`. The operator and the Owner of a single machine read everything, also what names a removed
agent. This page only reads. It changes nobody's rights and no run.

## Cache diagnostics for administrators

Open System → Usage → Developer diagnostics. Its selection is independent of the regular usage page.
The admin route `GET /api/cache-insights` checks agent visibility before grouping or choosing example turns.
The ordinary conversation footer keeps its cumulative figure. A local operator can use the same calculation
with `node --experimental-transform-types scripts/cache-insights.mjs --home DIR --since ISO --until ISO`.
Dates are optional and the upper bound is exclusive. Treat JSON exports as operational data since they
can identify routines, deployments and example turns.

Each new call carries the reporting host's build, commit and cache policy. Assign a unique, nonsecret
`AGENTBOX_DEPLOYMENT_ID` per rollout, using 1–80 ASCII letters, digits, dots, underscores or hyphens.
Without a valid ID a process boot gets its own identifier. Rollbacks can therefore be inspected separately.
Bump `CACHE_POLICY` in cache-stamp.ts when changing the reuse strategy. Model calls retain the phase,
observed prefix changes, gap band and reductions where available. These categories survive compaction.
Earlier calls use a matching turn header when possible. The first retained call is an observation, not a
deployment timestamp. A date boundary through a compressed 15-minute bucket counts it by its start.

The hit denominator includes all input classes on calls whose read count is known. Misses include writes.
Compare raw results with shared cohorts by provider, model, scope, routine, phase, purpose and input size.
Both rates in that comparison use the selected build's input weights over matched cohorts only. Check
matched coverage and sample sizes before drawing conclusions. Prefix changes can coincide with a lower rate
without causing it. No request text is added to the usage ledger.
