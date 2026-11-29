---
name: Quick investigate
description: Use when someone names a common attack type - brute force, lateral movement, data exfiltration, web attack, phishing or ransomware - and wants a fast, focused investigation.
---

# Quick investigate

Fixed query sets for six common scenarios. Follow the skill "SOC method" for the aimdr
check, the rules and the file places. Pick the scenario, run its queries in order, and
stop early once the verdict is clear. Use `--session <case-id>` on every chat query after
the first one, with the case ID of a new folder under `/home/box/work/secops/cases/`.

If the evidence shows the attack succeeded and spread, switch to the skill
"Incident response".

## Brute force (T1110)
```
aimdr ask "过去24小时暴力破解告警，按源IP排序" --json
aimdr chat "分析排名第一的攻击源IP完整行为" --json --new --session <case-id>
aimdr chat "该IP是否有成功登录记录" --json --session <case-id>
aimdr chat "受害账户近期登录异常检测" --json --session <case-id>
```
The key question: was there a successful login after the failures? If yes, it is an
account compromise (T1078).

## Lateral movement (T1021, T1550)
```
aimdr ask "内网横向移动相关告警" --json
aimdr chat "分析源主机的进程和网络连接" --json --new --session <case-id>
aimdr chat "检查该主机的 RDP/SMB/WMI 异常连接" --json --session <case-id>
aimdr chat "关联的凭据使用情况" --json --session <case-id>
```
The key question: which account moved, from where to where, and is that account used
like this normally?

## Data exfiltration (T1041, T1071.004)
```
aimdr ask "异常外连和大流量传输告警" --json
aimdr chat "分析目标外部IP的威胁情报" --json --new --session <case-id>
aimdr chat "涉及的内部资产和数据类型" --json --session <case-id>
aimdr chat "DNS查询记录中是否有隧道特征" --json --session <case-id>
```
The key question: how much left, to where, and what data was on the source host?

## Web application attack (T1190)
```
aimdr ask "Web攻击告警，按攻击类型分类" --json
aimdr chat "SQL注入/XSS/命令注入的详细载荷" --json --new --session <case-id>
aimdr chat "攻击是否成功？服务端响应状态" --json --session <case-id>
aimdr chat "攻击源IP的历史行为画像" --json --session <case-id>
```
The key question: did any request succeed (status 200 with a payload in the response,
a new file, a new process on the server)?

## Phishing (T1566, T1204)
```
aimdr ask "钓鱼相关告警，涉及用户和邮件数量" --json
aimdr chat "钓鱼邮件的附件哈希和URL分析" --json --new --session <case-id>
aimdr chat "有多少用户点击了链接或打开了附件" --json --session <case-id>
aimdr chat "受影响用户后续是否有异常登录" --json --session <case-id>
```
The key question: who clicked or opened it, and what happened on their account or host
afterwards?

## Ransomware (T1486, T1490)
```
aimdr ask "勒索软件相关告警，受影响资产范围" --json
aimdr chat "受感染主机的网络连接和共享访问" --json --new --session <case-id>
aimdr chat "追溯最早的异常活动到感染源" --json --session <case-id>
aimdr chat "加密前是否有大量数据外传（双重勒索）" --json --session <case-id>
```
The key question: is it still spreading? If yes, say so in the first line and recommend
isolation at once; then run "Incident response".

## Every scenario ends with

```
<Scenario>: <verdict> - confidence <high|medium|low>
Evidence: <the facts, each with its query>
ATT&CK: <tactic / technique / ID>
IOCs
| Type | Value | Context |
Recommended actions
1. <who>: <action>
```
