section: none
inv: INV-3005

Test-only change: the admission-handoff sweep is split into four files, and the host children each SIGKILL cut needs now start together when a file loads, so no file comes near the suite's 30-second limit on CI.
