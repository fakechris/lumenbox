section: Automations
inv: INV-2653
A scheduled routine can name a check — `check: check.sh`, a script in the routine's own folder — that LumenBox runs in the routine's sandbox before each timed window. When the script says `skip`, no turn starts and the history shows one line, *Nothing new*; when it says `run: …`, the turn starts and is told what the script found. A window with nothing new no longer costs a model turn.
A check that fails (an error exit, more than 30 seconds, anything else on its last line) never silences the routine: the run starts anyway and says the check failed. Failing as many times in a row as pause a routine pauses it, with the reason.
A check is relied on only after you press *Try the check* on the routine's row and have seen it answer both `run` and `skip`; until then the routine's timed windows do not run and the row says why. Webhook calls, matching messages and *Run now* never wait on a check.
