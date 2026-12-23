section: Fixed
inv: INV-3474

A coding engine working on an agent's behalf lost its access to the agent's tools without being told why: when the work was cancelled, the agent paused, a tool server replaced, or the time allowed ran out, its next call was answered as if it had never been allowed, and it tended to conclude the whole task was unauthorised. It is now told the recorded reason. Nothing is reopened by this, and a caller that never held the access learns nothing.
