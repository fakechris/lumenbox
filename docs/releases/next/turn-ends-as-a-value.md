section: Fixed
inv: INV-2850

A turn now ends in one way the whole app agrees on: how it ended is recorded with the turn, and every message it had taken is marked as read by a turn, queued again, or dropped with the reason. A request whose turn failed before it really began is no longer run again after a restart, days later, with nobody asking. Stopping an agent twice, or several urgent messages arriving at once, is shown as one interruption. A late result for work that has been set aside is logged as not delivered instead of being recorded as delivered.
