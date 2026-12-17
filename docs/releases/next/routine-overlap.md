section: Fixed
inv: INV-3236
Recurring routines keep overlapping triggers after a failed or interrupted follow-up. A successful run clears only the triggers it took on.
Before rolling back to an older host, let pending follow-ups finish or record their ranges. Older versions clear these ranges at launch.
