section: Fixed
inv: INV-3403

When a model plan runs out, the notice that a background command ended now waits until the plan is back and is delivered once, instead of opening a failed turn every minute. A command's own result is kept as soon as it is known: one that had already finished is no longer reported as stopped after 30 minutes. A notice that fails for another reason is retried less and less often.
