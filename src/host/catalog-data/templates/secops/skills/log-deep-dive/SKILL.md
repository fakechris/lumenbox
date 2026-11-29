---
name: Log deep dive
description: Use when someone needs to investigate the logs for an asset, IP, user, time window or event type - query several dimensions, correlate sources, find departures from the baseline, and cite the evidence.
---

# Log deep dive

Follow the skill "SOC method" for the aimdr check, the rules and the file places. Open a
case folder for the target (use the case ID of the incident or hunt it belongs to, or
`/home/box/work/secops/cases/LOG-<YYYYMMDD>-<NNN>/`).

## Steps

1. **Scope.** Settle three things before you query: the target (asset, IP, user), the
   time window in UTC, and the question. If the person did not say, ask once; if they are
   not there, use the last 24 hours and say so.

2. **Query several dimensions.**
   ```
   aimdr chat "[scope] 的日志分析：按设备/产品分布、按日志类型分布、按级别分布、按小时趋势" --json --new --session <case-id>
   ```

3. **Correlate sources.**
   ```
   aimdr chat "关联分析：EDR + 网络流量 + 认证日志 + DNS 查询，找出关联事件" --json --session <case-id>
   ```

4. **Find anomalies.**
   ```
   aimdr chat "标记异常：偏离基线的行为、非工作时间活动、异常地理位置、异常进程/命令行" --json --session <case-id>
   ```

5. **Extract evidence.**
   ```
   aimdr chat "提取关键证据：可疑命令行、异常 HTTP 请求、DNS 查询、文件哈希" --json --session <case-id>
   ```
   Keep the raw lines in `notes.md`.

6. **Report.** Every finding cites its raw evidence. A finding with no evidence line is
   left out.

## Report shape

```
Log deep dive: <scope>

Scope
- Target: <asset | IP | user>
- Window: <start> to <end> UTC
- Sources: <the sources queried>

Findings
| # | Finding | Severity | Evidence | ATT&CK |

Raw evidence
<the key log lines, commands, requests>

Recommendations
1. ...
```

If a source you needed returned nothing, say whether it was empty or missing: an empty
DNS log over a busy day is a gap in logging, not a clean result.
