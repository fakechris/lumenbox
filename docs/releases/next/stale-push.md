section: Fixed
inv: INV-3218
Editing a webhook or listener no longer leaves old events blocking new ones. Automations shows queue size and the oldest wait. Skipped events retain their reason in run history. A temporary catalog outage keeps events queued. Age alone never expires them.
