# Reading a local work trace

Run `node scripts/trajectory-diagnostics.mjs < work.atif.jsonl` with one ATIF work export.
For a batch, supply a JSON array on stdin. Each element has `lines` (parsed ATIF records),
optional `family`, `version`, and the matching `outcome` row from `eval outcomes --json`.
Use each root once. The root is the one-based input position. Step references are
one-based record positions in that export. Group labels are local ordinals, with null
for unavailable or mixed values. Each group counter counts roots exhibiting that
observation at least once. A root can have both a failure and a recovery.

The ordinary export omits arguments and output. Two consecutive failures do not
establish identical arguments. For controlled replays only, an action may provide
`extensions["io.lumenbox.diagnostic"]` with nonnegative integer equivalence classes
`inputGroup` and `targetGroup`, a restart identifier `boot`, and boolean observations
`argumentRejected`, `truncated` and `review`. Assign equal classes only after comparing
the actual inputs or targets locally. Never put argument text or paths into a class.
Missing observations remain unknown. An edit followed by a read can be deliberate.
Only adjacent, timed, serial actions within a turn and trajectory form a pair.
Incomplete rows can still show positive evidence. Zero observations give no assurance
of absence. A file work item with no observed receipt needs investigation even if a
tool recovered. No action is executed or retried by this report.
