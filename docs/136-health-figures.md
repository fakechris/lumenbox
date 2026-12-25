<!-- doc: 136-health-figures
     title: Health figures: how the work went, what each number means and what it may not claim
     family: spec
     status: current
     domain: health-figures
     updated: 2026-12-25
-->
# Health figures: how the work went, what each number means and what it may not claim

The ledgers already say how every turn, call, wait and routine run went, one at a time. This is their sum over time: the
health page, *Settings* → *System* → *Open the health page*, and `GET /api/health-report` behind it. It only reads. Warnings and
comparing two runs are not part of this.

## The numbers

| Number | Meaning | Read from |
|---|---|---|
| Turns finished | Turns that ran to their own end, over all that ended. One that ended by asking a person finished | `turns.jsonl` |
| Failed | Something went wrong and no retry saved it. Why: the failure class of the turn | the same |
| Stopped | Ended before it was done without failing: a person, something more urgent, a budget, no answer, given up after a restart | the same |
| Whole turn | From a turn's beginning to its end, waits inside it included. One that ended with a question and went on after the answer is timed without that wait | the same |
| First text | From asking the model to its first words. Calls made for a turn only, not reviews or summaries beside it | `usage.jsonl.calls.jsonl` and its sums |
| Tool failures | Calls of a tool that failed, over those that ran to an end | the same |
| Waiting for a person | From the ask until a person answered or refused. What expired is counted, not timed. Approvals, questions, secrets, a desktop handed over | `policy.jsonl`, `questions.jsonl`, `secret-requests.jsonl`, `handovers.jsonl` |
| Routines | Runs by the result they recorded. Each retry is a run; a window that was skipped is not, and is counted apart | `schedules.jsonl` |

A turn picked up under a new id after a restart is one turn: it began when the first one did, and how the new one ends is how it ended. A turn that never
started is no turn. An approval the host granted itself, for an agent with full access, asked nobody.

Everything counts in the period it began in. Days are the reader's own.

## Typical and the slowest 10%

A percentile of a month is not a sum or an average of the days' percentiles, so none is ever stored. What is stored is how many
timings fell on each of a fixed ladder of steps, eight to a doubling (`src/host/timings.ts`). Those counts add up over any
days, agents or models, and the percentile is read off the sum. **Typical** is the median. **Slowest 10%** is the time that one in ten
took or passed. Each is within 4.5% of the timing it stands for.

With fewer than ten timings there is no slowest tenth to speak of, and the page says so instead of showing the longest one.

## What is not known is said

- A turn, call or run with no recorded end is **unknown**. It is in the total and beside it, and in no rate and no time.
- A rate with nothing under it is a dash. Zero is only shown for something that was counted and was none.
- A tool call that was refused, ended by asking a person or never ran is listed as that. It did not fail.
- A turn that a restart cut has no time, whether it was picked up again or given up: when the work before it stopped is on no record.
- A reason this version has no word for is shown as it was written.
- A line that cannot be read is said, because the figures may then be too low.
- The page says from when there are model and tool calls, and whether older ones are gone.

## What is kept, and for how long

Turns, approvals, routine runs, questions, secrets and desktops are in records that never lose a line; two of them move old
lines to monthly archives. They are read where they stand, and nothing of them is copied.

Only model and tool calls fell off: their file is set aside at 2 MB, and the one set aside before it was dropped. Now that one is
added up first (`src/host/call-history.ts`, kept in `usage.jsonl.calls.jsonl.history.jsonl`): counts and timings for each quarter of an hour, agent,
model and tool. A quarter of an hour is what makes a day right in every time zone. If the sums cannot be written, nothing is dropped and the file
grows until they can. Each batch names the file it stands for by its content, so a host that stops halfway counts nothing twice.
The sums go up to 32 MB, and past that the oldest half goes.

The file set aside is no longer written over either: once added up it is kept as a piece (`usage.jsonl.calls.jsonl.detail/`,
`src/host/detail-archive.ts`), for the same thirty days and within the same room as the usage rows ([docs/135](135-usage-attribution.md)).
So the calls of a turn can be read one by one for a month. Beside each piece is the list of conversations it has calls of, and
reading one turn opens only the pieces that hold it. Health figures still come from the sums and the two working files, and are
what they were. A piece holds what the working file held: ids, names, counts and times, no text.

A sum holds ids, names of models and tools, counts and times. No text, argument, result or error message is in it.

A call whose end was not written before its file was added up stays unknown.

### What a coding engine's run leaves on the record

An engine the host configures reaches its model through the relay (`src/host/model-relay.ts`), so each of its model calls is
written as it passes: the engine, its job, the turn that started the job, when the call began, how long it took and how it ended.
A call the provider failed is a row with no tokens, which is unknown and not zero, and no usage row. The tools are read off the same
traffic by the id the provider gave each call (`src/host/relay-tools.ts`): the answer names the tool, and the engine's next request
carries its result. Whether it failed is recorded where the wire says so (Anthropic's `is_error`); Chat Completions and Responses
do not say, and there it is unknown. Nobody times a tool the engine runs, so its row has a ceiling instead of a duration: from
the end of the answer that asked for it to the arrival of the request that carried the result. Names, ids, states and times only;
the bytes forwarded either way are unchanged. An engine on its own account never passes the relay and leaves only its start.

## Who may see it

The page is an Admin's. As on the usage page ([docs/135](135-usage-attribution.md)), being an Admin does not open somebody else's agent: before
anything is added up, an agent or routine the reader may not read loses its name and keeps its numbers. LumenBox's own tools keep their names
everywhere. A connector's tool may tell what an agent is for, so it is named only with an agent the reader may read. Asking for a hidden agent by its id finds
nothing. It is decided at each read, and the page then drops a filter that named it.

## Limits

- A window goes back 92 days at most.
- Each read goes over the records of its window. For 90 days of 500 turns a weekday, with 480,000 lines of calls behind them, it
  took under a second on a small shared machine. The host does nothing else while it adds up.
- Calls from before this version that were already dropped are not in it.
- Work that a coding engine does by itself is one tool call here. Its own model calls and the tools it ran are on the same
  record since they pass the host's relay (below), marked with the engine, kept apart in the sums and left out of these figures.
