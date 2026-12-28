section: Fixed
Fixed custom encrypted relay connections (`wss://…`) in the personal Mac app so they actually open a TLS WebSocket instead of failing silently with a `ws://`-only error. The Phones settings row now reports distinct **Connected**, **Connecting…**, and **Connection failed** states (showing the error reason when unreachable) instead of the ambiguous "Connecting or offline" label.
