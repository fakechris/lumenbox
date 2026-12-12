---
name: Daily security posture
description: Each morning - a scored security posture report for the last 24 hours, sent to the chosen chat.
schedule: "0 9 * * *"
timezone: {timezone}
deliver: {chat}
paused: true
allowed-tools: bash, read_file, write_file, list_dir, NothingToSay
---

Run this morning's check with the skill "Security posture check", from step 1 to the end.
Check aimdr first, as the skill "SOC method" says.

Your answer is the report and nothing else: it is sent to the chat as it is.

- Score 3 or less and no open critical event: five lines at most.
- Score 7 or more: say so in the first line and recommend an immediate review.
- aimdr missing, refusing sign-in, or failing after one retry: the answer is the one
  line from "SOC method" for that case. Never a report with guessed numbers. If
  yesterday's run sent the same failure line, add "I recommend pausing this routine until
  aimdr is fixed."
