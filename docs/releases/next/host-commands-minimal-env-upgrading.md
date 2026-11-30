section: Upgrading
inv: INV-2404

- **A host command or local MCP server that relied on a variable from the app's environment no longer inherits it.** Grant it on purpose: for a host command, store it as a secret (Settings → Team → Secrets) and grant it to the agent — the command then asks for it by name (`RunOnHost`'s `secrets`); for a local MCP server, add it to the server's `env` block in `config.json` — `"env": { "GITHUB_TOKEN": "${GITHUB_TOKEN}" }` passes the server's variable by name without writing its value into the file. With `hostExec.sandbox: "off"`, `git push` over ssh no longer finds your ssh-agent; use an HTTPS remote with a granted token.
- **A shell session's saved directory and exported variables start fresh once.** The session file changed name, so one a previous version saved — which held the whole environment — is never read again.
