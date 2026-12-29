section: Fixed
inv: INV-3882
Two saves made one right after the other no longer leave the screen on the earlier one: scopes in Team settings, the agent that answers in chat channels, the recap preference and the stand-in models are read back when their saves overlap. Before, a later save of the scopes could then store the old value again.
