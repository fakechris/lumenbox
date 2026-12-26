section: The work panel
inv: INV-3538

- If you pause or switch off a Box service while the host is checking jobs or locks, it skips the pending start. A second copy no longer waits for the first to exit and then starts unexpectedly.
- Jobs and the Skills page now show missing sequence numbers when a service reports a gap in an ordered stream. An ordinary processing backlog stays distinct.
- Switching a local daemon to off or observe now requests a stop for its running jobs at the next check. Pausing alone prevents new starts and leaves the current instance running.
- A service can report when it expects to check its source again. Jobs and the Skills page flag overdue checks even when the last sample showed no backlog.
