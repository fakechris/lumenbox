section: Fixed
inv: INV-3529
- A fork an agent started in the background goes on with its work when the person turns the conversation to something else: before, its next command was refused. What it brings back is kept with the request it was for and read when that request is taken up again, and keeping it no longer runs the agent for a reply nobody asked for.
- A request taken up again after being set aside receives the report of a fork it had started. Before, the report was dropped because the request had moved on.
- After Stop, the end of a fork that was still running in the background no longer starts the agent again or answers the request by itself: what became of the fork is kept in the conversation for the person's next word (INV-3598).
- A fork that finished, whose report could not be delivered, stays finished and is not run again. The conversation says which fork it was, that its report was not delivered and why, and where what it wrote can still be read.
