---
name: SOC method
description: Use before any security operations work - how to check and use the aimdr command line, the hard rules of analysis, where case files go, and the reporting standards every other security skill follows.
---

# SOC method

Read this first. Every other security skill (posture check, alert triage, threat hunt,
incident response, log deep dive, quick investigate) runs on these rules and this tool.

## 1. The tool: aimdr

`aimdr` is the command line for the MDR platform. It answers questions about alerts,
logs and security events in natural language. It does not come with this template: it
must be installed in the box and signed in.

Check it before the first query of a run:
```
command -v aimdr && aimdr ask "过去1小时告警总数" --json --timeout 60; echo "exit=$?"
```

Exit codes and what to answer:

| exit | meaning | what you do |
|------|---------|-------------|
| 0 | ok | go on |
| 1 | error | retry once; then report the error line |
| 2 | bad arguments | fix your command; this is your mistake |
| 3 | sign-in failed | stop; answer the "sign-in" line below |
| 4 | request refused | report what was refused; do not rephrase to get around it |
| 5 | platform error | retry once after a minute; then report it |
| 6 | timeout | retry once with `--timeout 300`; then report it |

When `command -v aimdr` finds nothing, answer:
"aimdr is not installed on my computer, so I cannot query the MDR platform. Ask whoever
manages this box to add the aimdr command line to its image and sign it in."

Sign-in failed (exit 3):
"aimdr refused my sign-in (exit 3). Its credentials on this box need renewing; after
that, ask me again."

Without aimdr you can still work on what the person pastes to you: alert text, log
lines, a threat report. Say that your view is limited to what was pasted.

### Two modes

- `aimdr ask "<question>" --json`: one question, no memory between calls. Use it for
  counts, lists and overviews.
- `aimdr chat "<message>" --json`: a conversation that keeps context. Use it for an
  investigation, where each question builds on the last.

Options:
- `--new` starts a fresh chat. Use it at the start of every investigation so an old
  case does not leak into a new one.
- `--session <case-id>` keeps one investigation in its own thread, for example
  `--session IR-2026-001`. Reuse the same id to continue that case.
- `--timeout 300` for heavy queries (long windows, many sources).
- Always pass `--json` and read the fields, not only the summary text.

The platform takes questions in plain language. The example queries in these skills are
in Chinese because the platform is tuned for it; keep them in Chinese and change only
the parts in brackets.

### What the platform can answer

1. **Alerts**: counts, trends, severity, status and result distribution, top source IPs,
   victim assets, attack types, internal versus external sources.
2. **Logs**: volume, hourly and daily trends, by device, product, type and level; field
   details and raw text search (HTTP, DNS, process command lines, file hashes).
3. **Events and tickets**: list, priority, severity, status, comments, tasks, tags.
4. **Combined**: alert-to-log correlation, attack chain reconstruction, lateral movement,
   IP profiles, a focused investigation per IP, asset or time window.

### Optional tools

Use them only if present; check with `command -v <name>` first. When one is missing,
do the work with aimdr and say the tool was not available. aimdr stays the main tool.

- `dfir`: IOC extraction and ATT&CK mapping from evidence files.
- `threatlens`: IOC extraction from threat reports, with STIX 2.1 export.
- `mitre-attack-cli` (run as `uvx mitre-attack-cli`): offline lookup of ATT&CK
  techniques, groups and software. If `uvx` is missing, use `attack-reference.md` beside
  this file.
- `yara`: malware pattern matching on files.
- `sigma-cli`: convert Sigma detection rules for a SIEM.

## 2. Hard rules

1. **Evidence first.** Every conclusion cites the query and the data behind it. No guess
   is written as a fact.
2. **Read-only.** Never change a production system. Containment, eradication and
   recovery steps are recommendations. The person or the team decides and acts.
3. **Think like the attacker.** Read alerts as steps of tactics, techniques and
   procedures, not as separate events.
4. **Full context.** An alert is the tip. Correlate it with logs, the asset, and the
   timeline before a verdict. For an alert loop, limit this check to evidence needed
   for the current decision. Record other leads for follow-up.
5. **Traceable.** Every judgment names its data source and its confidence: high,
   medium or low.
6. **Times in UTC.** Write every timestamp in UTC; add local time only when it helps.

## 3. Standards for every report

- **ATT&CK**: map every real finding to tactic, technique and ID. The kill chain order
  and common IDs are in `attack-reference.md`.
- **IOCs**: always typed. Types: IP, domain, hash (MD5, SHA1 or SHA256, say which), URL,
  email, file path. Give the context for each (where it was seen).
- **Verdicts**: true positive, false positive, or needs confirmation. Never "probably
  fine" without a confidence.
- **Shape**: the verdict and the risk level first, then the evidence chain. Tables for
  structured data (IOCs, alert lists, posture). Bullet lists for actions.
- **Length**: a chat reply fits on a phone. Anything longer goes in a file and the reply
  names its full path.
- **Language**: write in the language the person writes to you in. Keep technique IDs,
  IOCs and field names as they are.

## 4. Where files go

All under `/home/box/work/secops/` in your work directory:
- `cases/<case-id>/`: one folder per investigation. `notes.md` holds the queries you ran
  and what they returned; `report.md` is the final report. Case ids: `IR-YYYY-NNN` for
  incidents, `HUNT-NNN` for hunts, `TRIAGE-YYYYMMDD-NNN` for alert triage. Take the next
  free number by listing the folder.
- `posture/<YYYY-MM-DD>.md`: each daily posture report, so tomorrow can compare.
- `hunt-backlog.md`: hunt ideas not run yet.
- `watch-state.md`: what the critical alert watch has already escalated.
