section: Fixed
inv: INV-3601
- A message sent to an agent just before pressing Stop no longer starts the agent again once the stop has taken effect. It is kept in the conversation, and the agent reads it together with the next message the person sends. Before, whether it ran depended on the two falling in the same millisecond.
