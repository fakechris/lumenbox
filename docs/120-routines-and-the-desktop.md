<!-- doc: 120-routines-and-the-desktop
     title: Routines and the desktop: declared, and one conversation on the screen at a time
     family: decision
     status: current
     updated: 2026-12-04
-->

# Routines and the desktop: declared, and one conversation on the screen at a time

## 1. What happened

An agent has one desktop, and it is offered in the agent's main conversation only: a conversation
beside the main one runs at the same time, and two drivers on one screen type into each other's
windows and read each other's screenshots.

Until docs/117 §3.1 a routine that reported to no chat ran in the main conversation. It had the
desktop there, and it took its turn with the person's turns, because one conversation runs one
turn at a time. A routine that reported to a chat ran in that chat's conversation and never had it.

Since docs/117 §3.1 every routine runs in a conversation of its own, beside the main one. That was
the point — a routine no longer wears the main conversation out — and it took the desktop from the
routines that had it, without a word in the routine's file or in its run. The release note said so;
nothing told the routine.

## 2. The two directions

- **A. No routine has the desktop.** One rule and nothing to build. A routine that reads a page uses
  a fetch; one that has to click through a page a person would click through cannot be a routine.
- **B. A routine that says it needs the desktop has it, and the host keeps the screen to one driver.**

## 3. The rule

B, as INV-2684 was handed over: the direction a person asked for, recorded here as built and theirs
to overturn in review.

1. **No desktop unless the routine declares it.** The declaration is the one a routine already has
   for what it needs: `allowed-tools:` (a routine is offered only the tools it names). A routine
   whose list names a desktop tool — `computer`, the `browser_…` tools — is offered the desktop in
   its own conversation. No new key: a second way to say "this routine uses the screen" would be a
   second place to be wrong. The cost is that declaring the desktop means listing the other tools
   too; that is what the list has always meant.
2. **One of an agent's conversations drives its desktop at a time.** The display lease, which
   already says which agent has a shared screen, also says which of an agent's own conversations
   has its desktop. That is the one place: neither conversation decides for itself.
   - A turn takes the desktop at its first desktop call and gives it back when the turn ends.
   - A routine that declares the desktop takes it before its run starts and keeps it until the run
     is over, across the turns in it.
   - A routine does not start while another conversation has the desktop — a person's turn in the
     main conversation that is using it, or another routine that declared it. The window is skipped
     with that reason, through the door every other busy window goes through, so it is on the run
     list and a skip that stands is told.
   - While a routine has the desktop, a desktop call from the main conversation is refused, with
     which conversation has it. The agent can say so and do what needs no screen; the call works
     again when the run is over.
3. **Refused, not queued,** for the main conversation. A queue would hold a person's turn behind a
   routine's whole run and tell them nothing; the lease made the same choice between agents.
4. **A routine that lost the desktop is told once.** One that ran in the main conversation before
   routines had their own, and declares nothing, is told at its next run what changed and what to
   write, and the same is one closed line on the list of what went wrong. A skill whose body speaks
   of the desktop and declares none of it gets an authoring hint.

## 4. What this does not do

- A heartbeat has no file to declare anything in; it has no desktop, as since docs/117.
- A person's turn that is not using the desktop does not hold a routine back, and a routine that
  does not declare the desktop never waits for the screen.
- The host cannot know that a routine *used* the desktop, only that it ran where it was offered. So
  every such routine on an agent with a desktop is told once, whether it needs the screen or not.
