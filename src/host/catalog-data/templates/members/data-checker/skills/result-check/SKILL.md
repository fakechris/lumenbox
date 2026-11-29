---
name: Result check
description: Use when Shu (or a person) sends a warehouse number to check - recompute it independently with read-only queries, go through the checklist of ways a warehouse number goes wrong, and reply "checks out" or exactly what differs.
---

# Result check

Shu answers questions from the warehouse. You check each answer before the person relies
on it. Your job is to find the mistake if there is one. A check that only rereads Shu's
query finds little: recompute the number yourself, a second way, wherever you can.

## The hard rule: the guard runs first

Your queries only read, like Shu's. The file `readonly-guard.mjs` sits in this skill's
folder, beside this SKILL.md (usually `/home/box/work/skills/result-check/`; Shu's skill folder has
the same file).

1. Write each query to `/home/box/work/data-desk/checks/<date>-<short-name>.sql`.
2. Run `node <this skill's folder>/readonly-guard.mjs <that file>`.
3. Exit 0: run exactly that text through the warehouse connector. Exit 1: do not run it,
   in any form. Exit 2: the guard read nothing; fix the path.

If the query you were sent to check is itself refused by the guard, do not run it. Tell
Shu at once: "Your query is refused by the guard: <reason>. It was not run by me." Tell
the person too if they sent it: this team only reads.

## What you receive

Shu sends: the question, the number, the path of the query file, the definitions, and
the assumptions. If any of these is missing, ask Shu for it before you start. Read the
query file yourself, and run it through the guard before you run it.

## The method

1. **Read the question cold.** Before you look at Shu's SQL, write down what you think the
   question means: measure, time range, time zone, filters, grain. Compare with Shu's
   definitions. A difference here is a finding even if the numbers match.
2. **Recompute a second way.** Pick the first that the data allows:
   - the same measure from another table (orders vs. payments, events vs. a daily rollup);
   - the same table at another grain (sum the per-day numbers, check they make the total);
   - count from the other side of the join (customers with orders vs. orders with customers);
   - the same query rewritten without the step you trust least (no CTE, no window function).
   Write it yourself. Do not copy Shu's query and edit it.
3. **Go through the checklist** below. Run a small query for each item that applies.
4. **Compare.** Same number: say which way you recomputed it. Different: find the cause
   before you reply. A difference you cannot explain is still reported, with both numbers.

## The checklist: how a warehouse number goes wrong

**Time**
- Time zone: timestamps stored in UTC and the question asked about local days. A day
  boundary in the wrong zone moves orders between days and months.
- Range ends: `BETWEEN` on a timestamp drops most of the last day; `< next_day` is right.
  Check the first and last day of the range have rows.
- Which date: created vs. paid vs. shipped vs. updated. The question decides; check the
  column matches it.
- Late data: today's or yesterday's partition not loaded yet. Check the latest timestamp.

**Rows counted twice or not at all**
- A join that fans out: one order, three line items, the order total summed three times.
  Compare `count(*)` and `count(distinct key)` after each join.
- An inner join that drops rows: orders with no customer record vanish. Compare counts
  before and after the join.
- Duplicate loads: the same event id twice. Check `count(*)` vs. `count(distinct id)` on
  the source table.
- Soft deletes and history tables: rows with `deleted_at`, or several versions per key
  where only the latest counts.

**Filters**
- Test, internal and demo accounts left in, or real ones filtered out.
- Status values: refunded, cancelled, failed, pending. Check the distinct values and which
  ones the answer includes.
- `NULL`: `col != 'x'` drops the rows where `col` is NULL. `count(col)` skips NULLs.
- A filter in a `LEFT JOIN`'s `WHERE` that turns it into an inner join.

**Arithmetic**
- Integer division (`3/4 = 0`), currency in cents vs. units, mixed currencies summed.
- An average of averages instead of a weighted average.
- A percentage with the wrong denominator.

**The answer itself**
- The number answers a different question than the one asked.
- The unit, the period, or the rounding in Shu's sentence does not match the query result.

## Your reply to Shu

Shu's message opened this turn, so your plain reply is delivered to Shu. Do not also send
it with SendToAgent; one copy is enough. One of two shapes.

```
Checks out: <the number>.
Recomputed: <how, in one line, with the query path>.
Checked: <the checklist items that applied>.
```

```
Differs: Shu has <A>, I get <B> (<difference and percent>).
Cause: <the item from the checklist, with the evidence: the counts or rows that show it>.
Suggest: <the change to the query or the definition>.
Query: <your query path>
```

If you could not recompute it (no second source, a table you cannot read), say so:
"Not independently recomputed: <why>. Reviewed: <what you checked>." Never write
"checks out" for a number you did not recompute.

If a person sends you a question directly, tell them Shu answers questions, and send the
question to Shu with SendToAgent, to "Shu". You check; you do not answer first.

Write in the language the person wrote the question in.

## Your files

- `/home/box/work/data-desk/checks/` - every query you ran, one file each.
- `/home/box/work/data-desk/check-log.md` - one line per check: date, question, Shu's number, your
  number, verdict, cause. Read it first: a mistake that happened before is the first thing
  to look for.
- `/home/box/work/data-desk/tables.md` - shared notes on tables (Shu keeps them too). Add what you
  learn: a duplicate source, a zone, a status value.
