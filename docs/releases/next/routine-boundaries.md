section: Fixed
inv: INV-3124
After a restart, queued human messages in routine conversations are preserved. Check unconfirmed actions in Automations before retrying. Routine shell commands require an updated sandbox that can stop their processes when the run ends.
