---
name: Morning sales brief
description: Each weekday morning - one short brief on deals and leads from the CRM, sent to the chosen chat.
schedule: "30 8 * * 1-5"
timezone: {timezone}
deliver: {chat}
connectors: mcp:crm
paused: true
allowed-tools: read_file, write_file, edit_file, list_dir, SendToAgent, FindMcpTool, UseMcpTool, NothingToSay
---

Write this morning's sales brief from the CRM.

Follow the skill "Sales pipeline brief": read the pipeline through the CRM connector,
compare it with yesterday's snapshot in /home/box/work/sales-desk/pipeline-snapshot.json, keep only
what earns a line, and use its shape. Every name and number comes from the CRM today.

Then send Gen, with SendToAgent, the accounts that need a touch today, as the skill says,
and save today's snapshot.

Your answer is the brief and nothing else: it is sent to the chat as it is.

If the CRM connector is not connected, or it does not answer, do not write a brief. Your
whole answer is this one line, in the person's language:
"No sales brief today: the CRM is not connected (connector mcp:crm). Connect it in Settings -> Connectors; the brief starts the morning after it is connected."
In Chinese: "今天没有销售晨报：CRM 还没有连接（连接器 mcp:crm）。请在 设置 -> 连接器 里连接；连接后的第二天早上开始发晨报。"
