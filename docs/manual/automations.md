<!-- doc: automations
     title: Automations
     family: manual
     status: current
     covers: routine
     audience: user
     updated: 2026-12-25
-->
# Automations

Work that starts by itself: on a timer, when a URL is called, or when a message matches.

## What it is

A **routine** is a skill that runs by itself. Its file says when: `schedule:` for a timer,
`trigger: webhook` for a URL anything can call, or `trigger: message` for a message that
matches. `deliver:` names the chat that gets the report. A routine is in one of three modes:
`off` never runs, `observe` records what it would have done, and `auto` runs.

A schedule does not keep a process running. A listener that has to be up after a reboot or an
image upgrade is `daemon:` on that sandbox's own skill, not a tighter schedule. `on_boot:` runs
when the sandbox connects. A nonzero exit is tried again until it finishes, so the line has to
be safe to run more than once. How to write it is in the starter skill `skill-authoring`
(Files → `skills/skill-authoring`).

Each routine works in a conversation of its own. Its runs are not in the agent's main conversation
and not in the chat it reports to: the chat gets the report, and nothing else of a run. Every run
is told how the routine's last runs ended and what they reported, and the agent keeps what the next
run needs — a cursor, what it has already reported — as checkpoints, which are in front of it at
every run. After a few runs that conversation is replaced with an empty one; the checkpoints stay.

Observe mode reports and does not act: a routine in observe records that it would have run, and
nothing runs. Its row in the Automations tab says *Recording only*; open it to read "Would have run N
times · last …" and what it would have done. A routine an agent creates by itself starts in
observe: LumenBox writes `mode: observe` into its file when the agent did not say a mode.

A routine on a schedule can say when it is over, in its file. Any one of these reached ends it:

```
until: 2026-12-16      # through that day, in the routine's timezone; or an instant, 2026-12-16T18:00+08:00
max_runs: 10           # after ten runs on its schedule
for: t12               # when task t12 is done or dropped; a goal is a task, so a goal that is completed or cleared counts
```

An ended routine does not run again. Its row says *Ended* and why, its run history has one line
for it, and the chat it reports to is told once.

A routine on a schedule can name a **check**: a small script that answers "is there anything
new?" before each window, so that a window with nothing new starts no turn and costs nothing.

```
check: check.sh        # a script in the routine's own folder
```

LumenBox runs the script in the routine's sandbox before each timed window and reads its last
line: `skip` starts nothing and leaves one line in the history, *Nothing new*; `run: 2 new orders`
starts the turn and tells the agent what the script said. The script is given a folder of its own
to remember what it saw last time. If the script fails — it exits with an error, takes more than
30 seconds, or prints something else — the routine runs anyway, and the run says the check failed.

A routine can say that what it is for is urgent — an alert, not a report. One line in its file:

```
urgency: urgent        # absent, or `normal`, is an ordinary routine
```

When an urgent routine's URL is called or a message matches it, the agent's background work makes
way for it, you are told at once, and it is the first thing under *Needs you*. See Limits for
exactly what makes way and what does not.

## How to do it

### In the app

- **Make one:** the Automations tab → *+ New*. Give it a name and an instruction, choose *When
  to run* — on a schedule, a webhook, or a message — and the agent it runs as.
- **Turn it on:** new routines show as *Paused*. Select *Turn on* beside the routine when
  you are ready for it to run. A paused routine does not respond to its trigger or to *Run now*.
- **Give it an end:** write `until:`, `max_runs:` or `for:` in the routine's file (Skills → the
  routine → edit), or ask the agent to. To have an ended routine back, change that line.
- **Try it safely:** press the routine's row to open it, press *Record only, do not run* to see when it
  would start, then *Run normally again* when you trust it. *Run now* runs it once at once, in any mode.
- **Try its check:** a routine with a `check:` does not run its timed windows until you have
  seen the check answer both ways. Press the routine's row, then *Try the check*: LumenBox runs
  the script twice in a scratch folder — once with nothing seen, once straight after — and shows
  both answers. A script that remembers what it saw says *run*, then *skip*, and the row says
  *Relied on*. If it gave the same answer twice, the row says which answer is missing; try again
  when there is something new (or nothing new) for it to find.
- **Pause or resume it:** *Pause* and *Turn on*.
- **Read its history:** press the routine's row. You see its mode and the last runs with their
  outcome — done, partial, failed, skipped, nothing new, observed, running or interrupted — and, for a run
  that ended, the first line of what it reported. A routine with an end shows it above the runs:
  "Ends: until 2026-12-16 · after 10 runs (3 so far)", or "Ended: …" once it is over.
- **Webhook routines:** press the routine's row to see the address to call; a routine you have
  just made opens by itself. The secret shows as dots until you press *Show*. *Copy* copies a
  ready `curl` command with the address and the secret. *New secret* asks first, then replaces
  it; the old secret keeps working for 24 hours, and *Stop it now* (it asks too) ends that at once.
- **Auto-pause:** Settings → Team → Routines → *Pause after failures in a row* (3 by default;
  0 never pauses).

### In a chat

- `定时` (or `automations`) — list what runs by itself.
- `早报` — this group chat's digest now; `早报 8点` sends it daily at 8; `早报 关` stops it.
- A routine reports to the chat its `deliver:` names.

### From the command line

```
agentbox routines runs <name> [--limit N]   # a routine's last runs, and whether it was paused
agentbox routines runs <name> --box <box>   # the same for another box's routine of that name
agentbox events [--agent A] [--source S] [--open|--closed] [--limit N]
                                            # what happened and how each was handled
```

First select *Turn on* beside the webhook routine in the Automations tab. Then send an HTTP
POST to its URL with `Authorization: Bearer <secret>`. A paused routine returns HTTP 409 even
with a valid secret. Turn it on and resend the POST. A call that finds the routine unable to run
— paused, switched off, or its agent paused — is still written down: the 409 says so
(`"recorded": true`), and the call is not run later.

## Where to see the result

- The Automations tab: each routine, whether it is on, and *Observing*, *Off* or *Ended* when it
  does not run.
- A routine's row, pressed: its mode, what it would have run, its run history and, for a webhook
  routine, its address, its secret and how many times it was called.
- *Needs you*: a routine that has stopped running, with what ends it.
- The chat named by `deliver:`: the report itself.
- The agent's main conversation: when you come back to it, or are there when a run ends, a *Recap*
  lists the runs that ended and that nobody was told about, each with its outcome. Press one to
  open the run. See [Agent](agent.md).
- Settings → *System* → *Events*: every call to a routine's URL, message a listener matched, question
  asked in a chat and urgent report — where it came from, its words, how urgent it was, where the
  answer goes and each step of how it was handled. One still owed (its work went to the background
  and the result has not been delivered yet) says so and opens that work. You see the events of the
  agents you can see. The list keeps everything still owed and the most recent of the rest.

## Limits

- A routine whose skill file cannot be read does not run. The top of this page says so, and an Admin gets an entry in the
  list of what went wrong and under *Needs you*. It runs again once the file can be read.
- A routine that fails 3 times in a row (or the number you set) is paused, with the last
  failure as the reason, until someone presses *Turn on*. Being paused is under *Needs you*, and
  you are told once. A single failed run before that is in its runs and in the list of what went
  wrong, and tells nobody.
- A routine set never to pause (*Pause after failures in a row* 0) keeps its schedule; its first
  failure is one ordinary notice, and a run that succeeds again is one more. Both count against
  the agent's daily push allowance, like any other message.
- A routine whose file says its events are urgent is told once per failure window as an urgent
  alert, to its alerts chat and to its agent's person, whether or not it pauses; the recovery is
  an ordinary notice.
- A recovery is said only for a failure window that was said, and to the same place, also after
  LumenBox restarts in between.
- On an organisation server a failing routine is not paused unless an Admin set *Pause after
  failures in a row* themselves. It keeps its schedule and waits longer while it keeps failing:
  the usual interval, then twice it, four times, up to an hour (or the interval itself, if that
  is longer). Both messages come from the routine's one entry in the list of what went
  wrong: its first failure is said once, and once more when a run succeeds again, and the
  webhook gets `run.failed` and `run.failed.resolved` from that same entry. A webhook or a message it
  listens for still runs it at once. The routine's row shows how many runs failed and when it
  runs next.
- A routine whose secret or connector is missing does not start: the run is skipped and the
  routine is held until it is turned on again.
- When nobody has sent the sandbox a message for 7 days, a routine that comes due does not run. It
  is paused, and the chat it reports to is told once. It starts again by itself when someone
  writes to an agent in that sandbox, in the app or in any chat; *Turn on* also restarts it, for
  another 7 days. A routine you paused yourself stays paused. Write `when_idle: run` in a
  routine's file to keep it running regardless — a weekly report, or a monitor, for which nobody
  writing is the normal state. `AGENTBOX_ROUTINE_IDLE_DAYS` changes the 7; 0 never pauses. On an
  organisation server this rule does not apply: agents there run continuously, and only a routine
  whose file says `when_idle: pause` is held.
- A window that comes due and cannot run is skipped, and each one is a line in the routine's run
  history. The windows a routine has not run since it last ran are also one entry under *Needs
  you* and in the list of what went wrong: how many, since when, what is in the way and what ends
  it — its agent is paused (resume the agent), or one of its own runs is waiting on an earlier
  request (answer or stop the card it names). The chat the routine reports to is told once per cause, not
  once per window; a routine that reports to no chat tells its agent's own person, else the Admins.
  The entry closes by itself when a run starts, saying how long the routine had not run, and that
  run is told how many windows were skipped and why. Windows that passed while LumenBox itself was
  not running are counted in it as one line, and are not run afterwards.
- An urgent routine (`urgency: urgent`): when its URL is called or a message matches it, the agent's
  other routines' runs in progress are stopped — each runs again at its next window, its history
  says it made way, and that is not counted as a failure — and work the agent had taken to the
  background is held until the urgent run ends, then goes on from where it was. A reply the agent is
  writing to a person is never stopped: that person is told the agent is also handling something
  urgent. Nothing waiting on your approval or your answer is stopped either. A second urgent call to
  the same routine while it runs replaces the run in progress instead of being refused.
- You are told about an urgent event at once, in the chat the routine reports to — or, with no
  chat, its agent's own person, else the Admins. That message and the routine's report do not wait
  for a quiet conversation and are not held for the daily digest when the agent's allowance of
  unprompted messages is spent. The event stays first under *Needs you* until you dismiss it.
- An urgent event that arrives while its routine cannot run is recorded, and nothing runs. That is
  the case when the routine is paused (by you, or by LumenBox after failures or for a missing
  secret), when its file says `mode: off` or `mode: observe`, when its agent is paused, or when one
  of the routine's own runs is waiting on you. You are told once, the same way, with what ends it:
  turn the routine on, change its mode, resume the agent, or answer the card. Further events that
  arrive before you do are recorded too and counted on the one entry under *Needs you*; you are not
  told of each. You are told again only when what is in the way changes. An urgent event never
  makes a routine that is off or observing run.
- Events recorded this way are not run when the routine can run again: an alert acted on hours
  late can be wrong. The routine's next run is told how many urgent events it missed and why. An
  event of a routine that is not urgent is recorded and nobody is told.
- A scheduled routine with `urgency: urgent` is urgent in what it reports and in stopping: its
  report is not held for the digest, and when it stops running its agent's own person is told as
  well as its chat, and the entry leads *Needs you*. Write a monitor so it reports only when
  something is wrong (`deliver_when: changed`, or have it say nothing), or every report is urgent.
- Only a person makes a routine urgent. When an agent writes `urgency: urgent` into a routine that
  did not have it, LumenBox takes the line out and tells the agent; a line you wrote is kept when
  the agent rewrites the file. `urgency:` accepts `normal` and `urgent`; anything else refuses the
  file, with the reason on the Skills page.
- A routine's own conversation is not in the list of an agent's conversations and adds to no
  unread count; what a run reported is on its line in the routine's history. A routine that reports
  to no chat is seen only there and in the files it writes.
- A routine does not see the agent's main conversation or the chat it reports to, so its file has
  to say what it needs to know.
- A routine has a desktop only when its file declares one: `allowed-tools:` naming the desktop tools
  it uses (`computer`, the `browser_…` tools) beside every other tool it uses. Each run then borrows
  a desktop of its own in the agent's sandbox, and gives it back when the run is over, however it ended.
  The agent's own desktop stays yours: ask the agent to use it during a run and it does, then and
  there.
- Log in once, on the agent's own desktop. Before a borrowed desktop's browser starts, LumenBox copies
  in that browser's cookies and site storage (local storage) — nothing else: not its history,
  downloads, saved passwords or settings — and deletes the copy when the run is over. Nothing is ever
  copied back. A site that keeps its login anywhere else starts logged out, and a login made seconds
  before a run may reach only the next one.
- A site that rotates its sign-in tokens (each use hands out a new one and retires the old) can log the
  agent's own browser out after a run has used the copy: log in again on the agent's desktop.
- When every desktop in the sandbox is in use, the window is skipped, with the reason in the routine's
  history, and you are told once. Each borrowed desktop takes about a third of a gigabyte of the sandbox's
  memory while its run lasts.
- A routine that had the desktop before routines had their own conversation is told once, at its next
  run and as one closed line in the list of what went wrong, what to add.
- A routine that lists its tools (`allowed-tools:`) still has `Checkpoint`, for its notes to the
  next run.
- A request waiting on you in the agent's main conversation or in a chat no longer stops a routine
  from running. A question one of the routine's own runs asked does, until it is answered or stopped.
- A routine with no mode written runs: it is `auto`, shown as "Runs (no mode set in its file)".
  That holds for every routine already in a sandbox, whoever wrote it: an update changes no
  routine's mode. Only a routine an agent creates from now on is given `mode: observe`, and only
  when the agent's own write goes through LumenBox (its file tools or a shell command); a file
  put in the sandbox any other way is read as written. An agent rewriting a routine that already
  exists never changes its mode by leaving the line out.
- `until:`, `max_runs:` and `for:` need a `schedule:`; on a webhook or message routine the file is
  refused, with the reason on the Skills page. `max_runs` counts runs on the schedule: *Run now*,
  an automatic retry, and a window that was observed or skipped do not count. The count is one
  routine's own: a routine created under the name of one that was deleted — by an agent, or on
  this page — starts from zero, and its history still lists the earlier runs. Editing a routine
  keeps its count, and raising `max_runs` on one that ended lets it run the difference. A file put
  in the sandbox any other way is not seen being created, and keeps the count its name had. A
  `for:` naming a task that is not on the board ends nothing.
- `check:` needs a `schedule:` and must name a file inside the routine's own folder. Only timed
  windows ask it: a call to the routine's URL, a matching message and *Run now* always run. A
  window where the check found nothing new is not a run of `max_runs`, not a failure and not a
  skipped window. A check that fails as many times in a row as *Pause after failures in a row*
  pauses the routine, and the pause says why. If a run that the check started did not finish, the
  next window runs whatever the check says, so the change is not lost.
- A check runs with the routine's own permissions and no more: as the routine's agent, in its
  sandbox, and only if the agent's shell is allowed there — a routine whose `allowed-tools:` leave
  out `bash`, or an agent that works on your own computer, has its check treated as failed, so
  every window runs. It cannot use the agent's tools or secrets. *Try the check* is tried once per
  routine name: if the agent rewrites the script later, try it again yourself.
- An ended routine refuses *Run now*, is not listed under *Needs you*, and is not paused: it is
  over. It is one closed line in the list of what went wrong, as a record. A routine an agent
  creates on a recurring schedule with no end is told once, when it writes the file, how to give it one.
- Only an Admin sees a webhook routine's address and secret and may make a new secret; anyone else
  is told so. A viewer may not switch a routine's mode.
- A webhook routine keeps its address while its file is edited or cannot be read. A new routine made in the
  app under a deleted one's name gets a new address and secret, and the old ones stop working. A skill file
  deleted and written again inside the sandbox keeps the old address: make a new secret and stop the
  previous one to end it.

## Next

- [Skills](skills.md): a routine is a skill with a `schedule:` or `trigger:`.
- [Approvals](approvals.md): what a routine may do without asking.
- [Supervision](supervision.md): who notices work that stops moving.
