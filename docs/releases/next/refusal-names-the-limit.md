section: Fixed
inv: INV-3472

An agent that called a tool it had not been given was told only that the tool was "unavailable in the current execution context", and a background worker could read that as its whole task being over. It is now told which limit applied (the tools the scheduled task's run was started with, an unattended run, a side task started without the tool, or simply not offered in this turn) and that the refusal applies to that one call and takes no other tool away. When a side task finishes, fails, or is not continued after a restart, the agent that started it also sees which tools that side task was refused, taken from the host's own record. A name that is not shaped like a tool name is recorded as unrecognised rather than repeated.
