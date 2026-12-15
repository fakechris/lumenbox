section: Fixed
inv: INV-3153
Disconnecting a local folder clears its pending and unused approvals as well as standing permissions. Local grants use the folder recorded at approval time, and once-only limits survive restarts. Older exact grants with no recorded folder require confirmation again.
