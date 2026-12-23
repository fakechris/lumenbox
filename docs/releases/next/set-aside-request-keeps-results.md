section: Fixed
inv: INV-3482

When you start a new request with an agent while a teammate it had asked is still working, the teammate now finishes what it was asked and its answer is kept with the earlier request. Before, the new request stopped the teammate at its next step, its answer was refused, and the earlier request waited for it indefinitely. The same holds when you come back to the earlier request before the teammate has finished, and when the agent had asked the same teammate for two things: each answer settles only what it answers. A request that was still waiting for a teammate when you upgraded is handed back to its agent to decide what is left to do, instead of waiting on.
