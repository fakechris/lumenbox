section: Conversations
inv: INV-2605

Parallel background runs editing a Git repository now receive isolated managed `git worktree` checkouts with an automatic in-flight branch avoidance summary and safe landing verification (dirty or unmerged worktrees are never deleted). Background runs also support read-only `explore` mode (stripping mutating tools and routing to the lightweight model when configured) alongside `execute` mode with per-run model and token attribution, and paused (`blocked`/`partial`) runs can be resumed in place via parent `steer` without losing context or interrupting the user.
