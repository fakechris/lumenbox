section: Fixed
inv: INV-2851

A task's status is now changed in one place that knows every rule, so a rule kept by one path is no longer broken by another. A goal you accepted stays done when its last turn's cost is written afterwards, where it used to slip back to "in review". A goal you paused or cleared is not set going again by a completion claim that was being checked when you spoke. Stopping a goal from the chat or the work panel now ends it, instead of leaving it active and held with "its authorisation no longer stands". Work that waited on a request you stopped is released and its agent told, and the change shows in the activity feed. `/recover` on a task that was already done, dropped or delivered for review redoes the request without reopening the card.
