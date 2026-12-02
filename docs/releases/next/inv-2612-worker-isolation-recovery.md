section: Fixed
inv: INV-2612

Read-only explore workers no longer receive shell access. Worktree cleanup failures are reported instead of hidden, unmerged or dirty work remains preserved, and paused workers retain enough recovery metadata for cleanup to apply the same safeguards after a restart.
