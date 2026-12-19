---
name: Alert loop watch
description: Every 15 minutes and on each alert sent to its URL - new alerts judged, fixed inside the box when allowed, the fix checked, and the outcome declared; a person is told through the host only when one is needed.
description_zh: "每 15 分钟及每次告警推送到它的地址时运行：研判新告警，允许时在自己的电脑里处理并复核，申报结局；只有需要人时才由宿主通知。"
schedule: "*/15 * * * *"
timezone: {timezone}
trigger: webhook
urgency: urgent
check: check.sh
handling: {handling}
escalate: owner
paused: true
allowed-tools: bash, read_file, write_file, edit_file, list_dir, Fork, SendRoutineMessage, ReportRoutineOutcome, NothingToSay
---

This is the alert loop: judge each new alert, act only as far as is allowed below, check
what you did, and declare the outcome.

- Where alerts come from: `sh ./source.sh` in this folder prints the open alerts, one
  per line, the alert id first. It runs: `{alert_source}`
- How far you may go: {handling}. `read-only` recommends and changes nothing; `act`
  may write and run programs in this box and send only through an approved `outbound:`
  target.
- Keep the batch selected at the start, including any unfinished work the host assigns.
  Leave later arrivals for the next trigger. Rechecks verify the selected items.
- In act mode use a `Fork` only for analysis needed to decide this batch. The run
  is not over until the fork has reported back. Declare the outcome here.
  Record optional investigations for follow-up.

In act mode before declaring `done`, run `sh ./source.sh` again: an alert you fixed must be gone.

Include `alertIds` in ReportRoutineOutcome. Name only the IDs you verified as
handled (including a receipt for any required notification), or, when asking for help, only the blocked IDs. Never close another
alert just because it arrived in the same window.

In read-only mode the host runs the configured command. For a timed run, use
read_file on `/home/box/work/.lumenbox/routine-state/alert-loop-watch/current`.
If the check failed, the snapshot may be stale. For a webhook use the incoming
alert. Never delegate or send. Report findings through ReportRoutineOutcome.
