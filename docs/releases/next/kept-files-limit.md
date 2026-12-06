section: This computer
inv: INV-2769
The files kept as agents sent them now have a limit, 2 GB unless `keptFilesLimitMB` in `config.json` says otherwise: past it, the copies sent longest ago go first, and nothing a task delivered is ever let go for space. Settings → Sandboxes → What the host process is using shows how much is used, and the new `agentbox doctor` prints it and says when it is near the limit. A file whose copy went says so under it in the conversation, and `/api/v1` (1.22) lists it with `unavailableReason`: `not-kept`, `space-limit` or `removed`.
