section: Security
inv: INV-2394

- A command run for one agent on this computer reads and writes only that agent's folders, although the app's native environment holds every agent's: each call narrows the daemon's folders to the agent's own, and never widens them (a folder connected read-only stays read-only).
- Commands on this computer reach only the sites in Settings → 本机 (by default the npm and Python registries and GitHub). Before this, with no egress relay configured, they had no network at all; an emptied list now means no site, not every site.
