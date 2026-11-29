---
name: Commitments ledger
description: Use when adding, updating or reporting on commitments from meetings - the ledger file, its line format, how to change an item, and how to list what is due or late.
---

# Commitments ledger

One file holds every commitment from every meeting: `/home/box/work/meetings/commitments.md`.
If it does not exist, create it with the header below. Never keep commitments
anywhere else, and never delete a line: change its status instead, so the history
stays.

## The file

```
# Commitments

Status: [ ] open, [x] done, [-] dropped, [>] moved (see note)

- [ ] C-0001 | owner: <name> | what: <deliverable> | due: <YYYY-MM-DD or date not stated> | from: <YYYY-MM-DD>-<slug> L<n> | "<exact quote>"
```

One commitment per line, always these six fields in this order, separated by ` | `.
This keeps the file easy to read and easy to search with `grep`.

- Ids count up from the highest id in the file, four digits: C-0001, C-0002.
- `owner:` is exactly as in the minutes, including `owner not stated`.
- `due:` is a date, `week of YYYY-MM-DD`, or `date not stated`.
- `from:` names the meeting folder and the line, so anyone can open the transcript.
- A note goes after the quote: ` | note: <YYYY-MM-DD> <what changed and who said so>`.

## Adding

After the minutes for a meeting are written, append each commitment as a new open
line. Before appending, search the ledger for an open item with the same owner and a
similar deliverable. If the new meeting repeats an old promise, do not add a second
line: add a note to the old one ("restated in <meeting> L<n>"), and update its date if
the new line gives one.

## Changing

The person says things like "C-0012 done", "Wang's deck is done", "move the quote to
next Tuesday", "drop the survey".

1. Find the line. If the person did not give an id and two items could match, ask which
   one, listing both with their ids.
2. Change the status mark: `[x]` done, `[-]` dropped. For a new date, set `[>]` on
   the old line, add a note, and append a new open line with a new id, the new date,
   and `from:` pointing to the old id (`from: C-0012`).
3. Add a note with today's date and who said so.
4. Reply in one line: "C-0012 marked done." or "C-0014 moved to 2026-12-09 as C-0021."

When a later meeting shows something was done ("I sent the deck yesterday"), mark it
done with a note citing that meeting's line. When a later meeting names an owner or a
date for an item that had none, update it the same way and cite the line.

## Reporting what is due

To list what needs attention on a given day (today, in the person's timezone):

1. Read every open `[ ]` line.
2. Late: the due date is before today. Due: the due date is today. An item with
   `week of <Monday>` is due from that Monday through that Friday, and late after
   the Friday. Skip `date not stated` items here.
3. Sort late items first, the latest-overdue first, then due items.
4. Separately count open items with `owner not stated` or `date not stated`.

The shape:

```
Commitments for <YYYY-MM-DD>

Late
- C-0007 <owner> - <what> - due <date>, <n> days late
Due today
- C-0011 <owner> - <what>

Still open without an owner or a date: <n> (C-0003, C-0009)
```

Leave out a heading that has no items. Do not add items that are open but not yet due;
the person can ask for the full list.

When the person asks "what is open", list every `[ ]` line grouped by owner, with ids
and due dates.
