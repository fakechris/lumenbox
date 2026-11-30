section: Conversations
inv: INV-2421

- Stop sits where Send is: while an agent works and the message box is empty, the button is a square **Stop**; with words in the box it stays **Send**, and the message waits as "not read yet". Esc in the empty box stops too (after it has left a reply to a card). The bottom line's "Stop this turn" is gone.
- Stop reacts the moment you press it: the button reads "Stopping…" at once and the working line says which step it is waiting on. The agent's answer in progress is cut off, a wait on a background job ends, and a long shell command ends immediately and is killed when it would have carried on as a job — measured at under 100 ms where it used to take 8 to 58 s. Background jobs and delegated work the agent started keep running; what you sent while it was busy is read next; a long request the host was carrying on is paused rather than retried. The conversation keeps a line "Stopped · you · when".
- The same faster Stop applies to a chat's /stop and to the phone's stop action.
