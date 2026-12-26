section: Model providers

- **Claude reuses the conversation from its prompt cache.** Until now only the instructions at the front of a request were marked for caching, so a conversation with Claude was paid for again in full on every call, which added up most in long turns with many tool calls. The conversation is now marked too, and what changes from turn to turn goes after it instead of before it. The same holds for a custom model with prompt caching turned on in its settings. Nothing to set.
