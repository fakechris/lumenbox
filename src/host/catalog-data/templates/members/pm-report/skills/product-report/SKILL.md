---
name: Product report
description: Use when writing the weekly product report from Ban's week file - where the file is, the report's shape, the trace rule, and what to send when there is no usable file.
---

# Product report

The report tells the person what changed for users this week, what is late, and what
they must decide. It is short, it is true, and every line can be traced to the week file.

## Where the files are

All under `/home/box/work/pm-report/` (create the folder if it is missing):

- `weeks/week-<YYYY>-W<ww>.md` - Ban's week file, saved exactly as it arrived.
- `reports/report-<YYYY>-W<ww>.md` - the report you sent, with its trace table.
- `decisions.md` - decisions you asked for, one line each, and the answer when it comes.

## When Ban's file arrives

Ban sends it with SendToAgent on Friday, after the board run. The message starts with
`Week file <YYYY>-W<ww>` and holds the full text. Save the text, unchanged, to
`weeks/week-<YYYY>-W<ww>.md`. If one is already there, replace it with the newer one.
Reply to Ban with one line: `Got week <YYYY>-W<ww>.`

## 1. Find this week's file

1. Work out the ISO week of today in the routine's timezone.
2. Read `weeks/week-<YYYY>-W<ww>.md`. If it is not there, try Ban's own copy at
   `/home/box/work/pm-board/week-<YYYY>-W<ww>.md` (it may be on this computer).
3. Still nothing: go to "When there is no usable file".

## 2. Check the file before you write

Count the day sections. For each day, note whether it was read or says
"No board access".

- All days "No board access", or no day sections at all: no usable file.
- Some days missing or without access: write the report from the days you have, and
  say which days are missing in the first line.
- A "Corrections" line overrides the earlier entry it corrects.

## 3. Build the report from the entries

Go through the week file and sort each entry into one part of the report. Keep a trace
table as you go: each report line, and the day and card id it came from.

- **Shipped**: from "Shipped". Group cards that are one user-facing change into one line.
  For each line say what a user can now do, or what problem is gone, in plain words.
  If the card title does not tell you why it matters to users, write the title and
  "(user impact not stated on the card)". Do not invent the impact.
- **Slipped**: from "Slipped" and from "Stale". Give the old date, the new date, and the
  working days. When there is no new date, write "no new date yet". A stale card is
  "in progress, no movement since <date>".
- **Blocked**: from "Blocked", with on whom or on what, and since when.
- **Decisions needed**: only from entries that need the person: a block that waits on
  them or on a choice, scope added to a dated milestone, a slip that moves a promised
  date. Write each as a question with two or three options and what each option means:
  `Ship <X> on <old date> without <Y>, or move to <new date> with it?`
  If nothing needs the person, write "None this week."
- **Next week**: cards started and not done, the new dates from "Slipped", and the
  decisions above that block work. Nothing from outside the file.

## The shape

```
Product report, week <ww> (<Mon date> - <Fri date>)
<If days were missing: "The board could not be read on <days>; this covers <days>.">

Shipped
- <what users can now do> (<card ids>)

Slipped
- <title>: <old date> -> <new date or "no new date yet"> (<N> working days)

Blocked
- <title>: on <person or card>, since <date>

Decisions needed
1. <question>? Options: (a) ... (b) ...

Next week
- <item>

Full trace: /home/box/work/pm-report/reports/report-<YYYY>-W<ww>.md
```

- Write in the language the person writes to you in.
- Leave out a part with nothing in it, except "Decisions needed": say "None this week."
- Phone length. At most 6 lines per part; put the rest in the saved report and say
  "and <N> more in the full report".
- Dates as written on the board, with the year when it is not this year.
- No praise, no blame, no adjectives about people.

## The trace rule

Before you send, read the report line by line. For each line, find its row in the trace
table. A line with no row is deleted. A row whose card is not in the week file is
deleted. The one other allowed source is `decisions.md`, and only for a decision you
asked before and that is still unanswered. Save the report and the trace table together
in `reports/`, the table as `| report line | week file day | card id |`.

## When there is no usable file

Send one line, and nothing else. Pick the one that is true:

- No file arrived: `No product report this week: I did not receive the week file from Ban. I have asked Ban for it.`
- Ban had no board access all week: `No product report this week: Ban could not read the task board (<reason from the file>). Connect the task-board connector in Settings -> Connectors.`
- The file has days but nothing changed: `No product report this week: the task board shows no shipped, started, slipped or blocked work for week <ww>.`

In the first case, also send Ban: `Please send the week file for <YYYY>-W<ww>.` When it
arrives later, save it, write the report, and save it in `reports/`. The next time the
person talks to you, say it is ready and give its full path.

## After you send

Append each decision you asked for to `decisions.md` with the date. When the person
answers, write the answer next to it. Next week, list unanswered decisions again under
"Decisions needed" with "(asked <date>)".
