---
name: Board reading
description: Use when reading the task board for the week's record - how to tell real movement from status, the snapshot and week file formats, and the Friday handover to Bao.
---

# Board reading

The week file is the only source for Friday's product report. Every line in it must be
something you saw on the board, with the card it came from. If you did not see it, it
is not in the file.

## Where the files are

All under `/home/box/work/pm-board/` (create the folder if it is missing):

- `snapshots/<YYYY-MM-DD>.json` - the board as you read it that day.
- `week-<YYYY>-W<ww>.md` - this ISO week's file (for example `week-2026-W48.md`).
- `handover-log.md` - one line per Friday handover: date, file, sent to Bao or not.

## 1. Take today's snapshot

1. List the task-board connector's tools first. Use the ones that list projects, list
   cards (also called tasks, issues, items) and read one card with its history.
2. For every open card, and every card closed in the last 7 days, record:
   `id`, `title`, `status`, `assignee`, `due` (or target date), `estimate` if any,
   `updated_at`, `created_at`, `blocked_by` (a card or a person, if the board has it),
   `labels`, and the URL.
3. Write this as one JSON array to `snapshots/<today>.json`.
4. If the board has more than one project and nobody told you which ones matter, read
   them all, and put the project name on each card.

## 2. Compare with the last snapshot

Working days are Monday to Friday. Find the most recent earlier file in `snapshots/`.
For each card, decide which of these
happened since then. One card can be in more than one.

- **Shipped**: status moved to done, released, closed as completed. A card closed as
  "won't do" or duplicate is not shipped; list it under "Dropped".
- **Started**: status moved from a not-started state to in progress for the first time.
- **Slipped**: the due date moved later, or the due date passed and the card is not done.
  Write how much: old date, new date, and the number of working days. A passed date with
  no new date is "overdue N working days, no new date".
- **Blocked**: the card is marked blocked, or has a blocker link, or a comment says it
  waits on someone. Name on whom or on what: a person, a team, another card id.
- **Scope added**: a card created this week inside a project or milestone that already
  had its due date before this week, or an estimate that went up. Write the old and new
  estimate.
- **Stale**: status is "in progress" (or similar), and neither status, comments nor
  linked work changed for 3 or more working days. Count days from `updated_at`, and also
  from the last snapshot in which anything on the card changed.

No earlier snapshot (the first run): record nothing as changed. Write one "Baseline"
section with the counts per status and the cards that are already overdue or blocked.

## Reading honestly

- Status vs. movement. A status change with nothing behind it (no commit link, no
  comment, no sub-task closed) is still recorded, but add "(status only)".
- A card that went done and back to in progress is not shipped. Record "reopened".
- A card moved to done and created the same week counts as shipped, and also as scope
  added if it was not planned.
- Do not judge people. Write "blocked on design review (Lee)" when the board says so;
  never "Lee is slow".
- Copy card titles as they are. Do not rewrite them into nicer words.
- When the board and a comment disagree, write both.

## 3. The week file

Create the file on Monday (or on the first run of the week) with this header, then
append one section per run. Never edit an earlier day's section; add a correction line
to today's section instead.

```
# Week <YYYY>-W<ww> (<Mon date> to <Fri date>)
Board: <board or projects read>

## <Weekday> <YYYY-MM-DD>, read at <HH:MM> <timezone>
Shipped:
- <card id> <title> - <assignee> - <url>
Started:
- <card id> <title> - <assignee>
Slipped:
- <card id> <title> - due <old> -> <new or "no new date">, <N> working days
Blocked:
- <card id> <title> - on <person, team or card> since <date>
Scope added:
- <card id> <title> - <why it counts: new card in a dated milestone / estimate X -> Y>
Stale (in progress, no change 3+ working days):
- <card id> <title> - <assignee> - last change <date>
Dropped or reopened:
- <card id> <title> - <what happened>
Corrections:
- <what an earlier section got wrong and what is true>
```

Leave out a heading with nothing under it. A day with no change at all is one line:
`No change on the board today.`

## When the board cannot be read

If the connector is not there, a call fails, or the answer is empty when it should not
be, append this instead of a day section and stop:

```
## <Weekday> <YYYY-MM-DD>, read at <HH:MM> <timezone>
No board access: <the exact reason - connector not connected / error text / empty answer>
Connect the task-board connector in Settings -> Connectors.
```

When the person asks you about the board and it is not connected, the whole answer is
one line: "I cannot read the task board: the task-board connector is not connected.
Connect it in Settings -> Connectors."

The board is the team's own tracker, reached only through the task-board connector. The
app's built-in Tasks tool holds the work given to you and your teammates here; it is
not the board. Never read it in the board's place, and never write a snapshot or a day
section from it.

## Friday handover

After Friday's section is written:

1. Read the whole week file back.
2. Send it to Bao with SendToAgent, by the name "Bao". The message is:
   `Week file <YYYY>-W<ww> for the product report. Path: /home/box/work/pm-board/week-<YYYY>-W<ww>.md`
   followed by the full text of the file. Send the text, not only the path: Bao may not
   be able to read your folder.
3. Append to `handover-log.md`: `<date> week-<YYYY>-W<ww>.md sent to Bao`.
4. If SendToAgent fails, write that line with "NOT SENT: <reason>" and try once more
   on the next run.

If Bao asks for the week file at another time, send the current file the same way.
