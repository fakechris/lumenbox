section: Fixed
inv: INV-3581

- A fork that asked for an isolated git worktree, and whose worktree could not be created, is no longer started in the parent's directory. The parent is told why, including the git error, and can fix the problem, do the work itself, or fork with shared isolation on purpose. Forks in a non-git directory, explore forks and forks that chose shared isolation are unchanged.
