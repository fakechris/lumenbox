section: Fixed
inv: INV-2773

- All work's "Waiting on you" now lists only the work that waits on you — the same work `/api/v1/work?waitsOnMe=true` returns for you. A result you are asked to confirm is in it too, so the separate "Ready for your review" section is gone. Work that needs somebody else, or nobody in particular, moved to a new "Not waiting on you" section, and its row no longer says "Needs your answer". In a sandbox shared by several people, nobody sees another person's question under "Waiting on you" any more.
