section: Conversations
inv: INV-3405

The local record of model calls now also holds what each tool call took (time, state, result size, and time spent waiting for a person kept apart), what the conversation history is made of, what set the turn off, and where the context window and the compaction threshold come from. It holds numbers, categories and ids only, never text, commands or paths. Older records and calls that never finished stay marked as unknown.
