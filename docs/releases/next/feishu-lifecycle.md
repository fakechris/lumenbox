section: Fixed
inv: INV-3170
Feishu now waits for the active connection's ready signal before recovering missed messages. Stopping a channel cancels pending connection attempts.
