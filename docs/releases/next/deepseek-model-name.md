section: Fixed
DeepSeek setups now use `deepseek-flash`, because DeepSeek announced that `deepseek-chat` and `deepseek-reasoner` would stop on 2026-07-24. A saved `deepseek-chat` or `deepseek-reasoner` is sent as `deepseek-flash`, so nobody has to pick again. `deepseek-flash` answers without thinking, as `deepseek-chat` did, and a saved `deepseek-reasoner` still thinks.
