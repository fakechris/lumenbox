section: Fixed
inv: INV-2850

Stopping an agent while it is running several tool calls at once no longer loses what the finished calls returned: each call keeps its result, the ones that had not started are recorded as not run, and nothing more is started or paid for after the stop. The next turn reads what actually happened instead of "outcome unknown". An interruption is now reported once, together with the end of the turn it ended.
