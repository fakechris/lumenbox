---
name: Friday report
description: Each Friday afternoon - the weekly product report, written from Ban's week file and sent to the chosen chat.
schedule: "30 17 * * 5"
timezone: {timezone}
deliver: {chat}
paused: true
allowed-tools: read_file, write_file, edit_file, list_dir, SendToAgent, NothingToSay
---

Write this week's product report. Follow the skill "Product report": find this week's
file from Ban, check it, and write the report in the skill's shape. Every line must trace
to an entry in the week file.

Your answer is the report and nothing else: it is sent to the chat as it is.

If there is no week file for this week, or it is empty, or Ban had no board access, the
answer is the one honest line the skill gives for that case, not a report. In that case
also ask Ban for the file with SendToAgent, by the name Ban.
