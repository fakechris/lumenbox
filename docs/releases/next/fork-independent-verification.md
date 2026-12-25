section: Fixed
inv: INV-3583

- A fork's result now says three things separately: what the child reported, whether the host independently verified the work, and that the result was delivered. For a fork with its own worktree, the host checks the candidate branch itself; a child that reports done but changed nothing, or whose check fails, times out or cannot be read, is shown as not verified. The check is tied to the branch's contents and the fork's run, so later changes make it stale. Forks without a worktree keep their handoff and are marked as not independently verified.
