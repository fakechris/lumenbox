section: Security
inv: INV-3418

A person added by an invite code, by approving a request from a chat, or on the People page is now kept under an id the installation makes, not under their first sign-in. A sign-in that later passes to somebody else no longer brings the first person's role or saved keys with it, and no save can put another person under an id somebody already has. Existing people keep their ids.
