section: Fixed
inv: INV-3122
After a restart, interrupted routines and their background jobs and forks no longer open new turns in a later run. Events retain the outcome of work that finished before the restart.
