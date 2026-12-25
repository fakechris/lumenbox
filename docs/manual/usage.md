<!-- doc: usage
     title: Usage
     family: manual
     status: current
     covers: usage
     audience: user
     updated: 2026-12-25
-->
# Usage

Which requests and routines your tokens went to, down to the single model call.

## What it is

The usage page adds up every model call this installation made. Each call belongs to a piece of work: a request
somebody made, one run of a routine, an outside event, or something an agent did on its own initiative. You need to be an Admin to open it.

## How to do it

### In the app

- **Open it:** *Settings* → *System* → *Open the usage report*.
- **Choose a time:** today, 7 days, 30 days or all. *Count on* decides where work that ran over midnight goes: on each day it
  used tokens, or all of it on the day it began.
- **Narrow it down:** pick an origin, agent, purpose or model, or press a row under *Where it went*. Every figure on the page follows.
- **Find what costs most:** *Heaviest work* lists routines with all their runs, and requests one by one. Press one and it opens on the right.
- **See how it ran:** a routine shows its runs; a run shows who did what. *Own* is one agent's or engine's own use, *With below*
  adds what it handed out. Press a name for its model calls, and use the link at the top to go back.
- **See it over time:** under how a piece of work ran, *This work on a time axis* draws one row per run with every model call
  and tool call where it began and for as long as it took, so who was running and who was waiting shows at a glance. Drag
  across the axis to see only what was active in that stretch; press a call for its details. A reply's *Call details* in a
  conversation open the same picture.
- **Read the chart as numbers:** *As a table*.

### In a chat

There is no command for it in a chat.

### From the command line

`agentbox usage --day 2026-12-24` or `agentbox usage --task t12`. It reads the detailed records only, which cover the last days.

`agentbox usage export <work> [--out <file>]` writes one piece of work as an ATIF 2.0 trajectories file (`<work>.atif.jsonl`
in the current folder unless you name another), for a tool that reads that format. The usage page shows the whole
command, with the id, under a piece of work you have opened. LumenBox has to be running: it decides whether the work is yours to read, and
writes nothing when it is not. The file holds who ran under whom, every model call and tool call with its times and token
counts, and no text, arguments or results. The command then lists what was not on record, such as a run with no starting
point or a call with no end. A run that has not ended on record has no end time and no length in the file. Past a hundred
runs the file holds the first hundred, and the list gives both their tokens and the whole work's. The file is readable only
by you, and a file already there is never written over: name another with `--out`, or move the old one away.

To compare two versions of something you are developing, start each process with `AGENTBOX_USAGE_ENV`,
`AGENTBOX_USAGE_EXPERIMENT` and `AGENTBOX_USAGE_ARM` set, then filter by them under *More filters*.

## Where to see the result

*What these figures cover*, under the totals, says how much of the usage is linked to its origin, how many calls reported
a count, and where the record starts.

## Limits

- Usage from before this version is only partly linked to its work. The rest reads *Not linked*.
- A coding engine that uses an account of its own is listed as started; its tokens are not known here.
- Older usage is kept as sums, without the single calls.
- Agents and work you may not read, or whose owner is not on record, are in the totals without their names.
- A routine's list shows its latest 100 runs, and says how many there are and what the others used.
- Money appears only for models with a configured rate, and the page says how many tokens have none.

## Next

- [Tasks and records](tasks-and-records.md): what a piece of work did.
- [Automations](automations.md): change or pause a routine that uses too much.
