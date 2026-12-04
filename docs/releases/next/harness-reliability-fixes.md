section: Fixed
inv: INV-2720

- Wait briefly for configured MCP servers to finish tool discovery before `agentbox chat` starts its first turn, and keep `FindMcpTool` and `UseMcpTool` on the same live allowed-tool view when servers finish connecting mid-turn.
- Report `work_dir` from `boxd /health` and sync it on box connect so `DeliverFile` and box path guards follow custom `AGENTBOX_WORK_DIR` directories (INV-2723).
- Stop background job watches and MCP child processes when `agentbox chat` finishes, so one-shot invocations exit cleanly without orphan job wakes (INV-2722).
