section: Fixed
inv: INV-3505

A background fork now goes on with its work when you start a new request with its agent, and its findings are kept with the request that started it. Before, the new request cut the fork off at its next step and the agent was told the fork had said nothing. When you come back to the earlier request before the fork has finished, its report now opens a turn under that request; before, it was dropped. A fork whose request you stopped still runs nothing further and reports nothing.
