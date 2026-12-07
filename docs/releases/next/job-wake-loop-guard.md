section: Fixed

- Stopped self-polling job wake loops during active work: shell polling commands (`sleep N; stat/ls/cat/curl …`, `for`/`while`/`until` loops with `sleep`) are now classified via `isPollingCommand()` and recorded instead of waking the agent even under active `work`, `MERGE_WINDOW_MS` increased to 30s, consecutive implicit exit-0 wakes per work are capped (`IMPLICIT_OK_WAKE_CAP = 3`), `stillRunningNote` now reflects the effective `on_end` policy, and the `bash` tool description instructs agents to use `Jobs wait` instead of polling with `sleep`.
