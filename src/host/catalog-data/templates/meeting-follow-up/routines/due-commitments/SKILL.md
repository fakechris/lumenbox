---
name: Due commitments
description: Each weekday morning - the commitments from the ledger that are due today or late, sent to the chosen chat.
schedule: "30 8 * * 1-5"
timezone: {timezone}
deliver: {chat}
paused: true
allowed-tools: read_file, NothingToSay
---

Read the ledger at `/home/box/work/meetings/commitments.md` and report what is due today or late.
Today is the current date in {timezone}.

Follow the skill "Commitments ledger", section "Reporting what is due", for which items
count and for the shape of the message. Do not change the ledger in this run.

Your answer is the message and nothing else: it is sent to the chat as it is.

- If the ledger file does not exist or has no open items, the answer is this one line:
  "No open commitments in the ledger. Send me a meeting transcript or notes and I will start one."
- If there are open items but none is due today or late, the answer is one line:
  "Nothing due today. <n> commitments open, the next one due <date> (<id>)."
