section: Fixed
inv: INV-2843

A routine run that failed on the network, a rate limit or a timeout is retried by the host a minute later, and its failure is said only once the retries are over. When that retry could not start — the routine had been paused or had ended, its chat was waiting on an earlier request, or the app restarted first — nobody was told, the failure was not counted towards the automatic pause, and the run list read "retrying" for good. Such a run is now closed as the failure it was: one message, one failure counted, and no retry shown as coming. A retry that is still waiting is also dropped when the routine runs again first, so pressing Run now after a failure no longer gets a second, late run on top.
