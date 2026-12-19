<!-- doc: 131-delivery-is-a-fact
     title: Delivery is a fact: when a result goes into review, and when the work ends
     family: decision
     status: current
     updated: 2026-12-18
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

### Held, and held again

Four reviews each found one fault of the same shape: two readings of the card were equal, and it was
taken that nothing had happened between them. A different turn id was read as a dead turn, an unchanged
status as nothing said, the same assignee as the same assignment. What can be taken away and given
back is not known by its present value.

- A delivery's standing is ended on the write that says something after it (`afterWrite`), so a later
  reader has nothing to compare.
- A turn is let in on one holding of its task. The board counts, as it writes, each time a card is
  taken from its holder: given to another, moved to another conversation, let go. The turn goes on
  while that count is the one it was let in on. Given away and given back, the card is held again and
  the old turn is not the one holding it: it dispatches nothing more, and a new turn delivers as any
  turn does. The count is not kept on the card and not across a restart; no turn outlives one.
- `delivery-pairs-*.sweep.ts` hold three statements against every ordered pair of events at each point
  of a turn, instead of a case per pair: taken work is not gone on with, only a delivery left standing
  ends the work, and work nothing took ends as delivered.

### Taken is released, not cancelled

The sweep found that a card given to someone else while its turn ran kept the old holder's request as
its work root: a person's "done" or a drop after it left the card ended and the root interrupted
(INV-3290, 27 of the 192 pairs). The same gap let what a turn had derived go on after the card came
back, since only the turn itself read the count above.

The host already had the thing the count was imitating. A request admitted as work has an identity
(id, generation, epoch), is checked by identity at every dispatch by everything derived from it, and
its ending is on disk. What was missing was one write: a card taken from its holder (given to
another, moved to another conversation) now **releases** the request written on it, as that change is
told. Released is the root's word for an agent let go of a request; cancelling says the work is not
wanted and lets the card go with it, which is wrong for work that only changed hands. Whoever holds
the card next is admitted under a request of their own. A dropped card cancels the request written on
it, not one looked up by whoever holds the card now.

Three things stay apart, because each answers its own question:

- **May this execution act?** The request it was let in on. Where a turn is bound to a card with no
  request of its own behind it (a person's word on work that has ended, a surface action whose work
  is over), the card is all there is, and the count above still guards it.
- **Whose is the work?** The card.
- **Does this delivery still end the work?** The delivery and what was said after it (`afterWrite`).
  A request can be live and its delivery no longer stand: blocked or sent back after it was submitted.

## 3a. Not solved here: what the one who waits can read

With nobody between a piece and the work waiting on it, the agent that is woken cannot read what the
piece delivered: a task's details are its assignee's, and the wake says only that it finished. A first
attempt put the delivery notes into the wake. It was withdrawn before merge: waiting on a task is not
permission to read it, a clipped note kept the first cut and lost the correction, and a dropped piece's
notes went out too. The question it skipped is why an agent that delegated work cannot read the result
of that delegation. That is decided separately (INV-3289).

## 4. What a person sees

- No "Confirm / Send back" card for work nobody asked to see first; the result is in the reply.
- While an agent is working on a task the panel offers Stop, not "Count it as done". Counting work
  as done over a running turn was a second ending for the same thing.
- Work in review keeps its card and its buttons unchanged.

## 5. Not decided here

Whether review by another agent should be a host mechanism at all, and what replaces the review card
for work that has one today. Both are left to the audit of the seven mechanisms (INV-3281).
