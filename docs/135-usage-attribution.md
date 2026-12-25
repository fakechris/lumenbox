<!-- doc: 135-usage-attribution
     title: Usage attribution: whose work a model call was, and what the usage page may say
     family: spec
     status: current
     domain: usage-attribution
     updated: 2026-12-24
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
| `source.root` | The request's id, or the routine run's. A turn resumed after a restart is a new turn with the same root |
| `source.routine` | The scheduler's key, so two routines with one name are two |
| `source.role` | `main`, `colleague`, `fork` or `delegate` |
| `source.parent` | The agent and conversation that asked for this part |
| `source.job`, `.turn`, `.step` | For an engine: the job, and the turn and tool call that started it. One start, however many calls |
| `labels` | `env`, `experiment`, `arm`, from `AGENTBOX_USAGE_ENV`, `AGENTBOX_USAGE_EXPERIMENT`, `AGENTBOX_USAGE_ARM`. They are set for the whole process |

**Origin is read off what a message belongs to, never off who it is signed as.** The host speaks in the person's place
when it resumes a turn. A colleague's result for a request set aside counts to that request, whatever the conversation is on now.

**Only a request that asks a model for work is a call.** An engine's list of models, a prompt count and reading an answer
back go through the same relay and are not recorded.

**A turn that took in messages of two pieces of work is shared from there.** It is one figure under "shared", in no
tree, run or list of calls. It is not split, because no record says how much of a call served which.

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

Two delegations to the same colleague in one request share that colleague's conversation, and so one node of the tree.

## The record outlives compaction

Compaction adds the old rows up before it drops them (`src/host/usage-history.ts`; the file is in
[docs/05 §2.4](05-data.md)). If the sums cannot be written, no row is dropped. Each batch names the sequence numbers it
stands for, so a host that stops between the two writes counts nothing twice. A sum has no single calls and no round; the page says from when there are.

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
