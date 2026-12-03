section: Automations
inv: INV-2654
A routine on a schedule can say when it is over. Write `until: 2026-12-16` (through that day, or an instant), `max_runs: 10` (after ten runs on its schedule) or `for: t12` (when that task is done or dropped) in its file; any one reached ends it. An ended routine does not run again, shows *Ended* and why in Automations, has one line for it in its run history, and the chat it reports to is told once. Change the line to have it back.
A routine an agent creates by itself now starts in observe mode whether or not the agent remembered to say so: LumenBox writes `mode: observe` into the file, and tells the agent, with a reminder to give a recurring routine an end. Routines already in a sandbox are not touched by the update — one with no mode still runs — and an agent rewriting an existing routine cannot change its mode by leaving the line out.
`until`, `max_runs` and `for` are new skill frontmatter keys.
