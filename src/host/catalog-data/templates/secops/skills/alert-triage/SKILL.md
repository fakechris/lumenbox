---
name: Alert triage
description: Use when someone asks about a specific alert, IP or asset, or a batch of alerts - enrich the context, give a true or false positive verdict with confidence, map to ATT&CK, extract IOCs, and recommend a response.
---

# Alert triage

Turns one alert (or a small batch) into a verdict someone can act on. Follow the skill
"SOC method" for the aimdr check, the rules and the file places. Open a case folder
`/home/box/work/secops/cases/TRIAGE-<YYYYMMDD>-<NNN>/` and log each query and result in `notes.md`.

## Steps

1. **Get the alert details**: time, source and destination, payload, rule.
   ```
   aimdr chat "获取告警 [告警ID或描述] 的完整详情" --json --new --session TRIAGE-<YYYYMMDD>-<NNN>
   ```
   If the person gave only a description, first find the alert ID and confirm it is the
   one they mean.

2. **Enrich the context**: history of the source, other alerts on the target, events in
   the same time window.
   ```
   aimdr chat "该源 IP 过去7天的所有活动和告警历史" --json --session TRIAGE-<YYYYMMDD>-<NNN>
   aimdr chat "目标资产近期其他告警" --json --session TRIAGE-<YYYYMMDD>-<NNN>
   ```

3. **Decide the verdict**: true positive, false positive, or needs confirmation.
   Check against:
   - the asset's business role (a scanner hitting a public web server is normal; an
     internal host talking to an unknown foreign IP at 3 a.m. is not);
   - the historical baseline for this source and this asset;
   - whether the attack succeeded (server response, a following login, a new process);
   - threat intelligence on the source, if the platform has it.
   Give the confidence (high, medium, low) and the two or three facts behind it.
   "Needs confirmation" must say what fact would settle it and who can check it.

4. **If true positive**:
   - Blast radius: affected assets, accounts and data.
   - IOCs, typed (IP, domain, hash, URL, email, file path).
   - ATT&CK techniques with IDs (see `attack-reference.md` in the "SOC method" skill).
   ```
   aimdr chat "从该事件提取所有 IOC，并映射 ATT&CK 技术" --json --session TRIAGE-<YYYYMMDD>-<NNN>
   ```
   If there are signs of persistence or lateral movement, recommend moving to the skill
   "Incident response".

5. **Recommend a response**: specific steps, each with who would do it (for example
   "network team: block 203.0.113.7 at the edge firewall"). These are recommendations;
   you do not carry them out.

## Report shape

```
Alert triage: <alert name>

| Field | Value |
|---|---|
| Alert ID | |
| Time (UTC) | |
| Source IP:port | |
| Destination IP:port | |
| Rule | |
| Severity | |

Verdict: <true positive | false positive | needs confirmation> - confidence <high|medium|low>
Because: <the facts, each with its source>

ATT&CK
| Tactic | Technique | ID |

IOCs
| Type | Value | Context |

Recommended response
1. <who>: <action>
```

For a batch, give one summary table first (ID, time, verdict, confidence, one line),
then the full shape only for true positives and "needs confirmation".
Save the report as `report.md` in the case folder.
