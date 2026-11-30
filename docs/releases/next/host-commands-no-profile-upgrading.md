section: Upgrading
inv: INV-2408

- Host commands and this computer's native environment now find tools through the `PATH` your login shell builds, read once at start. After you edit your profile, restart LumenBox (or `agentbox host up`) for a new `PATH` to apply. A variable a command took from your profile is no longer set: pass it to the command, or grant it as a secret for that call.
- A hook in `~/.agentbox/hooks.json` that read a variable from the environment LumenBox was started with now has to name it: add `"passEnv": ["NAME"]` to that hook's entry (`{"type": "command", "command": "…", "passEnv": ["GITHUB_TOKEN"]}`). `PATH`, `HOME`, the locale, the proxy variables and `CLAUDE_PROJECT_DIR` are always set.
