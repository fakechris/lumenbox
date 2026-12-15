section: Fixed
inv: INV-3141
Shell commands can no longer skip approval after vault use based on command text. Explicit L3 and L4 sandbox tasks default to network isolation for ordinary commands. Set network to true to request online execution. Existing default-level tasks keep their network settings.
