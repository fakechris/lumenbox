section: Conversations
inv: INV-2729

`browser_act` now runs a pre-dispatch actionability check before clicking, typing, or hovering, explicitly refusing hidden, disabled, read-only, off-viewport, or occluded targets (such as buttons covered by a cookie banner or modal) with the blocker's role, text, and ref instead of silently misfiring.
