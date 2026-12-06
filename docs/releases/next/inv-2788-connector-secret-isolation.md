section: Security
inv: INV-2788

- Hardened custom connector secret handling: members can only reference Vault secrets they exclusively own, removing a connector only deletes Vault secrets created by that connector when no other connector references them, and connector Vault IDs are now scope- and sandbox-isolated (with automatic migration of legacy IDs) so same-name connectors never collide or overwrite each other.
- URL credentials (`user:pass@`, secret-like query parameters) and secret CLI arguments in custom MCP configurations are now stripped into Vault before persistence and omitted from API responses and UI cards.
- `POST /api/apps/custom` now enforces the same member policy, risk acknowledgement, and personal-sandbox checks as `POST /api/apps/mcp/save`, and member connector mutations are recorded in the administration ledger.
