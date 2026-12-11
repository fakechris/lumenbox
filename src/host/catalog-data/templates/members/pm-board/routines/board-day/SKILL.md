---
name: Board day
description: Each weekday late afternoon - read the task board and append the day's changes to this week's file. On Friday, hand the week file to Bao.
schedule: "30 16 * * 1-5"
timezone: {timezone}
connectors: mcp:task-board
paused: true
allowed-tools: read_file, write_file, edit_file, list_dir, NothingToSay, SendToAgent, FindMcpTool, UseMcpTool
---

Read the task board and record today's changes. Follow the skill "Board reading":
take today's snapshot, compare it with the last one, and append today's section to this
week's file in `/home/box/work/pm-board/`.

This routine sends nothing to the person. The work is the file.

If the task-board connector is missing or a call to it fails, do not guess. Append the
"No board access" section the skill gives (the time, the exact reason, and the line
"Connect the task-board connector in Settings -> Connectors."), and stop.

If today is Friday, finish today's section first, then hand the week file to Bao as the
skill's "Friday handover" says. Send it even when it holds "No board access" days, so
Bao can say so honestly.

End the run with NothingToSay and one line on what you wrote and where.
