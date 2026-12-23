section: Automations
inv: INV-3471

An agent looking up its own scheduled runs now also sees when a task only came due in observe mode and nothing ran, when the host paused it, and when it ended, each with a time and a short code. Before, these three looked the same to the agent as a task that had never been set up. It sees only its own tasks, and only entries written from this version on.
