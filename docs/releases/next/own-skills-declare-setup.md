section: Upgrading
inv: INV-2746

- Every skill in a sandbox can now say what it needs — not only the ones your organisation publishes. A skill an agent wrote, one a template brought, or one a tool installed with itself may declare its program (`install:` and `installed:`) and a sign-in (`sign_in:`, `sign_in_start:`, `signed_in:`). LumenBox checks them when the sandbox connects, so after a rebuild that lost the program the agent is told the exact install line on its next turn — a scheduled run included — runs it, and is not told again once the check passes. Your own sandbox's skills need no agreement first; your organisation's still do.
- What the agent is told now separates three cases: not installed (the agent installs it), not signed in (only you can; the agent starts the sign-in, gives you the link or code, and waits), and not permitted (a `signed_in:` check that exits 77: your account lacks access, and an Admin has to grant it).
- The skill-writing guide and taught skills now declare a program and its sign-in this way instead of installing it on the fly.
