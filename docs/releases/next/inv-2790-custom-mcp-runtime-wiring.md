section: Fixed
inv: INV-2790

- Connected saved custom MCP servers directly into `Orchestrator`'s `McpManager` via a single `orchestrator.customConnectors` store (`customConnectorsToMcpConfigs`), resolving Bearer headers from Vault and preventing member-submitted stdio commands from executing on the host.
- Verified custom HTTP MCP connections and discovered tool lists server-side on save (reporting `error` on failure instead of hardcoding `connected`) and overlaid live `McpManager` statuses on `GET /api/apps`.
- Updated `Orchestrator.reloadMcp()` to revoke active MCP side-door routes only when servers actually started or stopped.
