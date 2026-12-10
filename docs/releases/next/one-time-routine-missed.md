section: Fixed
inv: INV-2854

A one-time routine that could not run at its time or in the day after — its agent was paused, or its chat was waiting on an earlier request — is now said to have been missed. Its entry on the list of issues no longer promises that it runs at its next window: it closes saying the routine was missed and will not run, and you are told once. Automations shows "Missed" with why, instead of an empty next run. You can still run it by hand, or give it a new time in its file.
