section: Fixed
inv: INV-3108, INV-3109, INV-3110, INV-3111

- Routine shell commands can handle local data while host delivery awaits approval. Set `network: true` when a command requires network access. Use `$LUMENBOX_ROUTINE_STATE` for logs and cursors to keep the approved skill version stable.
- Read-only routines can use permitted observation tools. Other active routines can use the agent’s collaboration tools within their declared scope.
