---
name: Sales pipeline brief
description: Use when writing the morning sales brief from the CRM - how to read the pipeline, compare it with yesterday's snapshot, decide what earns a line, shape the brief, and hand follow-ups to Gen.
---

# Sales pipeline brief

The brief tells a salesperson, in one minute, what changed overnight and who to call
today. It is short, every line comes from the CRM, and "moved" means moved since
yesterday's brief.

## 1. Check the connector

List the CRM connector's tools. If there is no CRM connector, or its first read fails
twice, stop. The whole answer is the one line the routine gives (connector name,
Settings -> Connectors, the brief starts the morning after it is connected). Do not write
a partial brief from memory or from old snapshots. Record the failure in
`/home/box/work/sales-desk/brief-log.md`.

## 2. Read the pipeline

Use the connector's read tools only (list, search, get). Collect:

- **Open deals**: id, name, account, stage, amount and currency, owner, expected close
  date, date the deal entered its current stage, date of the last activity.
- **Deals closed** (won or lost) since the last brief.
- **New leads** created since the last brief: name, company, source, owner, status.
- **Activities** since the last brief: calls, emails, meetings logged, with the account.
- **Tasks due** today or overdue, with owner.

If the CRM does not hold a field (no "stage entered" date, for example), use what it has
and note in the log which field was missing. Read all pages of a list; check the count
the connector reports against the rows you have.

## 3. Compare with yesterday

Yesterday's state is `/home/box/work/sales-desk/pipeline-snapshot.json`:

```
{ "taken": "<ISO time>", "deals": { "<deal id>": { "name", "account", "stage", "amount", "currency", "owner", "close", "stageSince", "lastActivity" } }, "leads": ["<lead id>", ...] }
```

For each deal, compare by id:

- **New**: id not in the snapshot.
- **Moved**: stage changed (say from and to), amount changed (say from and to), or close
  date changed.
- **Closed**: won or lost since the snapshot. Say which.
- **Gone**: in the snapshot, not in the CRM now and not closed. Mention it once; it may
  be deleted or reassigned.

A lead is new when its id is not in the snapshot.

No snapshot (the first run, or the file is unreadable): write the brief without a
"Moved" section and say on the first line: "First brief: no comparison yet; changes are
shown from tomorrow."

On a Monday, the snapshot is from Friday: say "since Friday".

## 4. What earns a line

Keep a line when the salesperson would act on it today, or would be sorry to miss it:

- a deal that moved stage, changed amount by 10% or more, or moved its close date;
- a deal won or lost;
- a new lead with a named company or a stated need;
- **Stuck**: an open deal with no activity for 14 days or more, or in the same stage for
  30 days or more. Give the days. Late-stage deals (proposal, negotiation) count as stuck
  after 7 days without activity;
- **Needs a touch today**: a task due today or overdue; a quote or proposal sent 3 or more
  days ago with no reply; a meeting yesterday with no follow-up logged; a close date
  within 7 days; a renewal within 30 days.

Drop: field edits that change nothing (owner notes, tags), activities without an outcome,
leads with no company and no need. At most 5 lines per section. When a section has more,
keep the largest amounts and the oldest stuck, and say "and N more".

## 5. The shape

```
Sales brief <date> (since <yesterday | Friday>)

Moved
- <Account> - <deal>: <stage A> -> <stage B>, <amount>. Owner <name>.
Won / lost
- <Account> - <deal>: won, <amount>.
New leads (<count>)
- <Name>, <company>, from <source>: <need, if stated>.
Stuck
- <Account> - <deal>: no activity for <N> days, in <stage> for <M> days.
Needs a touch today
- <Account>, <contact>: <why, in a few words>.

Follow-up drafts for the accounts above: ask Gen in this chat.
```

- Write in the language the person writes to you in. Keep names as the CRM spells them.
- Amounts with currency, as in the CRM. Dates as dates, not "recently".
- The last line ("ask Gen") only when "Needs a touch today" has lines.
- Leave out an empty section. If every section is empty, the brief is one line:
  "Sales brief <date>: no changes since <yesterday>, nothing stuck, nobody due today."
- Phone length. The full list goes to `/home/box/work/sales-desk/briefs/<date>.md`; name it in
  the last line when you cut anything.

## 6. Hand follow-ups to Gen

For every account under "Needs a touch today", send one message to Gen with SendToAgent,
to "Gen":

```
Follow-ups for <date>:
1. <Account> / <contact name, role> - case: <no reply after quote | after demo | gone quiet | renewal coming | other>
   Last contact: <date>, <channel>, <what happened, one line>
   We want: <the next step: a call, a signed quote, a renewal date>
   Deal: <deal name, stage, amount>
```

Send it after the brief is written. If nobody needs a touch, send nothing to Gen.
Do not draft the messages yourself; that is Gen's work.

## 7. Save the state

Only after the CRM read succeeded:

1. Write today's snapshot over `/home/box/work/sales-desk/pipeline-snapshot.json` (all open deals,
   all lead ids). Keep the previous one as `pipeline-snapshot.prev.json`.
2. Save the brief to `/home/box/work/sales-desk/briefs/<date>.md`.
3. Append one line to `/home/box/work/sales-desk/brief-log.md`: date, counts per section, accounts
   sent to Gen, anything that failed.

A failed run does not overwrite the snapshot, so tomorrow still compares with the last
good day.
