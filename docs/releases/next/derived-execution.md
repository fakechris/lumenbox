section: Fixed
inv: INV-3124
Background work now rechecks the original request and tool access before acting. Late results cannot restart a cancelled request. Reminders scheduled by the request owner can still run after an answer. Routines now wait for tracked background jobs before closing their process scope.
