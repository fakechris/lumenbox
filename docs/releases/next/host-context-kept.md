section: Model providers

- **Long conversations reuse much more of the provider's prompt cache.** On models that cache by themselves (DeepSeek, MiniMax, OpenAI and most compatible endpoints, over either API format), the plan, memory and roster sent beside a message used to be taken out again on the next turn, which made the provider read about one earlier turn from the start each time. They now stay where they were sent, and a later message carries only what changed. Nothing to set. Another person's turn is never sent what yours was shown, and what is removed from memory is not sent again.
