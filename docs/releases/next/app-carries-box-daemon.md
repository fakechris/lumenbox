section: Fixed
inv: INV-2390

The installed app now carries the box daemon that runs this computer's native environment. 0.4.15 was packed without it, so a machine registered as an organisation's node never offered its native environment, and only the node's own log said why. When a node's box does not start, for this or any other reason, the organisation's Settings → Boxes now lists it as "did not start" with the reason, until it starts. `agentbox host up` says the same plainly when the daemon is missing.
