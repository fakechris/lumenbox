section: Fixed
inv: INV-3486

When a background command finishes after you have started another request with its agent, the agent is now told: the notice is kept with the request that started the command and read when that request is taken up again. If you had already come back to that request, the notice opens a turn under it. Before, nothing was sent in either case and the notice was recorded as delivered.
