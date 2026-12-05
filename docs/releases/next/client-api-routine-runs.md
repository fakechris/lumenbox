section: Client API
inv: INV-2711
- `GET /api/v1/routines/{id}/runs`: a routine's windows as the Automations page lists them — when each run started and ended, how it came out, why it failed, the conversation it ran in and what it reported, or why a window started no model turn — with its skipped windows as one stall (how many, since when, what is in the way, what ends it) and the host's pause. A message in a routine's own conversation, and that conversation in the list, carry `routineId`.
