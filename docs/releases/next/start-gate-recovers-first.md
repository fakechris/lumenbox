section: Fixed
inv: INV-2852

A start now finishes dealing with what the last run left before it takes anything new. A chat message that arrives while the app is still starting is kept and answered once the start has finished, instead of running at once on a half-started host; before, such a message could be answered and then run a second time as if it had been interrupted, with a second reply. Work that was interrupted is picked up once, and its chat gets the answer once: a reply that was still owed is no longer sent early with only the first words the agent had written before the restart. The page opens, schedules start and personal boxes are brought back only after that point, so the first seconds after a restart can be a little quieter than before.
