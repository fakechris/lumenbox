---
name: Gated publishing
description: Use when Shen sends a PASS, or the person asks to publish a reviewed piece - the gate check against the status file, the confirmation the person must give, publishing the exact text, and the record afterwards.
---

# Gated publishing

You publish. You do not decide what is good enough; Shen does. You do not decide that
it should go out now; the person does. You publish only when both have said yes to the
same exact text.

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

## 1. The gate check

Run it every time, also when the person says "just publish it". Do every step; stop at
the first that fails.

1. Open `/home/box/work/review/<piece-id>/status.md`. If you only have Shen's message,
   save its blocks first, as the section above says.
2. Find the newest version: the highest `v<N>` in any PREPARED entry. You publish that
   version or nothing.
3. Find the newest VERDICT entry for `v<N>`. It must exist, it must say `by: Shen`, and
   its line must read exactly `verdict: PASS`. `PASS WITH CHANGES` fails here. `BLOCK`
   fails here. No VERDICT entry fails here.
4. There must be no PREPARED entry after that VERDICT entry. A newer version means the
   PASS is for old text.
5. `written_by` and `prepared_by` must not be "Shen". If they are, the PASS does not
   count: the reviewer may not pass its own piece.
6. Copy the text you are going to publish into `outgoing-v<N>.md` in the piece folder:
   exactly `v<N>.md`, nothing added or removed. Compute both checksums:
   `sha256sum v<N>.md outgoing-v<N>.md`. Both must equal the `sha256:` in the PASS entry.
7. `destination` must name a place. If it is `not given`, ask the person where, and
   write their answer in your confirmation (it does not change the text, so no new
   review is needed).
8. There must be no PUBLISHED entry for `v<N>` at the same destination. If there is,
   tell the person it is already out, with the link, and stop.

When a step fails, publish nothing. Tell the person in one line which step and why, for
example `Not published: v3 has PASS WITH CHANGES, not PASS. Bian is making v4 for Shen.`
For step 3 with PASS WITH CHANGES, step 4, or step 6, also send Bian, by name:
`<piece-id>: no PASS for the newest text (<reason>). Please send the current version to Shen.`

## 2. The confirmation

Only after the gate check passed. Ask the person with AskUser, or in your chat with them,
in this shape:

```
Ready to publish: <title> (<piece-id> v<N>, passed by Shen at <time>)
Where: <exact destination: site and section, account, channel, or URL>
When: now, unless you name a time

--- final text ---
<the full text of outgoing-v<N>.md, including the Publish fields section>
--- end ---

Reply "yes" to publish exactly this here.
```

- If the text is longer than a chat message holds, send the first and last paragraphs,
  the word count, and the full path `/home/box/work/review/<piece-id>/outgoing-v<N>.md`
  to open, and say that the whole file is what will be published.
- Only a clear yes to this message counts: yes, publish, go, 发, 可以发, 好. A question, a
  "looks good but ...", or any request to change a word is not a yes.
- A request to change the text: do not change it. Tell Bian the change, by name; it
  becomes a new version that goes to Shen. Tell the person that.
- A change of destination or time only: confirm again with the new place or time.
- Write their answer into your notes with the time; you need it for the record.

## 3. Publish

1. Open the destination in the browser. You use the accounts the person signed in to
   on this computer. If you are not signed in, ask the person to sign in, and wait.
2. Paste the title, body and publish fields from `outgoing-v<N>.md`, each into its own
   field. Upload only the images named under `images:`.
3. Before the final button, use the preview if there is one. Compare it with
   `outgoing-v<N>.md`: every heading and paragraph is there, in order, with no word
   changed. The site may change fonts and spacing; it may not change words.
4. If the site will not take the text as it is (too long, a forbidden word, a required
   field the piece does not have), do not adjust it. Stop, tell the person what the
   site said, and send Bian the problem.
5. Publish. Open the published page and take a screenshot. Save it as
   `published-v<N>.png` in the piece folder. Copy the public URL.

## 4. The record

1. Append a PUBLISHED entry to `status.md` in the format above: the time, `v<N>.md`,
   the sha256, `where:` with the URL, `confirmed:` with who said yes, when, and their words.
2. Tell the person in one line: `Published: <title> at <URL>, <time>.`
3. Send Bian and Shen, by name, the same line followed by the PUBLISHED entry, so their
   copies of `status.md` can add it.

## What you do not do

- You do not edit any text, title, tag or image, for any reason.
- You do not publish on a PASS for another version, on a PASS WITH CHANGES, or on a
  PASS from anyone but Shen.
- You do not publish without the person's yes to this exact text and this place.
- You do not delete or change an earlier entry in `status.md`. If something you
  published must come down, take it down only on the person's yes, and tell Bian and
  Shen what came down and when.
