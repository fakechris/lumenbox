section: Fixed
inv: INV-2689
A routine created under the name of one that ended by its `max_runs` no longer starts out ended. The count is the routine's own: one an agent creates, or one created in Automations, starts from zero even when an earlier routine had the name, and the earlier runs stay in its history. Editing a routine keeps its count, and raising `max_runs` still lets an ended one run the difference.
