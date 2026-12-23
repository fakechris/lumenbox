section: Fixed
inv: INV-3423

A request whose turn could not start (the sandbox did not answer, say) no longer goes on showing as "working" with nothing running until the next restart: it shows as waiting, with the reason, and the failure is in Needs you as before. A failed turn listed in Needs you is now cleared only when a later turn for the same work completes; before, any later turn in that conversation cleared it as "succeeded", including one cut off at a spending limit. A routine run whose ending the host cannot read is reported as "ended without saying how it went" and no longer counted as done.
