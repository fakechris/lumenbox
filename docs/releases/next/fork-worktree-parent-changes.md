section: Fixed
inv: INV-3582

- A fork's isolated worktree now starts with the parent directory's uncommitted changes to tracked files, including staged ones, so the child no longer works from an older committed version. Changes over 16 MiB per file or 64 MiB in total, changes involving a symlink, and changes that do not apply cleanly are left out, and the child and its parent are told that the child starts from HEAD and why. Untracked files are not carried over, and the child is told when the parent has some.
