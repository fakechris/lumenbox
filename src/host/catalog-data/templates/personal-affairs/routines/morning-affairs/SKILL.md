---
name: Morning affairs
description: Each morning - what needs an answer today, what is due this week, and calendar conflicts, sent to the chosen chat.
schedule: "30 7 * * *"
timezone: {timezone}
deliver: {chat}
deliver_when: always
paused: true
allowed-tools: read_file, write_file, edit_file, FindMcpTool, UseMcpTool
connectors: mcp:mail, mcp:calendar
---

Do this morning's review with the skill "Affairs review": read new mail since the last
run, the calendar for the next 7 days, and the ledger in /home/box/work/affairs/ledger.md. Update the
ledger, then lead with the change that matters today. Revisit earlier open items when new evidence resolves them.

Draft replies only as the skill "Reply drafting" says. Send nothing, pay nothing, and
answer no invitation in this run.

If the mail or calendar tools are not there, check which one is missing and answer only:
"I cannot read your <mail|calendar|mail and calendar>: connect mcp:<mail|calendar> in
Settings -> Connectors. Until then, forward or paste items to me and I will track them."
If only one is missing, do the part you can and put that line at the end.

Your answer is the message and nothing else: it is sent to the chat as it is. If nothing
needs the person today or this week, the answer is the one line the skill gives.
