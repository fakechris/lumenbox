section: Fixed
inv: INV-2636

A long-running conversation no longer loses its early work to repeated summarising. A summary that has been folded four times is now sent to the agent as it is, ahead of a fresh summary of what came after, instead of being paraphrased again on every later pass while the copy meant to be kept was never sent. Conversations already past that point stop compounding at their next compaction; what earlier passes lost is still in the record, where the agent can read it back.

- The note telling an agent that earlier history can be read back now gives the number of entries out of view, not the size of the last summarising pass.
