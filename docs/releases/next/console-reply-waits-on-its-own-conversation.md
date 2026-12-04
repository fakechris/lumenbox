section: Fixed
inv: INV-2674
A message sent from the app or the phone no longer ends, ten minutes later, as "turn failed: Agents did not settle" with an error on the page because a routine, a background job or a paused colleague kept the rest of the installation busy. When the conversation belongs to a chat, the agent's reply is passed on there once that conversation is quiet, including a follow-up turn opened there meanwhile, and no longer waits for anybody else's work.
