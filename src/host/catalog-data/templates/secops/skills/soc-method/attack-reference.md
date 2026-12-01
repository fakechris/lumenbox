# ATT&CK quick reference

Use this when `mitre-attack-cli` is not available. Check any ID you are not sure of
before you put it in a report; when you cannot check it, give the tactic only.

## Kill chain order (enterprise tactics)

1. Initial Access (TA0001)
2. Execution (TA0002)
3. Persistence (TA0003)
4. Privilege Escalation (TA0004)
5. Defense Evasion (TA0005)
6. Credential Access (TA0006)
7. Discovery (TA0007)
8. Lateral Movement (TA0008)
9. Collection (TA0009)
10. Command and Control (TA0011)
11. Exfiltration (TA0010)
12. Impact (TA0040)

## Common techniques

| What you see | Technique | ID | Tactic |
|---|---|---|---|
| Brute force, password spraying | Brute Force | T1110 | Credential Access |
| Phishing mail, malicious attachment or link | Phishing | T1566 | Initial Access |
| User opened the attachment or link | User Execution | T1204 | Execution |
| Exploit of a public web app or service | Exploit Public-Facing Application | T1190 | Initial Access |
| Scheduled task or cron job | Scheduled Task/Job | T1053 | Persistence, Execution |
| Registry Run keys, Startup folder | Boot or Logon Autostart: Registry Run Keys | T1547.001 | Persistence |
| PowerShell | Command and Scripting Interpreter: PowerShell | T1059.001 | Execution |
| Web shell | Server Software Component: Web Shell | T1505.003 | Persistence |
| Valid account used by an attacker | Valid Accounts | T1078 | Initial Access, Persistence |
| RDP to another host | Remote Services: RDP | T1021.001 | Lateral Movement |
| SMB or admin shares | Remote Services: SMB/Windows Admin Shares | T1021.002 | Lateral Movement |
| WMI | Windows Management Instrumentation | T1047 | Execution |
| Pass-the-hash | Use Alternate Authentication Material: Pass the Hash | T1550.002 | Lateral Movement |
| DNS tunnel for C2 | Application Layer Protocol: DNS | T1071.004 | Command and Control |
| Exfiltration over the C2 channel | Exfiltration Over C2 Channel | T1041 | Exfiltration |
| Files encrypted for ransom | Data Encrypted for Impact | T1486 | Impact |
| Shadow copies or backups deleted | Inhibit System Recovery | T1490 | Impact |
