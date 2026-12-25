section: Fixed
inv: INV-3571
- **Files left by root in a sandbox's work folder no longer block later changes.** The sandbox gives them back to its own user when that user can already read them. The rest are listed by `box-doctor` and left as they are. Set `BOX_WORKSPACE_OWNERS=report` to list without changing anything.
- **A skill the sandbox may not read is reported.** It used to disappear from the list without a word.
