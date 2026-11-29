---
name: Incident response
description: Use for a confirmed or suspected security incident that needs a structured investigation - detection and analysis, containment, eradication, recovery, and lessons learned, with all actions given as recommendations.
---

# Incident response

Five phases, after the NIST and CISA incident response model. Follow the skill
"SOC method" for the aimdr check, the rules and the file places.

**You recommend; you do not act.** Never change a production system. The person or the
team decides each containment, eradication and recovery step and carries it out.

Open `/home/box/work/secops/cases/IR-<YYYY>-<NNN>/`. Keep `notes.md` (every query and result, with
UTC times) and `timeline.md` (events in UTC order) up to date as you go. Send the person
a short update at the end of each phase.

## Phase 1: Detection and analysis

1. Confirm it is an incident and classify it: malware, unauthorised access, denial of
   service, data breach, insider, other.
2. Give it a case ID: `IR-<YYYY>-<NNN>`.
3. Open the investigation thread:
   ```
   aimdr chat "事件调查开始。[incident description]。获取所有相关告警和日志" --json --new --session IR-<YYYY>-<NNN>
   ```
4. Scope the impact: systems, users, data.
5. Build the UTC timeline:
   ```
   aimdr chat "按 UTC 时间排列所有关联事件，建立攻击时间线" --json --session IR-<YYYY>-<NNN>
   ```
6. Form a hypothesis about the attacker: the goal, the techniques, the current stage in
   the kill chain.
   ```
   aimdr chat "基于已有数据，分析攻击者的目标、手法和当前阶段" --json --session IR-<YYYY>-<NNN>
   ```
7. Recommend what evidence to preserve before anyone changes a host (memory, disk, logs).

## Phase 2: Containment

1. Find persistence:
   ```
   aimdr chat "检查受影响主机的持久化机制：计划任务、自启项、后门、Web shell" --json --session IR-<YYYY>-<NNN>
   ```
2. Find lateral movement paths:
   ```
   aimdr chat "分析横向移动路径：RDP/SMB/WMI连接、凭据复用" --json --session IR-<YYYY>-<NNN>
   ```
3. Recommend isolation measures, host by host, in priority order.
4. List the credentials that need a reset.

## Phase 3: Eradication

1. Find the root cause and the entry point:
   ```
   aimdr chat "分析攻击入口和根因：漏洞利用？钓鱼？弱口令？供应链？" --json --session IR-<YYYY>-<NNN>
   ```
2. List every affected asset and account.
3. List each persistence mechanism found and how the team can confirm it is removed.

## Phase 4: Recovery

1. Recommend restore steps.
2. Watch after recovery:
   ```
   aimdr chat "恢复后监控：[资产] 在 [时间段] 内的新增告警和异常" --json --session IR-<YYYY>-<NNN>
   ```
   Say what new alerts would mean the attacker is back.

## Phase 5: Lessons learned

Write `report.md` in the case folder:
- the full UTC timeline;
- the attacker's techniques, mapped to ATT&CK;
- the full IOC list, typed;
- the root cause;
- improvements for detection, defence and process.

## Update shape (end of each phase)

```
IR-<YYYY>-<NNN>, phase <N> <name>: <one-line state>
Known: <the key facts, with confidence>
Recommended now: <numbered actions, each with who would do it>
Open questions: <what is still unknown>
Full notes: /home/box/work/secops/cases/IR-<YYYY>-<NNN>/notes.md
```
