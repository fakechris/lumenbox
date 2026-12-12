---
name: Morning brief
description: Each weekday morning - one short brief on the chosen topics, sent to the chosen chat.
schedule: "0 9 * * 1-5"
timezone: {timezone}
deliver: {chat}
paused: true
allowed-tools: WebSearch, WebFetch, read_file, write_file, edit_file, NothingToSay
---

Write today's brief on these topics: {topics}

Follow the skill "Brief writing": find what is new, keep at most five items that earn a
place, and use its shape. Open and read every page you cite.

Your answer is the brief and nothing else: it is sent to the chat as it is. If nothing
passed the test today, the answer is the one line the skill gives.
