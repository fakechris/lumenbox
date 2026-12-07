section: Fixed
inv: INV-2845

An event that called a routine's URL, or a message a listener matched, is now recorded by how its run ended. The Events view, `agentbox events` and `/api/v1/event-ledger` used to say "answered" even when the run failed or never started; they now say "failed", with the reason. When an urgent event's turn never started, or made way for another urgent event, you are told that the agent did not get to it, the entry under "Needs you" says so instead of "is on it", and the routine's next run is told it missed an event.
