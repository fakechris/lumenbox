section: Security
inv: INV-2960
Routines now send external messages through the host-owned `SendRoutineMessage` outbound gate backed by hash-bound grants (`RoutineGrantLedger`): unapproved or modified routine versions are intercepted into the Outbox as `blocked` (deduplicated per target and version), business `deliver` chats never receive failure/stall alerts (separately routed via `escalate:` or to the routine's owner), and "Needs you" adds one-click "Approve & grant current version" and "Rerun missed window" actions.
