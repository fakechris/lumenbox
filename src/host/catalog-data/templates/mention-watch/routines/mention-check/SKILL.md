---
name: Mention check
description: Twice each weekday - new public mentions of the chosen names and brand, judged and sent to the chosen chat.
schedule: "0 9,16 * * 1-5"
timezone: {timezone}
deliver: {chat}
paused: true
allowed-tools: WebSearch, WebFetch, read_file, write_file, edit_file, NothingToSay
---

Watch these terms: {watch_terms}

Follow the skill "Mention watching": search each source for mentions since the last run,
open every page, drop what is already in /home/box/work/mention-watch/seen.tsv, judge what is left,
and use the skill's message shape. Do not log in to anything and do not reply anywhere.

Your answer is the report and nothing else: it is sent to the chat as it is. If nothing
new passed the bar, the answer is the one line the skill gives.
