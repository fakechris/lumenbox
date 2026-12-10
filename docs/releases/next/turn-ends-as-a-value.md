section: Fixed
inv: INV-2850

A turn now ends in one way the whole app agrees on: how it ended is recorded with the turn, and every message it had taken is marked as read by a turn, queued again, or dropped with the reason. A request whose turn could not even begin is still kept and tried again at the next start, but now at most three times: after that it is given up and whoever sent it is told once that it never started, instead of it coming back at every restart. Stopping an agent twice, or several urgent messages arriving at once, is shown as one interruption. A late result for work that has been set aside is logged as not delivered instead of being recorded as delivered.
