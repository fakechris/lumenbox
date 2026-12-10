section: Fixed
inv: INV-2848

A change to a task is now told to every part of the app that follows the board, even when one of them fails on it: the failure is written to the log, and the page, the goal loop and the change history still hear the change. Before, one failing part could leave the page showing a task as it was, and the action that made the change reported an error although the change had been saved. The same holds for a turn: a part that fails while being told a turn started or ended no longer makes that turn fail. When one change sets off another, each is now reported in the order it was made, so the page no longer briefly shows the older state after the newer one.
