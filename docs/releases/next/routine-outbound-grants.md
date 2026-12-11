section: Security
inv: INV-2961
Routines can declare structured outbound actions (`outbound: <action>:<channel>:<target>`) in `SKILL.md`, enforced by a host-side hash-bound human approval ledger (`routine-grants.jsonl`). Editing `SKILL.md` or any associated script invalidates prior outbound grants until re-approved, while `STOP_AND_ASK` stays active across all configurations.
