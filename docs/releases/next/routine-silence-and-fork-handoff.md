section: Fixed
inv: INV-2974

Built-in routines that list their tools (morning brief, mention check, due commitments, daily security posture, nightly audit, morning sales brief, Friday report) can again end quietly when there is nothing to report, instead of sending a paragraph saying so to the chat. Any routine that lists its tools is now always offered the ones its own instructions tell it to use. A fork started from a routine now gets the routine's request because the run is marked as a routine's, not because of how the routine's opening words are phrased.
