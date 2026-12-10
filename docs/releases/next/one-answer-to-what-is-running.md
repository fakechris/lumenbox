section: Fixed
inv: INV-2850

An agent working in a chat thread, a routine or a fork is now shown as working: its row no longer reads as idle because nothing was running in its main conversation. When a colleague messages an idle agent, that agent's own conversation no longer shows a "working…" line that never goes away, with the send button stuck on Stop. A turn ending in one conversation no longer clears what the agent is doing in another, and a reply still being written there is no longer counted unread a second time.
