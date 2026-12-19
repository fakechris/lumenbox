<!-- doc: 131-delivery-is-a-fact
     title: Delivery is a fact: when a result goes into review, and when the work ends
     family: decision
     status: current
     updated: 2026-12-19
-->
# Delivery is a fact: when a result goes into review, and when the work ends

2026-12-18. A decision record (INV-3282). It narrows §5 of [docs/121](121-what-needs-you.md): that
record decided when a person is asked to confirm a result; this one decides what a submission does to
the work itself. Where the two differ, this one stands.

## 1. What went wrong

Every submission moved the task to `review`, and a rule then passed most of them through to `done`
(INV-1904). So ordinary work was "in review" for an instant in which nobody was asked anything, and
four separate entrances could end it there: the change on the board, the end of the turn, the hourly
sweep and the sweep at start. Ending the task also ended the authority its own turn ran under. The
closing reply of the turn that delivered the work was cut three times, by three of those entrances,
and each fix guarded one of them.

The state had no meaning for a person. They were not asked, and nothing in the world changed when it
was passed through. The owner's question settled it: an action, or a state, that only maintains our
own records should not exist.

## 2. The rule

1. **A submission is a fact on the record, not an instruction to end.** `submit` writes what was
   delivered and by which turn. The task stays as it is.
2. **Work ends when the turn that delivered it ends**, however that turn ends. Until then it is still
   its agent's: another file, another note, a closing reply are ordinary acts. A submission made
   outside any turn ends the work at once, because there is no turn to wait for.
3. **A result goes into review only where the work was set up to be looked at first**: the person
   asked to see it (`signOff`), wrote what it must meet (`contract.acceptance`), a reviewer is named,
   a person authorized a check of it, or it is a goal, which moves by its own gate. Asking for a
   check of a result just submitted puts it into review too. A turn that ends without a `submit` is
   asked the same question by the same function. A proposal nobody committed is not delivered at all.
4. **Other work waiting on a result is not a reason to ask a person.** Whoever waits on it is woken
   when it ends and judges it for themselves. (docs/121 §5 listed this as a reason. A result already
   in review for it keeps waiting, as before: nothing an upgrade finds is closed or woken by this
   change.)
5. **Ending a task does not end a turn that was legitimately admitted, and admits nothing new.** A
   turn is stopped by Stop, by letting the card go, by a withdrawn mandate, or by its own end.

## 3. Restart, and saying it twice

Corrected the day it was written, after an independent review reproduced the fault. The first version
let a repeated `submit` from another turn end the work, on the guess that a different turn id meant the
delivering turn had died. A repeat from the web door, which carries no turn id, ended a piece under the
turn still correcting it, and the agent waiting on it was woken with the first cut. Nothing is
inferred now:

- **The same result said again is not a delivery.** It is refused outside review, moves the delivery
  to no other turn and ends nothing. New evidence from outside any turn is recorded, and the turn that
  delivered the earlier version, if the bus still holds it, stays the one whose end ends the work.
- **A turn the process ended under is taken up again under the same id** (bus.ts, a turn continued in
  place), so its end is the end the delivery waited for.
- **A turn a restart ends for good** (given up, superseded, its agent gone, its work cancelled) has no
  bus event. The turn ledger is where every ending is recorded, and it tells the settle rule.
- A turn resumed under a new id (one with no step record, the older shape) does not end what the old
  one delivered. The card closes by the board's rule for a turn that ended where that applies
  (`closesWithTurn`), and is otherwise left open for its agent. This is the boundary: not exercised
  by a whole-process test yet (INV-3284).

Two more things the first version broke, found the same day:

- The delivery note a chat is owed under a reply (what was not verified, what is asked) was found by
  the move into review or done. A submission that moves no status is now found by the submission.

Later reviews the same day kept finding one more order of events (submitted and then blocked;
submitted and then given to someone else; blocked, submitted and blocked again), each fixed by one
more condition. The conditions are replaced by one definition:

> **What was delivered stays on the record for good. Its standing to end the work when its turn ends
> does not: it stands only until something is said, after it, of where the work stands or whose it is.**

- A status is written after the submission, the same one included: blocked again with a new reason,
  a result sent back, work opened again. Done and dropped end the work themselves.
- The work is given to someone else. The turn that delivered it has lost the task and must not end
  it for its new owner; given back, the old delivery does not stand again.
- A note, a file, a date say nothing of where the work stands, and the delivery stands.

Blocked first and submitted after is the opposite fact, and ends with the turn. And the question
"does this go into review" is asked again as the turn ends: a reviewer named, or a look asked for,
after the submission sends the work into review under its own delivery.

### Work under way stays whose it is

Four reviews each found one fault of the same shape: two readings of the card were equal, and it was
taken that nothing had happened between them. A different turn id was read as a dead turn, an unchanged
status as nothing said, the same assignee as the same assignment. The last of these led to a counter
of how often a card had changed hands, then to carrying that counter through everything a turn
derives, then to handing a running piece of work from one agent to another.

Nobody had asked for that. The assignee was a field of the first board that could be written at any
time; the page has no control for it, no prompt suggests it, and the records of a running installation
held no case of work changing hands while it ran. Agents work in contexts of their own: what passes
between them is a task, its result and its evidence, never an execution. So the write is refused
instead of given a meaning:

- **A card that has a holder keeps it.** The change is refused at the one place every door goes
  through (`update` in task-transition.ts), whatever the card's status: corrected after review, when
  the first version refused it only off `open` and a card moved back to `open` was handed on as if it
  had never been worked. No status says a card was never started, and no new record was added to say
  it. A card nobody holds is taken or assigned as before. To have someone else do the work, the card
  is ended or dropped and they are given one of their own; to have someone look at it, they are given
  a task to look at it.
- The counter is gone, and with it the question of what a derived execution inherits.
- A delivery's standing is still ended on the write that says something after it (`afterWrite`): that
  is about what a person or the agent said of the result, and is unrelated to who holds the card.
- `delivery-pairs-*.sweep.ts` hold three statements against every ordered pair of events at each point
  of a turn, instead of a case per pair: taken work is not gone on with, only a delivery left standing
  ends the work, and work nothing took ends as delivered. The sweep lists what the code allows, not
  what the product needs: it is how the 27 pairs behind INV-3290 were found, and the answer to them
  was to remove the event, not to settle each pair.

### A restart between the end and its telling (INV-3284)

The turn ledger writes a turn's end and then tells the settle rule (`onEnd`). A process that dies between the two left
the end on disk and the task in progress for good: nothing told the settle rule again, and the turn, being ended, was
not resumed. At start the ledger is read for every delivery whose turn has an end recorded (`TurnLedger.endsOf`, in one reading for every live delivery still waiting), and
that end is told then (`settleEndedDeliveries`). A turn with no end on the ledger is recovery's, as before. Proved on a
host process killed at both points (`delivery-restart.sweep.ts`, 16/16).

### Done, and the rest stopped (INV-3294)

A person can count a task done and then stop what its agent is still doing. Both are kept: the task is done, what was
delivered stays and stays readable, an acceptance stands; the request is cancelled and the turn interrupted, and nothing
more is dispatched. The page says "done · the rest was stopped", read from the task and its request as they are. A
person's stop through the mandate ends what runs under the task even when it was already done, and cancels its request.
These are two writes, the stop and then the cancellation: a process that dies between them is put right at start from the
stop on disk (`stopWithdrawn`, run as interrupted turns are resumed and before any of them is), so the work is not taken
up again and the records agree; proved on a host killed at that point, for a task let go and for one already done
(`delivery-restart.sweep.ts`, 16/16). Other start-up work that runs earlier does not resume a turn. The
consistency check allows a done task beside a stopped request; a done task beside an interrupted one stays a contradiction,
because nothing a person said explains it.

## 3a. What the one who asked can read

With nobody between a piece and the work waiting on it, the agent that is woken could not read what the
piece delivered: a task's details are its assignee's, and the wake said only that it finished. A first
attempt put the delivery notes into the wake. It was withdrawn before merge: waiting on a task is not
permission to read it, a clipped note kept the first cut and lost the correction, and a dropped piece's
notes went out too. The question it skipped was why an agent that delegated work could not read the
result of that delegation.

Decided 2026-12-19 (INV-3289). Agents keep their own contexts; what passes between them is a task, its
result and its evidence.

- **The one who asked reads the result, and only they.** `Tasks` `result` answers for a task whose
  requester is the calling agent: the requester the host wrote when the agent created it, never a name
  the model supplies. Waiting on a task grants nothing, nor does knowing its id; a piece of a piece is
  its own requester's. Nothing is recorded to grant the read, so a restart changes nothing.
- **What it returns is one delivery.** For a task that ended as delivered (or waits for its
  reviewer): the newest delivery its holder made, and everything said of it comes from that one move —
  who made it, when, its version, its note and its evidence. Nothing is filled in from an earlier
  submission, and whoever accepted it is not named as having delivered it. Then the files. Not
  the description, which may carry the task's own credentials, nor the other agent's conversation,
  calls or unfinished files. Notes written after the submission are not the result; a revision is a
  new submission. Unfinished work says only that it is, and blocked work says why; work let go is said
  to be let go, and its draft is not handed over.
- **A file is the host's copy.** Asked for by its id (a name is not an id), it is put whole in the
  reader's own box under `received/<task>/<file id>/`, so two files of one name stay two files, where the reader's own tools read it by their own rules for long files: nothing
  is read from the other agent's box.
- **The wake carries no result.** A waiter is told the pieces it waited on finished; the one who asked
  for a piece is also told to read it with `Tasks result`.
- A note is kept to 1,500 characters, as before; a longer one is now said to its writer, who is told to
  put the whole result in a file.

Boundary: whether an agent may still read is whether it can still make a call. An agent removed from
the installation cannot; nothing narrower (a team or scope it has left) is checked here.

## 4. What a person sees

- No "Confirm / Send back" card for work nobody asked to see first; the result is in the reply.
- While an agent is working on a task the panel offers Stop, not "Count it as done". Counting work
  as done over a running turn was a second ending for the same thing.
- Work in review keeps its card and its buttons unchanged.

## 5. Not decided here

Whether review by another agent should be a host mechanism at all, and what replaces the review card
for work that has one today. Both are left to the audit of the seven mechanisms (INV-3281).
