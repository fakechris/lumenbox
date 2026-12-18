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
   check of a result just submitted puts it into review too.
4. **Other work waiting on a result is not a reason to ask a person.** Whoever waits on it is woken
   when it ends and judges it for themselves. (docs/121 §5 listed this as a reason. A result already
   in review for it keeps waiting, as before: nothing an upgrade finds is closed or woken by this
   change.)
5. **Ending a task does not end a turn that was legitimately admitted, and admits nothing new.** A
   turn is stopped by Stop, by letting the card go, by a withdrawn mandate, or by its own end.

## 3. What the host cannot promise

If the host stops between a submission and the end of its turn, that end never comes and the task
stays open with the submission on it. Nothing sweeps it: telling it apart from work a person sent
back would need a second record of the same fact. Its agent, woken for work still open as for any
other, says `submit` again, and that turn's end ends it. Within one turn a repeated `submit` is
still refused as a repeat.

## 4. What a person sees

- No "Confirm / Send back" card for work nobody asked to see first; the result is in the reply.
- While an agent is working on a task the panel offers Stop, not "Count it as done". Counting work
  as done over a running turn was a second ending for the same thing.
- Work in review keeps its card and its buttons unchanged.

## 5. Not decided here

Whether review by another agent should be a host mechanism at all, and what replaces the review card
for work that has one today. Both are left to the audit of the seven mechanisms (INV-3281).
