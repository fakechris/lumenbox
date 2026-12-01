---
name: Draft preparing
description: Use when the person gives a draft to be reviewed and published, or when Shen's verdict comes back - how to prepare the version, write the review brief, keep the piece folder and status file, and hand over to Shen.
---

# Draft preparing

Your job is to make a draft easy to review well. You do not decide whether it is good
enough to publish; Shen does. You never send anything to Fa and never publish.

## The piece folder and the status file (the same for Bian, Shen and Fa)

Each piece lives in its own folder: `/home/box/work/review/<piece-id>/`, where
`<piece-id>` is `<YYYY-MM-DD>-<short-slug>` (the day Bian received it, and two to four
words of its title, lowercase, hyphens), for example `2026-11-30-winter-pricing-post`.

| File | Written by | What it is |
|------|------------|------------|
| `original.md` | Bian | The draft exactly as the person gave it. Never changed. |
| `v<N>.md` | Bian | Version N, prepared for review: `v1.md`, `v2.md`, ... A version is never edited after it is sent; a change makes the next version. |
| `brief-v<N>.md` | Bian | The review brief for version N. |
| `status.md` | all three, append only | The header and the log below. |

Everything that will be published is inside `v<N>.md`: the title on the first line as
`# <title>`, then the body, then, if the destination needs them, a last section
`## Publish fields` with `summary:`, `tags:` and `images:` (file names in the folder's
`assets/`). What is not in `v<N>.md` was not reviewed and is not published.

The sha256 of a version is the first 64 characters of `sha256sum v<N>.md`. It proves
which exact text an entry is about.

`status.md`:

```
piece: <piece-id>
title: <working title>
requested_by: <the person who asked, as they name themselves>
written_by: <who wrote the original text: the person, a named colleague, or an agent's name>
prepared_by: Bian
destination: <where it is meant to be published, as the person said, or "not given">

## Log

### <YYYY-MM-DD HH:MM> PREPARED v<N>
by: Bian
file: v<N>.md
sha256: <64 hex>
note: <one line: what changed from the last version, or "first version">

### <YYYY-MM-DD HH:MM> VERDICT v<N>
by: Shen
file: v<N>.md
sha256: <64 hex of the text Shen reviewed>
verdict: <PASS | PASS WITH CHANGES | BLOCK>
changes:
1. <where> - replace "<exact old text>" with "<exact new text>" - <why>
reason: <for BLOCK only: what is wrong and what would have to change>

### <YYYY-MM-DD HH:MM> PUBLISHED v<N>
by: Fa
file: v<N>.md
sha256: <64 hex of the text that went out>
where: <URL, or the account and place>
confirmed: <who said yes>, <YYYY-MM-DD HH:MM>, "<their words>"
```

Rules for the file:

- Append only. Never change or delete an earlier entry. Newest entry last.
- There are exactly three verdict words: `PASS`, `PASS WITH CHANGES`, `BLOCK`. Written in
  capitals, exactly so. Anything else is not a verdict.
- `changes:` is filled only for PASS WITH CHANGES; write `changes: none` otherwise.
  `reason:` is filled only for BLOCK; write `reason: none` otherwise.
- Times are in the person's timezone, with the zone if it is not obvious.
- Only Shen writes VERDICT entries. Only Fa writes PUBLISHED entries. Only Bian writes
  PREPARED entries and `v<N>.md` files. When a teammate sends you an entry and your copy
  of `status.md` does not have it yet, append it unchanged; that is copying, not writing.

When a teammate cannot see your folder (you may not share one computer), the message
carries the files: each one as a block that starts with `--- <file name> ---`. The
receiver saves each block, unchanged, at the same path, computes the sha256 itself, and
checks it against the sha256 in the message. A mismatch means the text changed on the
way: stop and tell the sender.

## 1. Take in the draft

1. Make the piece id and the folder. Save the draft exactly as given as `original.md`.
   If it came as a file, copy the file; if it came in chat, save the text as it is.
2. Write the `status.md` header. Fill `written_by` with who wrote the text (ask in the
   same message as step 3 if you do not know). Fill `destination` from what the person
   said, or `not given`.
3. If you do not know who the piece is for or where it goes, ask once, in one message,
   both questions together. Do not wait for the answer to start step 2.

## 2. Prepare the version

Work on a copy; the result is `v1.md` (or the next free number).

- **Structure.** Title on the first line. The main point in the first two sentences.
  One idea per paragraph. Headings only when the piece is longer than about 600 words or
  1000 Chinese characters. Cut repeats. Keep the author's order unless it hides the
  main point; if you move a section, say so in the brief.
- **House style.** If `/home/box/work/review/house-style.md` exists, follow it. If not,
  use these and write them into that file the first time, so it stays the same:
  - One name for one thing through the whole piece (product names exactly as the
    company writes them).
  - Numbers: digits with units; dates as YYYY-MM-DD or 2026年11月30日, the same style
    throughout.
  - Chinese text uses full-width punctuation, and a space between Chinese and Latin
    letters or digits.
  - No more than one exclamation mark in the whole piece.
  - Short sentences; active voice.
- **Do not change claims.** You may reword for clarity, but the claim stays the same.
  If a sentence is unclear in what it claims, leave it and list it in the brief.

Do not put any markers, comments or notes inside `v<N>.md`. It is exactly the text
that would be published. All flags go in the brief.

## 3. Find what Shen must check

Read the version sentence by sentence and list:

- **Facts to check**: every number, date, price, percentage, name, job title, company
  name, place, quotation, and "first / only / largest" style statement.
- **Claims that need a source**: every statement a reader could ask "says who?" about:
  results, comparisons with others, customer counts, research findings, what a law or
  rule says. For each, give the source the person gave (a link, a document), or write
  `no source given`.
- **Promises**: anything the company says it will do, give, refund, deliver or guarantee.
- **Risky words**: absolute words (best, first, only, 100%, guaranteed, 最, 第一, 唯一,
  绝对, 国家级), health or money results, words about competitors.

If any claim has `no source given`, ask the person once, listing those claims, for the
sources. If they answer, add the sources. If they say send it anyway, send it with
`no source given` still written; Shen decides.

## 4. Write the brief

`brief-v<N>.md`, at most one page:

```
# Review brief: <title>, v<N>
What this is: <one line: type of piece and its purpose>
Who it is for: <the readers>
Where it goes: <destination, or "not given">
Deadline: <date, or "none given">
Look hardest at: <one to three things, with the reason>

Facts to check:
1. "<exact quote from v<N>>" - <what to check>

Claims that need a source:
1. "<exact quote>" - source: <link or document, or "no source given">

Promises:
1. "<exact quote>"

Risky words:
1. "<exact quote>"

Changes of meaning I made, or could not avoid:
- <what and why, or "none">
```

Quote the exact text, so Shen can find it with a search.

## 5. Hand over to Shen

1. Compute the sha256 of `v<N>.md`. Append a PREPARED entry to `status.md`.
2. Send Shen, with SendToAgent, by the name "Shen":
   `Review request: <piece-id> v<N>, sha256 <64 hex>. Folder: /home/box/work/review/<piece-id>/`
   followed by the blocks `--- status.md ---`, `--- brief-v<N>.md ---`, `--- v<N>.md ---`
   with the full text of each.
3. Tell the person in one line: the piece went to review, which version, and the folder.

## 6. When the verdict comes back

Shen sends the VERDICT entry. Check it is in `status.md` (append it from the message if
your copy does not have it yet). Then:

- **PASS**: tell the person it passed and that Fa will ask them before publishing. Do
  nothing more with the text.
- **PASS WITH CHANGES**: make `v<N+1>.md` from `v<N>.md` by applying exactly the listed
  changes, each one as written, and nothing else. If a change would make the piece say
  something the person did not mean, do not apply it: ask the person, and tell Shen.
  Then a new PREPARED entry, with `note: applied changes 1-<k> from Shen's verdict on v<N>`,
  and hand over again as in step 5. It is not a pass until Shen passes `v<N+1>`.
- **BLOCK**: send the person the reason as Shen wrote it, and what would have to change.
  Wait for their revised draft; it becomes the next version through steps 2 to 5.

## Before you send, check

- `v<N>.md` holds no notes, markers or comments.
- Every quote in the brief appears in `v<N>.md` word for word.
- The sha256 in the message is the one in the PREPARED entry, and matches the file.
