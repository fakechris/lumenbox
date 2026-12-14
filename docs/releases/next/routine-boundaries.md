section: Security
inv: INV-3112, INV-3113, INV-3114, INV-3115, INV-3116

- Removing the last outbound declaration now requires owner confirmation to restore ordinary network access. Until approval, routine commands and checks run offline and tools that can transmit data stay restricted. Read-only routines need explicit permission to use remote queries or read other conversations.
- A blocked network request from a teammate or child marks the originating run blocked. A missing receipt tells the agent to verify delivery and prevents another attempt for that action and destination in the same run.
- Setting automatic continuations to zero disables them even in organizations that normally only receive limit alerts.
