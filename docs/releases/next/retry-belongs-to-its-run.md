section: Automations
inv: INV-2850

A routine's automatic retry now belongs to the run that failed: if the routine has been run again in the meantime and that run is waiting for a retry of its own, the older retry starts nothing. An event whose run was cut by a restart is recorded with that same ending, so the event list and the run list say the same thing.
