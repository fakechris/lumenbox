section: Fixed
inv: INV-2958
Routine runs now require a structured `ReportRoutineOutcome` declaration (`done`, `noop`, `blocked`, or `failed` with reason), recording undeclared turns as `unreported` and clearing historical exceptions only on `done`/`noop`; runs wait for derived background forks via the live `Run` and `work-owed` counter before settling, and always record results to `routine-results.jsonl` even when `deliver` is unset.
