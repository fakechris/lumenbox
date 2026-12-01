section: Fixed
inv: INV-2550

Messages keep their place when live updates and conversation reloads arrive in different orders, and reconnecting restores the conversation without reviving discarded drafts.

Earlier-history reads finish after an in-flight read, Send now stays pending across snapshots, and delivered Tells keep their background status and tool-call position.
