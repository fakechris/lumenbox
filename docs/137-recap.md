<!-- doc: 137-recap
     title: The recap: where things stand, for a person who comes back
     family: decision
     status: current
     updated: 2026-12-25
-->
# The recap: where things stand, for a person who comes back

2026-12-25. A decision record. It adds one thing to the page: under an agent's main conversation, a card that says in one or
two sentences where the work stands, and lists the scheduled tasks that ended without anybody being told. It keeps the rules of
[docs/101](101-speaking-unprompted.md) (what is said unasked, and when it may land) and of
[docs/128](128-unattended-alert-loop.md) (how a run says what it came to, and that one which says nothing is *unreported*), and
changes neither.

## Why

A person leaves a conversation and comes back hours later. To pick it up they read upwards until they find where they were. And
a routine that ends has three endings on record, of which one is silent: its report goes into the main conversation
(`deliver: main`), or to a chat, or, with no `deliver`, only to the run history of the Automations tab. A task that took twenty
minutes in the background and ended well, badly or without a word looks the same to its person: like nothing.

## What it is

One recap for an agent's main conversation, shared by everybody who may read that conversation. It has two halves that never mix.

| Half | From | Says |
|---|---|---|
| One or two sentences | one small model call | where the work stands, and what comes next or what it waits on |
| One row a scheduled task | the run ledger | its name, the outcome of its newest run, when, and how many runs there were; a press opens the run |

**The sentences can never change an outcome.** A run that ended without saying how it went is `unreported` in the ledger, is put
to the model as unknown with the instruction not to call it done, and is drawn as "Ended without saying what happened" whatever the sentences say. When
the model does not answer, the rows are shown without it.

It is not a message. It is kept beside the transcript (`<transcript>.recap.json`), not in it: the agent does not read its own
recaps, the prompt does not grow, search and exports do not find it, and no chat is ever sent one. A fresh context has a
transcript of its own, and so starts without one. What a person asks to have forgotten is taken out of it as well.

## When one is written

`recapDue` in `src/host/recap.ts` is the only place that decides. The page reports a moment; the host answers with a recap, or
nothing, or "ask again in so long".

1. **Somebody comes back.** The conversation is opened, or its page is looked at again after being hidden, or after five minutes
   without focus. Nothing was said for five minutes, no turn is running, and what was said since the last recap is worth summing
   up: about 400 characters, 130 in Chinese.
2. **A scheduled task ended that nobody was told about,** while somebody has the conversation open. It waits until the person has
   not written for the quiet window (`quiet.minutes`, three by default), as any unprompted message does. While they stay on the
   page these are at least half an hour apart; for a person who keeps coming back, ten minutes.

And when none is:

- **Nobody is looking.** A run that ends at night causes no call. However many ended, they are one recap in the morning.
- **It was already told.** A run whose report is in this conversation gets no row. One whose report reached its chat is listed if a
  recap is written anyway, marked as sent, and is never the reason for one.
- **There is nothing to tell.** A run that found nothing to do, or reported exactly what it reported last time, is left out, unless
  a person started it by hand and is waiting to hear just that. A run that is being tried again has not ended.
- **It was already written.** Whoever opens the conversation next is given the same one. Its sentences stand until something is
  said, and then they go: they are no longer where things stand.

## No run is lost, and none is told twice

Which runs were given a row is kept by their ids, not as "everything up to this time": runs end out of order, one cut off is only
known after a restart, and a run that is tried again counts once nothing more will come of it.

A row stays news until somebody who can answer was given it and has written since. So a person who was typing while the recap was
written, or a page left open overnight while another report arrived, still gets the rows: alone, without the sentences that are out
of date, and without another call. After seven days a run is history.

## What it costs

At most one call each time, from the agent's own model settings, on the model already used for summaries. It reads the end of the
conversation and what the runs reported, bounded at about 9,000 characters (3,000 in Chinese) beside its instructions, and
answers in 512 tokens at most. It is in the usage report as its own kind, *Recap*, counted for the person who came back. When
a call fails the runs are told in rows alone, and no other is tried for ten minutes. A paused agent makes none.

Anybody can turn recaps off for themselves: Settings → Mine.

## Who may see it, and who may cause it

It is made of what everybody who may read the main conversation can already read there, and of runs in the agent's own sandbox.
Reading it needs what reading the conversation needs. Having one written spends money, so it needs what sending the agent a
message needs: a person who may only read is given the one that stands and never causes a call.

## What it does not do

- It covers the agent's main conversation, not its topics or its chats. The runs of every routine of the agent are listed there.
- It says nothing while the person is in another agent's conversation. The sidebar does not show that a task ended.
- It does not judge a result. "Done" on a row is what the run reported.
- How good the sentences are depends on the model, and has not been measured. The tests hold what surrounds them.
