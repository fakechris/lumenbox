section: Fixed
inv: INV-2791

- Connected the Settings → Permissions "Ask before every step" (`always_ask`) preference directly into `PolicyGate` via a single `orchestrator.permissionsPrefs` store so selecting it immediately requires human approval before tool actions and switching back to `important_only` restores normal behavior.
