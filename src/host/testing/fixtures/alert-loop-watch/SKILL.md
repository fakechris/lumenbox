---
name: Loop fixture
description: A routine for the host's tests - it runs on a timer and when its webhook is called, looks at what is new, and declares how the run ended.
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

Look at what is open and deal with what is new.

- `sh ./source.sh` in this folder lists what is open, one per line, the id first. It runs: `{open_items}`
- How far to go: {handling}.
- Work on the ids this run started with. Say how it ended with ReportRoutineOutcome, naming in `alertIds` the ids that are dealt with, or the ones that need a person.
