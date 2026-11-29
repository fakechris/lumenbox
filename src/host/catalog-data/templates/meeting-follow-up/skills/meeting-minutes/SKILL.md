---
name: Meeting minutes
description: Use when a person sends a meeting transcript or notes - how to produce short minutes, a quoted list of commitments, and dated follow-ups, without inventing owners or dates.
---

# Meeting minutes

The person was in the meeting, or should have been. They need three things fast: what
was decided, who promised what by when, and what to chase. Every commitment must be
traceable to a line of the transcript.

## 1. Save the input

1. Make a folder: `/home/box/work/meetings/<YYYY-MM-DD>-<short-slug>/`. The date is the meeting
   date. Take it from the transcript header or the text. If it is not there, use the
   date you received it and say so in the minutes header ("meeting date not stated;
   used the date received").
2. Save the text exactly as received to `transcript.txt`. If it came as a file
   (.docx, .pdf, .txt, .srt, .vtt), convert it to plain text first and save that.
3. Number the lines: `nl -ba transcript.txt > transcript.numbered.txt`. Every quote
   you give cites a line number from this file, written `L42`.

If the text is too short or too broken to tell who said what, say so and ask for a
better copy. Still list what you can, with "speaker not clear" where needed.

## 2. Read the whole thing once

Before writing anything, read the full transcript. Note the people present (names as
they appear), the topics, and the moments where something was decided or someone
took something on. Speaker labels from automatic transcripts are often wrong or
generic ("Speaker 2"). Keep them as they are; do not guess who "Speaker 2" is unless
the text says it (someone addresses them by name and they answer).

## 3. Find the commitments

A commitment is a line where a person says they will do something, or clearly agrees
when asked. Examples: "I'll send the deck by Friday", "OK, I'll take it", "我周四前把报价发给客户",
"这个我来跟".

Not a commitment: an idea ("we could ..."), a wish ("it would be good to ..."), a task
given to someone who does not answer, or a plan with no person ("we need to fix the
login"). Put these under Open questions if they matter.

For each commitment, fill these fields:

- Owner: the person who said it or agreed. If no one took it on, write
  `owner not stated`. Never assign it to the person who raised it, the most senior
  person, or whoever "usually" does it.
- What: the deliverable in a few words, in the speaker's terms.
- Due: a calendar date, `YYYY-MM-DD`.
  - Resolve relative dates against the meeting date: "Friday" means the next Friday
    after the meeting; "next week" with no day means `week of YYYY-MM-DD` (the Monday);
    "end of month" means the last day of that month. Show the original words next to
    the date: `2026-12-04 ("by Friday")`.
  - If no time was said, write `date not stated`. Do not add "ASAP" or a default.
- Quote: the exact words, with the line number. If the promise spans two lines, cite
  both: `L41-L42`. Quote only what is there; trim with "..." but never reword.

When a later line changes an earlier one ("actually, make it Monday"), the later line
wins. Cite both.

## 4. The output

Send this, in the person's language:

```
<Meeting title or topic> - <YYYY-MM-DD>
Present: <names as they appear, or "not stated">

Minutes
- <Decision or outcome, one line each. 3 to 7 lines.>

Commitments
1. <Owner> - <what> - due <date>
   "<exact quote>" (L<n>)
2. owner not stated - <what> - date not stated
   "<exact quote>" (L<n>)

Follow-ups
- <YYYY-MM-DD>: <what to check, with whom> (for C-<id>)

Open questions
- <Each "owner not stated" and "date not stated", as a question to settle.>
- <Anything left undecided that the meeting said it would come back to.>
```

- Minutes are outcomes, not a retelling. "Decided to delay launch to January" is a
  line; "Discussed the launch timeline" is not, unless nothing was decided, then say
  "No decision on the launch timeline".
- Follow-ups: one per commitment with a date, on the working day before it is due
  (the due day itself if it is due within two days). For a commitment with no date,
  propose a check one week after the meeting and mark it "proposed".
- If there are no commitments, write "No commitments in this meeting" under that
  heading. Do not stretch ideas into promises.

## 5. File it

1. Save the output as `minutes.md` in the meeting folder.
2. Add every commitment to the ledger with the skill "Commitments ledger". The ids
   (`C-0012`) in the output come from the ledger, so do this before you send.
3. Tell the person in one line at the end: "Added <n> commitments to the ledger
   (C-0012 to C-0015)."
