section: Fixed
inv: INV-3694
Organisation storage now checks the schema on reconnect and readiness, keeps failed sharing changes out of later submissions and lets an interrupted initial selection resume with the same migration command. Keep external connection files outside the home. Offline schema upgrade 8 checks usage counters and sequence order and adds an index for time-window reports.
