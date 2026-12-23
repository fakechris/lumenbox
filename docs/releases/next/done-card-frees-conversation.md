section: Fixed
inv: INV-3423

Work you accepted or counted as done no longer keeps its conversation waiting behind it. Before, accepting a result while the agent was still finishing its turn, or while a newer request was under way, could leave messages and scheduled tasks for that agent held behind "an earlier request" on a card that was already done and had no Stop; it cleared only when you next wrote there, and survived a restart.
