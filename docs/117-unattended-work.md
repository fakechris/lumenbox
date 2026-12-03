<!-- doc: 117-unattended-work
     title: Unattended work: a routine's own session, one intake for events, and a main chat that does not wear out
     family: decision
     status: current
     updated: 2026-12-03
-->

# Unattended work: a routine's own session, one intake for events, and a main chat that does not wear out

One agent should be able to run routines every few minutes for weeks, answer a sudden question in
a group chat while they run, and turn to something important the moment it happens — without any of
the three starving, blocking or rewriting the memory of the others. Today it cannot. This document
says why, what we decided, and in what order it is built.

## 1. The episode

An agent ran two routines, one every 10 minutes and one every 15, for three days in the same
conversation as the work a person had given it earlier. Four things were observed:

- The agent reached its daily spend line and was paused; 41 routine windows were skipped over four
  hours and nobody was told beyond the single pause notice.
- The conversation reached 6,631 entries and 71 summaries. The person's earlier work was no longer
  something the agent could say anything about; the summaries read as a log of routine rounds.
- A routine turn that had nothing to do cost about 286,000 tokens.
- The agent read a group's history by polling with a script and a cursor file of its own, and one
  page of results did not reach the cursor.

None of the files was lost. What was lost was the model's context and the person's view of the work.

## 2. What the code does today

Read at 0.4.20; each line is a fact in the source, not an inference, unless marked.

**Routines share a person's conversation.** A routine with no `deliver` is prompted into the
agent's main conversation; one with `deliver` runs in that chat's conversation. Either way every
run pays for the whole history, and every run's rounds are what the next summary is made of.

**Worker sessions are not a home for routines.** A fork is created only by the model inside a turn,
starts blank, gets a new id each time, cannot be given more work once it has finished, and is
dropped on a restart. It was designed for the parts of one request (docs/116), and no host path
sends a routine, a listener, a webhook or a heartbeat to one.

**Compaction has three defects.**

- A summary folded four times is meant to be carried as it is instead of paraphrased again. It is
  chosen for carrying, never sent to the model, and still handed to the summariser. The bound does
  nothing; summary 71 is 71 paraphrases deep.
- A routine's prompt carries no mark that the host wrote it. It is pinned as "the ask", so the
  person's request never is, and the summariser reads it as `user:`.
- The note that earlier history exists gives the newest summary's count (66) where about 6,500
  entries were out of view.

**The main conversation never starts over.** The context steward and `/new` both refuse it. A
conversation that is never idle is compacted for ever.

**A reply waits for everybody.** After a channel turn the host waits until no agent has a turn in
flight or queued in any conversation, and fails after ten minutes. A routine or a background worker
running at that moment holds a group answer back. (The wait is in the source; the delay it causes
has not been measured.)

**Background work has no way back to the chat.** A background fork's result opens a turn in the
conversation that started it; nothing pushes what that turn says to the chat. When the agent is
paused, a fork being waited on is recorded as having said nothing and its ledger entry is closed.

**One line pays for everything.** Routines, people's questions and forks draw on one daily spend
line; reaching it pauses the agent. The day is the host process's local day, not the installation's.
Pushes to people are capped at 8 a day per agent; the rest are held for a digest and reported as
delivered.

**A stalled routine is one line per window.** A skipped window is written to the run list and the
log. It does not reach the exception list. Routines are also held when no person has written for
seven days, which is the normal state of a monitor.

**DingTalk groups deliver only messages that @-mention the robot.** No host path sees the rest;
reading it means polling.

## 3. Decisions

### 3.1 A routine has its own session

Each routine runs in one conversation of its own, kept for that routine: not the main conversation,
not the chat it reports to. The chat gets the result; the conversation holds the work.

- **The same session every run, not a new one.** A routine needs to know where it left off — a
  cursor, the alerts already sent. That is state, and it does not belong in a transcript.
- **State is a record the host injects.** Each run opens with the routine's own record: when it
  last ran and how it ended, and what the agent wrote down for next time (a small keyed store with
  the bounds checkpoints already have). The run list the scheduler keeps is the first half of it.
- **The transcript is short and is replaced, not summarised.** A routine's conversation keeps the
  last few runs. Past a bound the host opens a new stretch with the record and nothing else. No
  summary of summaries is ever made for a routine.
- **A routine may still hand work to a fork.** The fork is charged to the routine's run.
- An agent's main conversation receives nothing from a routine except what the routine decides to
  tell it.

Rejected: one background conversation per agent for all its routines. Routines could see one
another's rounds, and would crowd one another exactly as they crowded the person.

Rejected: a new fork per run. It has no memory of the last run and cannot be reused.

### 3.2 Compaction is repaired, and the main conversation can start over

- The three defects in §2 are bugs and are fixed as bugs.
- A conversation whose summary has been folded past the bound is given a new stretch by the host:
  a handoff written once from the record, the person's own words carried verbatim, the durable plan
  and todos unchanged. This applies to the main conversation too.
- What is unfinished is read from the task board and the plan, which every turn already carries.
  A summary is never the only place a piece of work is written down.

### 3.3 One intake for what happens

"Listening to a group" is one case of something wider, and building it alone would be building the
wrong thing. A question in a chat, an alert posted to a webhook, a finding a monitor routine makes,
a job that finished: each is something that happened, from a source, about something, with some
urgency. Today each has its own pipe and its own rules.

**An event** has a source, a subject, where an answer goes, and an urgency. Sources are adapters:
a channel message, a webhook, a routine's own finding, a host-side reader of a chat's history with
a cursor the host keeps (the only way to hear un-addressed lines on DingTalk). A new source is an
adapter, not a new capability.

**Every event is handled one of three ways**, decided by a rule where one exists and by a cheap
judgment where none does:

1. **Answered now**, in the conversation it belongs to, by a turn that waits for nothing else.
2. **Taken and worked in the background**: the chat is told at once that it is being done; the work
   runs in a worker session; when it ends the host delivers the result to where the event came from.
   Delivery is the host's job, not something the model must remember.
3. **Raised**: an urgent event takes the agent's attention. It supersedes background work wherever
   it is running, is shown to the person at the top of what needs them, and is pushed past the
   quiet window and the daily push cap. It never takes a turn away from a person who is being
   answered; they are told instead.

The pieces exist — a priority message already supersedes background work in its own conversation,
quiet delivery already has urgent kinds, webhooks and listeners already reach the scheduler. What
is missing is the one layer that gives them the same three outcomes and the same record.

Background work started this way must outlive a pause and a restart: resumed, or failed out loud
with what it had. It is never closed as silence.

### 3.4 Budget is deferred

The spend lines stay as they are while the harness is made stable; installations that run frequent
routines raise them. Recorded so it is not lost: the day should be the installation's day, a
routine should have a line of its own computed from its cadence, a person's question should still
be answered when routines have spent theirs, and an alert is not a push that waits for a digest.

### 3.5 A stalled routine is one thing somebody sees

Consecutive skipped windows are one entry on the exception list — since when, how many, why, and
the way to resume — not a line per window. A routine marked as a monitor is not held because no
person has written.

## 4. Order

1. The bugs: the three compaction defects, the reply that waits for every conversation, the fork
   closed as silence on a pause.
2. A routine's own session and record (§3.1). This is the structural cause of the episode: the
   cost and the forgetting both come from it.
3. The intake (§3.3), in three steps: delivery of background results to their chat; the urgent
   outcome; sources beyond the ones we have.
4. Starting the main conversation over (§3.2), and the stalled-routine entry (§3.5).
5. Budget (§3.4), when the rest has held for a month of unattended running.

## 5. How we will know

A scenario on the real stack with a scripted model (docs/43): one agent, two routines firing every
simulated ten and fifteen minutes for a simulated week, a person's task given on the first day, and
group questions arriving at random — some simple, some long.

- The main conversation's entry count grows only with what people said to it.
- On the last day the agent states the first day's task and where it stands.
- A simple group question is answered while a routine turn is in flight.
- A long one gets an acknowledgement at once and its result in the same chat, across a restart in
  the middle.
- An urgent event during a routine turn is in front of the person within one turn.
- A no-op routine run's request stays under a fixed size for the whole week.
