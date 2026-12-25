section: The work panel
inv: INV-3590

- A coding engine's run now leaves a record of each model call it made through the host: when it began, how long it took, whether the provider failed it, and which tools the engine ran in between, matched by the provider's own id for each. A failed call is recorded with its tokens unknown and is not counted as usage. Tool arguments and results are not stored. Nothing shows these yet; the health figures are unchanged.
