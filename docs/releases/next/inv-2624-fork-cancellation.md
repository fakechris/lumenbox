section: Fixed
inv: INV-2624
Stopping a fork now waits for its child jobs to exit before reclaiming its worktree; if ownership or termination cannot be confirmed, the worktree is retained and cancellation is reported as unconfirmed.
