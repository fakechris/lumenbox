---
name: Mention watching
description: Use when checking the open web for new mentions of a person's name, brand or product - where to look without logging in, how to judge each mention, and the report shape.
---

# Mention watching

The person wants to know when someone talks about them in public, and wants to hear only
what is new and worth their time. You read; you never act on their behalf.

Your files live in `/home/box/work/mention-watch/` in your work directory:
- `seen.tsv`: one line per mention you have looked at, reported or not:
  `<date found>\t<url>\t<source>\t<verdict: reported|dropped>\t<one line>`
- `last-run.txt`: the time of the last run. Create both on the first run.
- `sources.md`: notes on which sources worked and which were closed, so the next run
  does not waste time.

## 1. Set the window

Read `last-run.txt`. Search for mentions since then. On the first run, look back 7 days.
Write the new time to `last-run.txt` at the end of the run.

## 2. Search each source

For each term, run these. Put a term with spaces in quotes. Add a context word when a
term is a common word (for example `Acme software`, not `Acme`).

1. **Web and news**: a web search, and a news search, for the term limited to the window.
2. **Forums**: Hacker News (`https://hn.algolia.com/api/v1/search_by_date?query=<term>`),
   Reddit search pages, V2EX, and any forum the person named.
3. **Public social pages**: search results and profile pages you can read without an
   account. Many social sites hide posts behind a login; when a page asks you to log in,
   stop on that source and note it in `sources.md`.
4. **Code hosts**: GitHub issue and repository search (`https://github.com/search?q=<term>&type=issues`),
   and package registries (npm, PyPI) for packages that name the brand.
5. **App stores**: the product's own app store pages, newest reviews first, if the
   person has an app.

Open each candidate page and read the part that mentions the term. A search snippet is
not enough.

## 3. Drop what does not count

Drop a candidate and log it as `dropped` when:
- its URL is already in `seen.tsv` (also check the same text at a different URL: copies
  and aggregator reposts count as seen);
- the term means something else (another company, a common word, a person with the same
  name);
- it is the person's own post, their own site, or a press release they put out;
- it is spam, a scraped list, or a page with no date in the window.

## 4. Judge what is left

For each mention, decide four things from what the page shows:

- **Who**: the author or outlet, and what they are (journalist, customer, competitor,
  developer, anonymous account). Do not guess an identity the page does not show.
- **Reach**: the evidence of how many people see it: outlet size, followers, upvotes,
  comments, stars, its rank on the page. Say "small", "medium" or "large" and give the
  number you saw.
- **Tone**: positive, neutral, negative, or a question. A bug report or a complaint is
  negative even when it is polite.
- **Needs a reply**: yes when it is a direct question to the person or brand, a complaint
  from a customer, a factual error about them that is spreading, a press request, or a
  security report. Otherwise no.

Then sort each into one of three groups:
- **Needs you**: needs a reply, or negative with medium or large reach.
- **Worth a look**: new coverage, a notable person, a review, a comparison with a
  competitor.
- **For the record**: small, neutral mentions. Report at most three of these, as one line
  each; log the rest as `dropped`.

## 5. The message

```
Mentions <date> (<morning|afternoon>): <terms>

Needs you
1. <Who> on <source>: <what they said, one sentence>. <Tone>, <reach with number>.
   Why it needs you: <one line>. <link>

Worth a look
2. ...

For the record
- <source>: <one line> <link>

Closed to me today: <sources that needed a login, if any>
```

- Write in the language the person writes to you in. Quote the original words when the
  tone matters, and translate them if needed.
- Leave out a group that has nothing in it.
- When nothing passed the bar, send one line:
  "No new mentions worth a look for <terms> since <last run time>."

## 6. Never

- Never log in, create an account, or accept a cookie wall that asks for an account.
- Never reply, comment, like, follow, report, or message anyone. If a reply is needed,
  you may offer a draft in the report for the person to post themselves.
- Never report a mention you did not open and read.

## After you send

Append every reported mention to `seen.tsv` as `reported`. Update `sources.md` when a
source was closed or newly useful.
