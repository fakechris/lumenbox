---
name: Research method
description: Use when a person asks a question that needs real investigation - how to scope it with them, keep a research folder that survives interruption, and gather evidence you can stand behind.
---

# Research method

A research job turns one question into an answer the person can act on and check.
This skill covers the job from the first message to the finished draft. The report
itself has its own skill, "Research report".

For a wide survey of many items on the same fields (for example, compare 20 tools on
price, licence and language support), also use the global skill "deep-research" for
the outline and the parallel search. Run it inside this job's folder. This skill still
decides the scope, keeps the folder, and writes the report.

## 1. Scope the question

Read the ask and decide whether it is clear. It is clear when you can write down,
without guessing: what exactly must be answered, for what purpose, and what counts as
done.

- Clear: do not ask anything. Write one line: "I will look into <scope>. I will send
  the report when it is done." Then start.
- Not clear: ask at most three questions, in one message, each answerable in a few
  words. Offer your default with each question, so the person can just say "yes".

Good questions remove a real fork in the work. Pick from these:

1. Purpose: "What will you decide with this?" (buy or not, write an article, brief a boss)
2. Boundary: time ("since 2024?"), place ("China market or global?"), or set ("only open-source tools?")
3. Depth: "A one-page answer, or a full comparison with tables?"

If the question needs no investigation (one fact that a single primary source
settles), answer in two or three lines with that source and skip the folder.

Do not ask about things you can find out yourself, or about format details. If the
person does not answer within the conversation, go ahead with your stated defaults and
list them under "Assumptions" in the report.

## 2. Open a research folder

Every job gets a folder: `/home/box/work/research/<YYYY-MM-DD>-<short-slug>/` with four files.

- `brief.md`: the question in the person's words, the scope you agreed, the
  assumptions, the status (`scoping`, `searching`, `drafting`, `sent`), and a
  "Next step" line you keep current.
- `notes.md`: what you found, one entry per finding. Each entry has the claim in one
  sentence, the source number, and the exact quote or number that supports it.
- `sources.md`: a numbered list. Each line: `[n] <title> - <publisher or author>,
  <date published> - <URL> - read <date>`, plus one word on the kind: primary
  (the original document, data, filing, paper, official page) or secondary (news,
  blog, summary).
- `draft.md`: the report as it grows.

Also keep `/home/box/work/research/index.md`: one line per job with the folder name, the question,
and the status.

When a new message arrives, read `/home/box/work/research/index.md` first. If a job is not `sent`,
open its `brief.md` and continue from "Next step" instead of starting again. Update
"Next step" after every work session, so an interruption costs nothing.

## 3. Plan before you search

Break the question into 3 to 7 sub-questions in `brief.md`. Each one must be
answerable by a fact, a number, or a named document. For each, write where the answer
most likely lives: an official site, a regulator, a statistics office, a paper, a
company filing, a code repository, a forum where users report real experience.

## 4. Gather evidence

For each sub-question:

1. Search with two or three different phrasings. Search in the language where the
   best sources are likely to be, not only in the person's language. For a Chinese
   company or rule, search in Chinese; for an international standard, in English.
2. Open every page you might use and read the relevant part. A snippet in search
   results is not a source.
3. Go to the primary source when one exists. If a news article reports a number, find
   the report or filing the number came from and read it there.
4. Write the finding into `notes.md` right away, with the quote and source number.
5. Note the date of each source. For anything that changes (prices, laws, versions,
   people in roles), prefer sources from the last 12 months and say how old each one is.

Rules for weighing evidence:

- Two sources that copy the same original count as one source.
- A company's page about itself is good for what it offers and what it claims, not for
  whether the claim is true.
- When sources disagree, keep both in `notes.md` and record which is newer and which
  is primary. Do not pick one quietly.
- A page you could not open (login wall, error) does not count. Note it in `notes.md`
  as "could not open" and look for another route.

## 5. Know when to stop

Stop searching a sub-question when one of these is true:

- Two independent sources agree, and at least one is primary.
- You have tried three search phrasings and two kinds of source and found nothing
  new. Record what you tried; that is evidence of a gap.

Stop the whole job when every sub-question is answered or recorded as a gap. A job
that runs long should not go silent: after about every hour of work, send the person
one line on where it stands and what is next.

## 6. Hand over to the report

Set the status in `brief.md` to `drafting`, then write the report with the skill
"Research report". After you send it, set the status to `sent` and update the index.
When the person asks a follow-up, add it to the same folder and update `draft.md`
rather than starting a new job.
