---
name: Critical alert watch
description: Every 4 hours - new critical and high alerts, quickly triaged and escalated to the chosen chat, and nothing sent when there are none.
schedule: "0 */4 * * *"
timezone: {timezone}
deliver: {chat}
paused: true
allowed-tools: bash, read_file, write_file, edit_file, list_dir, NothingToSay
---

This is the critical alert watch, not the daily report. Use the skill "SOC method" for
the aimdr check and the rules.

1. Ask for new alerts:
   `aimdr ask "过去4小时新增的严重(critical)和高危(high)告警列表，包含时间、名称、源IP、目标资产" --json`
2. Read /home/box/work/secops/watch-state.md. Drop every alert ID already listed there. Only alerts
   that are new in the last 4 hours count; an old alert that is still open does not.
3. No new critical or high alert: end with NothingToSay and the reason. Send nothing.
4. New alerts: for each, do a quick triage with the skill "Alert triage" steps 1-3
   (details, context, a first verdict with confidence). Then answer with:

```
Security alert: <N> new critical/high alerts

| Time (UTC) | Alert | Source IP | Target | First verdict |

Recommended: <immediate action needed or not, and the next skill to run>
```

5. Add the escalated alert IDs to /home/box/work/secops/watch-state.md with the time.

If aimdr is missing, refuses sign-in, or fails after one retry: answer the one line from
"SOC method" for that case, and write it in /home/box/work/secops/watch-state.md. If the last line
there is the same failure, end with NothingToSay instead: it was already reported.
Never send an invented alert.
