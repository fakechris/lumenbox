section: Fixed
inv: INV-2974

Built-in routines that list their tools (morning brief, mention check, due commitments, daily security posture, nightly audit, morning sales brief, Friday report) can again end quietly when there is nothing to report, instead of sending a paragraph saying so to the chat. A routine's instructions now mention only the tools it actually has. A routine that limits its tools can always report how a run went and ask its owner for help. It can send a message to a chat only if its own tool list allows it. A fork started from a routine now gets the routine's request because the run is marked as a routine's, not because of how the routine's opening words are phrased.
