section: Fixed
inv: INV-3529
- A fork an agent started in the background goes on with its work when the person turns the conversation to something else: before, its next command was refused. What it brings back is kept with the request it was for and read when that request is taken up again, and keeping it no longer runs the agent for a reply nobody asked for.
- A request taken up again after being set aside receives the report of a fork it had started. Before, the report was dropped because the request had moved on.
- After Stop, nothing that arrives for a request the agent still had open starts it again or answers the request by itself — the end of a fork still running in the background, or a report that was already queued and not yet read. It is kept in the conversation for the person's next word (INV-3598). A scheduled run is not held back by this.
- A fork may go on only by its own open record, also while its request is the one the conversation is on: it no longer passes as the agent that started it.
- A fork that finished, whose report could not be delivered, stays finished and is not run again. The conversation says which fork it was, that its report was not delivered and why, and where what it wrote can still be read.
