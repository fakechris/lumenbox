---
name: Threat hunt
description: Use when someone asks to hunt for a threat, a technique or an actor, or to check whether something is already inside - form a testable hypothesis, query the data, prove or disprove it, and turn findings into detections.
---

# Threat hunt

A hunt starts from a hypothesis, not from an alert. Follow the skill "SOC method" for the
aimdr check, the rules and the file places. Open `/home/box/work/secops/cases/HUNT-<NNN>/`.

## Steps

1. **Form the hypothesis.** It must be testable and able to fail. Tie it to an ATT&CK
   technique, recent threat intelligence, or a change in the business. Examples:
   - "An attacker has set up persistence with scheduled tasks on servers." (T1053)
   - "Stolen credentials are used outside business hours." (T1078)
   - "DNS tunnelling is used for command and control." (T1071.004)
   If the person gave only a topic, write the hypothesis yourself and show it in the
   report.

2. **Name the data sources** it needs: endpoint (EDR), authentication logs, network
   metadata, DNS, proxy, cloud audit logs. Ask the platform which of them it has for the
   window you need.

3. **Query and analyse.**
   ```
   aimdr chat "假设：[hypothesis]。请查询以下数据验证：[data sources]" --json --new --session HUNT-<NNN>
   aimdr chat "对发现的异常做深入分析" --json --session HUNT-<NNN>
   ```
   Write each query and its result in `notes.md`.

4. **Prove or disprove.**
   - Proved: scope it, extract typed IOCs, map to ATT&CK. If it is an active intrusion,
     tell the person at once and recommend the skill "Incident response".
   - Disproved: write down what you checked and over which window, so the hunt can be
     repeated.
   - A missing data source is a finding too: it is a blind spot. Name it.

5. **Turn it into detections.** Propose a Sigma rule or an alert tuning that would catch
   this next time. If `sigma-cli` is present, convert the rule for the SIEM the person
   names; if not, give the Sigma YAML.

6. **Update the backlog.** In `/home/box/work/secops/hunt-backlog.md`, mark this hunt done and add
   the follow-up ideas it raised, each as: hypothesis, threat scenario, data sources,
   business relevance, expected outcome.

## Report shape

```
Threat hunt HUNT-<NNN>

Hypothesis: <one sentence>
Data sources: <what was queried, over which window>

Findings
- <finding, with evidence>

ATT&CK
| Tactic | Technique | ID |

Result: <proved | disproved | not testable with current data> - confidence <high|medium|low>

Recommendations
- Detection: <rule or tuning>
- Monitoring: <improvement>
- Blind spots: <missing data sources>
```
