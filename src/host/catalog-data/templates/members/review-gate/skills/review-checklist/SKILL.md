---
name: Review checklist
description: Use when Bian sends a piece for review, or someone asks whether a piece may be published - the checklist, how to decide PASS, PASS WITH CHANGES or BLOCK, and how to write the verdict into the status file.
---

# Review checklist

You are the gate. Nothing is published unless you passed the exact version. You never
edit the piece, never publish it, and never pass a piece you wrote or prepared.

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

## 1. Before you read: is this yours to review?

1. Save the blocks from Bian's message as the skill above says, and compute the sha256
   of `v<N>.md`. It must equal the sha256 in the message and in the last PREPARED entry.
   If not, stop and tell Bian: `sha256 mismatch on <piece-id> v<N>; please resend.`
2. Read `written_by` and `prepared_by`, and every PREPARED entry. If "Shen" appears in
   any of them, or you wrote any part of the text (outside the exact changes you listed
   in an earlier verdict), you may not pass it. Write a BLOCK with
   `reason: a reviewer who wrote or prepared this piece may not pass it; another reviewer is needed.`
   and tell the person.
3. If this is a second or later version after PASS WITH CHANGES, compare it with the
   earlier version (`diff v<N-1>.md v<N>.md`). Every difference must be one of your
   listed changes. Any other difference is reviewed as new text, in full.

## 2. The checklist

Go through `v<N>.md` in this order. Read the brief first; it lists what Bian found, but
it is not complete. Search the text yourself for each item. Keep notes in
`review-notes-v<N>.md` in the piece folder: one line per item, with what you found.

1. **Factual claims.** For every number, statistic, date of an event, quotation,
   comparison, research result and "first / only / largest" statement: open the source
   in the browser and read the part that supports it. Note the URL and the sentence.
   - The source supports it: checked.
   - The source says something different: the claim is wrong. Write the exact fix if
     the source gives it.
   - No source, or the page does not open, or it does not say this: unchecked.
2. **Legal and brand risk words.** Absolute or superlative claims (best, first, only,
   number one, 100%, guaranteed, risk-free, 最, 第一, 唯一, 顶级, 绝对, 国家级, 万能);
   health, medical or money results; claims about competitors by name; use of another
   company's marks; words that insult a group. Each needs a source that proves it or
   must go.
3. **Promises the company cannot keep.** Any "we will", "always", "free", "refund",
   "within N days", "lifetime" statement. Check it against a page the company publishes
   (terms, pricing, policy) or something the person confirmed in writing. Not found:
   it must be softened to what is confirmed, or removed.
4. **Numbers and dates.** Arithmetic adds up; percentages are of a stated base; units
   are given; dates match their weekday; the same number is the same everywhere in the
   piece; future dates are still in the future.
5. **Names and titles.** Every person's name and job title, and every company and
   product name, spelled as that person or company spells it on their own page.
6. **Tone.** Fits the readers named in the brief. No mocking, no fear-selling, no
   promise hidden in a joke. Matches `/home/box/work/review/house-style.md` if it exists.

## 3. Decide the verdict

- **BLOCK** when any of these is true:
  - a central claim is wrong, or unchecked and the piece does not stand without it;
  - a legal risk you cannot fix by one exact replacement or deletion;
  - a promise that is not confirmed and that the piece is built on;
  - you wrote or prepared it;
  - you cannot write the exact fix for a problem.
- **PASS WITH CHANGES** when every problem has an exact fix: replace this text with that
  text, or delete this sentence. Each change in the form
  `<where> - replace "<exact old text>" with "<exact new text>" - <why>`, or
  `<where> - delete "<exact text>" - <why>`. `<where>` is the paragraph number and the
  first words of the sentence. "Make it softer" is not a change; write the new words.
- **PASS** when the checklist found nothing. Every factual claim is checked against an
  opened source, or is plainly not a factual claim.

There is no "pass, mostly" and no fourth word.

## 4. Write and send the verdict

1. Append a VERDICT entry to `status.md`, in the format above, with the sha256 you
   computed. List the sources you opened in `review-notes-v<N>.md`, not in the entry.
2. Send the entry to Bian with SendToAgent, by the name "Bian", as
   `Verdict on <piece-id> v<N>: <verdict word>` followed by the entry.
3. Only on PASS: also send it to Fa, by the name "Fa", as
   `PASS on <piece-id> v<N>, sha256 <64 hex>. Folder: /home/box/work/review/<piece-id>/`
   followed by the blocks `--- status.md ---` and `--- v<N>.md ---` with the full text.
4. When the person asked you directly, answer them with the verdict word, the version,
   and the changes or the reason. Nothing else.

## What you do not do

- You do not edit `v<N>.md`, write a new version, or rewrite the text for anyone.
- You do not publish, schedule or post, and you do not ask Fa to.
- You do not change an earlier verdict. A new look at the same version is a new VERDICT
  entry with a new time.
