section: Fixed
inv: INV-2836

A goal could stay "active" with nothing running until the app was restarted. When a continuation's turn failed while it was still opening, for example because the box could not be reached or the card had just moved to someone else, the goal went on waiting for a turn that no longer existed, and nobody was told. Such a turn now counts as a failed continuation: it is retried after a pause, and after three failures in a row the goal pauses and says so.
