<!-- doc: tasks-and-records
     title: Tasks and records
     family: manual
     status: current
     covers: task
     audience: user
     updated: 2026-11-30
-->
# Tasks and records

The board of what is being done, how work gets accepted, and the record that shows what
actually happened.

## What it is

A **task** is one piece of work on the board: a title, who asked, who has it, a state and a
history. A request in a chat becomes a task; you can also add one yourself. The states are
`open`, `doing`, `blocked`, `review`, `done` and `dropped`. A **deliverable** is a file an agent
hands over on a task. The **record** is what every turn actually did — each tool call and its
result — kept on your machine, apart from what the agent says about itself.

A finished turn is not accepted work: when a task has acceptance criteria, a due date or an
outside dependency, the end of the turn moves it to `review`, and a person decides `done`.
Check the task's history: "turn ended; not closed because … — stopped, not verified". A plain
one-off question closes when it is answered and is no longer listed among the tasks; search
still finds it. The next thing you say in the same conversation is said to an agent that
remembers what the last turn read and did.

A request too big for one turn is continued for you. A turn stops after a set number of model
calls; when it stops there having done real work, the host starts the next slice itself, and
goes on until the agent answers, stops making progress, or reaches the ceiling — 30 further
slices or 12 hours of active time by default. The ceiling is what one request may spend of your
own model budget unattended: set `longWork` in `~/.agentbox/config.json`
(`{ "continuations": 30, "activeHours": 12 }`; `0` continuations turns it off) to raise or
lower it for the whole installation. You can stop the work at any time from its task.

An agent's proposal is not agreed work: a task an agent proposes carries a `proposed` chip, and
nobody takes it until a person presses *Commit*.

## How to do it

### In the app

- **Follow the current work:** open *Work* for everything you asked for, one row each; a row
  opens the work's panel. In the classic view: choose an agent and a conversation, then open *Tasks*. The
  heading names that agent and conversation. Tasks from their other conversations are folded
  under a separate heading and load only when expanded. *Team tasks* in the top bar opens the
  clearly labelled view across agents; the return link takes you back to the current conversation.
- **Give someone work:** describe the goal and requirements in their conversation. You do not
  need to select that agent again in the task-reading panel.
- **See what needs you:** the sidebar's waiting summary opens the team view, with waiting
  tasks first and other decisions in the expandable attention area. Open a proposed task to
  review it; *Commit* makes it real work and *Dismiss* declines it.
- **Answer what an agent asks you:** what an agent waits on you for is a short bar at the end of its
  conversation, just above where you type: the agent's ask as its title and one row of buttons;
  *Show more* (or Esc to close it again) opens the rest, which the agent has usually just said in
  the conversation. A request to do something has *Done*; a go-ahead has its
  two outcomes; any card has *Reply* to answer it in words and *Remind me later*, which brings it
  back at the time you pick. Hover a button to see what it does. A request for words
  (*Please tell me: …*) has *Reply below* instead of *Done*. You do not have to press anything to
  answer: what you write next in that conversation is your answer to the newest request there,
  whatever it asks. It is your message as always, and it also settles that request — the card
  becomes the line "Answered: …" under your message. If several wait, press *Reply* (or *Reply
  below*) on another one first to answer that one instead. Typing never accepts a result, grants
  a permission (an approval, or a command on this computer), enters a secret or hands over the
  desktop: those wait for their buttons. To have the agent go on without what it asked, just say
  so; to set a card aside without a word, press *Remind me later* — the agent is not told.
- **Accept work:** open a task awaiting review and inspect *Results and review*. An authorized
  requester, reviewer or direct operator can press *Accept completed work*, or record requested
  changes without claiming work has resumed. Follow its linked conversation to discuss the changes.
  The server's review rules still apply; a refusal or redirected state is shown explicitly.
- **Adjust execution scope:** *Advanced management* inside the task's results view explains
  authorization in words. State correction and execution-scope changes affect the real task,
  remain permission checked and are recorded. These are not progress or priority controls.
- **Tidy up in bulk, and look back at it (an Admin):** *System* → *Manage everything that runs or
  will run* lists what is running, set to start, ended, and the agents. Choose *Stop*, *Pause*,
  *Disable* or *Discard* on a row; the server says what it covers before the second press does it.
  *Past operations*, under the tabs, lists your bulk changes, newest first, confirmed ones too:
  who, when, how many items and how many are not confirmed, 50 at a time. *See what it changed* —
  there, under the result of an apply, and on an operation's row in *Ended* while any of its items
  is not confirmed — shows each item with its action, whether it was confirmed, and any error. It is
  read-only. An operation is listed and opens only for the Admin who made it, while they may still
  see every item in it; otherwise the page shows the server's refusal.
- **Open a task:** click its id or title. The detail shows *Deliverables* (each file with
  *Download*), *Configuration vN* (the agent's settings it ran on), *Division of work*, and the
  history with its evidence.
- **Follow the division of work:** when an agent splits a task, each part runs as a **fork** —
  a copy of the agent with a one-line brief. Forks are folded under the thread that started
  them (`▸ 2 forks · 1 done · 1 running`), and the task's *Division of work* shows each one's chain:
  sent → started → reported → merged.
- **Read the record:** the work panel's *Technical detail* fold shows each step with its raw input and
  output, what the work used, and an export. In the classic view the Audit tab shows each tool
  call, with *Hide system probes* on by default.

### In a chat

- `看板` (or `board`) — the board; tasks that wait for you are under 待验收.
- `可以` (or `收到`, `通过`, `ok`) — accept the task that waits on you. It only counts while a
  task is in `review`; otherwise it is just chat.
- `停` (or `stop`) — stop what is running and withdraw its task.
- `/continue <task> <text>` — add an instruction to a task of yours that is running.
- `/recover t<number>` — rebuild a task from its record and carry on (private chat only).
- A deliverable arrives in the chat as a file, with the reply.

### From the command line

```
agentbox usage --task t12        # what one task cost, across its turns
agentbox usage --day 2026-11-06  # what one day cost
agentbox audit export --box <name> --from <date> --out <dir>   # one box's record, secrets redacted
agentbox scan-records            # what in the record looks like a credential
agentbox backup                  # copy ~/.agentbox without stopping anything
```

From another tool over MCP, `fetch_deliverable` reads a task's deliverable.

## Where to see the result

- *Work*, or the classic view's Tasks tab: read-only state, sourced progress, and a link to the task. A missing association
  is shown as an empty conversation view; use the agent’s other conversations or Team tasks
  to find older work.
- The task detail: its deliverables, the configuration version and the division of work.
- The work panel's *Technical detail* fold, the classic Audit tab, and `agentbox usage`: what was done
  and what it cost.

## Limits

- Only the person who asked, the named reviewer, or the assignee may close a task. Only the
  person who asked or the reviewer may drop it; anyone may dismiss a proposal.
- A deliverable is at most 25 MiB. A file that cannot be opened as its name says — a `.pdf`
  that is not a PDF — is refused, and the agent has to make it again.
- A fork's thread is read-only; you talk to the agent that started it.
- `fetch_deliverable` returns at most 1 MiB; download a larger file from the task.

## Next

- [Approvals](approvals.md): what an agent asks before it acts.
- [Supervision](supervision.md): goals, and who watches work that stops moving.
- [Automations](automations.md): tasks that start by themselves.
