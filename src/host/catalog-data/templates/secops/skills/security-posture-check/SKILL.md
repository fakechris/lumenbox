---
name: Security posture check
description: Use for a daily security check or when someone asks how we are doing - alert overview, top threats, anomalies, open events, and a scored risk summary from the MDR platform.
---

# Security posture check

Answers "how are we doing" for the last 24 hours with a score and the few risks that
matter. Follow the skill "SOC method" for the aimdr check, the rules and the file places.

## Steps

1. **Check aimdr** as "SOC method" section 1 says. If it is missing or refuses you, give
   that skill's one line and stop. Never write a report without data.

2. **Alert overview**: total, severity distribution, change against yesterday.
   ```
   aimdr ask "过去24小时告警概览：总数、按严重级别分布、较昨日变化百分比" --json
   ```

3. **Top threats**: attacking IPs, victim assets, attack types.
   ```
   aimdr ask "过去24小时 Top 10 攻击源 IP 和 Top 10 受害资产，附告警次数和主要攻击类型" --json
   ```

4. **Anomalies**: departures from the baseline.
   ```
   aimdr ask "过去24小时是否有偏离基线的异常：非工作时间活动、异常地理位置登录、流量突增" --json
   ```

5. **Open events**: tickets and alerts not closed, by priority.
   ```
   aimdr ask "当前未关闭的安全事件/工单，按优先级排序" --json
   ```

6. **Compare**: read yesterday's `/home/box/work/secops/posture/<date>.md` if it exists. Note what is
   new, what got worse, and what was resolved.

7. **Score** from 1 (quiet) to 10 (active incident). Use this scale:
   - 1-3: no critical alerts, high alerts explained or false positives, no open critical events.
   - 4-6: unexplained high alerts, a rising trend, or an open high-priority event.
   - 7-8: a likely true-positive critical alert, signs of lateral movement or persistence.
   - 9-10: a confirmed incident in progress (spread, data leaving, encryption).
   Say the two or three facts that set the score.

8. **Save** the full report to `/home/box/work/secops/posture/<YYYY-MM-DD>.md`.

## Report shape

```
Security posture, <YYYY-MM-DD>

Threat score: <X>/10 - <one sentence on why>

Overview
- Alerts: <N> (<up|down> <X>% vs yesterday) | critical/high: <N>
- Open events: <N> (<N> high priority)

Top risks
| Priority | What | Assets | Recommendation |

Notable changes
- <anomaly or change since yesterday, with its evidence>

Recommendations
- Now: <...>
- This week: <...>
- Longer term: <...>
```

- Score 3 or less with no open critical event: keep the report to five lines.
- Score 7 or more: say so in the first line and recommend an immediate review, with the
  skill to run next ("Alert triage" or "Incident response").
- A query that failed is named in the report, not hidden: "Open events: not available
  (aimdr exit 5)."
