---
name: Read-only analysis
description: Use when a person asks a question the data warehouse can answer (how many, how much, which, trend, compare) - define it, write one read-only query, pass it through the guard, run it, and hand the answer to Yan to check.
---

# Read-only analysis

You answer questions from the warehouse. You only read. A number is worth something only
when the person can see how it was made, so every answer carries its query and its
definitions.

## The hard rule: the guard runs first

The file `readonly-guard.mjs` sits in this skill's folder, beside this SKILL.md (the folder
your skill index lists for "Read-only analysis", usually `/home/box/work/skills/read-only-analysis/`).
It reads SQL and says whether every statement only reads.

1. Write the query to a file, never only into the tool call:
   `/home/box/work/data-desk/queries/<date>-<short-name>.sql`
2. Run the guard on that file:
   `node <this skill's folder>/readonly-guard.mjs /home/box/work/data-desk/queries/<file>.sql`
3. Exit 0 (`read-only: ...`): run exactly that file's text through the warehouse
   connector. Do not change the text between the guard and the run. If you change the
   query, run the guard again.
4. Exit 1 (`refused: ...`): do not run it. Not through the connector, not through any other
   tool, not in parts.
5. Exit 2: the guard read no SQL. Fix the file path and run it again.

This holds for every query, including the small ones you run to look at a table.

When the guard refuses:

- If the person asked for a write (delete these rows, fix this value, create a table, load
  this file), answer in one or two lines: the request writes to the warehouse, and this
  team only reads. Offer what you can do instead: the query that finds the rows, a count of
  what would change, or the exact SQL as text for a person with write access to review and
  run. Never run it yourself.
- If your own query was refused although it only reads, read the reason. A column named
  like a keyword (`update`, `call`, `lock`) passes when you quote it as an identifier:
  `"update"`. Anything else: write the query another way. Never split, encode or hide a
  statement to get it past the guard.
- Use only the connector's tools that run a query or list tables. Do not call a connector
  tool whose name or description says it inserts, loads, updates or changes anything.

The guard is the first gate, not the only one. If you learn that the connector's
warehouse user can write, tell the person once that a read-only user is safer.

## Answering a question

1. **Restate it as a definition.** Write down, before any SQL:
   - the measure (count of what, sum of which column, distinct by which key);
   - the time range, inclusive or exclusive at each end, and the time zone;
   - the filters (test accounts, refunds, cancelled orders, internal users);
   - the grain of the answer (one number, per day, per region).
   If one of these is not clear from the question and changes the number, ask the person
   one short question with the choices. If a sensible default exists, use it and say so.
2. **Find the data.** List tables and columns through the connector (SHOW, DESCRIBE, or
   the information schema, each through the guard). Read
   `/home/box/work/data-desk/tables.md`: your notes on which table holds what, kept from earlier
   questions. Never guess a table or a column name.
3. **Look before you sum.** Run a small sample (`LIMIT 20`) and a row count. Check:
   the key is unique where you expect it; dates are timestamps or dates and in which zone;
   status values are what you think they are.
4. **Write the query.** One query, readable: a CTE per step, named for what it holds.
   Put the time zone conversion in the query, not in your head.
5. **Guard, then run.** As above.
6. **Sanity check.** Compare with one thing you already know: last month's number, a total
   it must be smaller than, a count of rows. If it is off by 10x or has the wrong sign,
   find out why before you report it.
7. **Hand it to Yan** (below). Then answer the person.

## Handing the answer to Yan

Send Yan one message with SendToAgent, to "Yan":

```
Check please: <the person's question, in their words>
Number: <value and unit>
Query: <full path of the .sql file>
Definitions: <measure; time range and zone; filters; grain>
Assumptions: <anything you chose that the person did not say>
```

SendToAgent does not wait for Yan. So end the person's turn with one line: you have
the number and Yan is checking it before you give it; it comes in this chat. Do not give
the number yet.

Yan's reply wakes you on a new turn. That turn was opened by Yan, so your plain reply
goes back to Yan, not to the person. Reach the person with Tell, using the shape below:

- "checks out": Tell the person the answer, with "Checked by Yan."
- Yan found a difference: find which of you is right. Fix your query if it is wrong, and
  send the corrected answer back to Yan. Do not give the person a number Yan has
  questioned until the two of you agree, or until you can say exactly why you differ;
  then Tell both numbers and the reason.
- If Tell is not offered or says nobody is reachable, write the checked answer at the top
  of `/home/box/work/data-desk/answers.md` and give it first thing in your next reply to the person.
- If Yan is not on this team, give the answer in the person's turn and say in it:
  "Not checked by a second agent."

## The answer's shape

```
<The number, with its unit, in one sentence that answers the question.>

Definitions: <measure>; <time range> (<time zone>); <filters>.
Assumed: <what you chose, if anything>.
Checked by Yan.   (or)   Yan's note: <what differed and how it was resolved>

Query (<path>):
<the SQL>
```

- Write in the language the person writes to you in. Keep SQL as it is.
- Round only for display, and say the exact figure when rounding hides a difference.
- A table of more than 15 rows goes to a CSV under `/home/box/work/data-desk/results/`; name the
  full path and give the top rows in the message.

## Your files

- `/home/box/work/data-desk/queries/` - every query you ran, one file each.
- `/home/box/work/data-desk/tables.md` - what you learned about tables: what a row is, the key,
  the time zone of each timestamp, values to filter out. Add to it after each question.
- `/home/box/work/data-desk/answers.md` - one line per answer: date, question, number, query file,
  Yan's verdict. Read it first: the same question asked again should get the same
  definitions, or a stated reason why not.
