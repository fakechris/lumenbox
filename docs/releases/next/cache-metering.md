section: Fixed
inv: INV-3556
- Cached input reported by an OpenAI-compatible address of your own is now recorded. Before, it was dropped unless the address was OpenAI's, and the usage record said the cache was unknown. The hit rate uses it; no cost is shown for it, because what such an address charges for its cache has not been checked.
- Cache writes reported by GPT-6 models are recorded as cache writes. Before, they were counted as ordinary input, so the cost shown was too low.
- Coding engines an agent delegates to are counted the same way as the agent's own calls. Before, input an OpenAI-style provider served from cache was counted twice, and usage from streamed Responses API calls was missed. Older records are left as they were.
