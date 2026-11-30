section: Upgrading
inv: INV-2394

- **`RunOnHost` is now `local_run`.** On the desktop app, the working directory you typed for host commands (Settings → Sandboxes, `hostExec.cwd`) is moved, once, into a folder the default agent may change, and the switch "Let agents use this computer" is turned on; that agent is offered `local_run` instead of `RunOnHost`, and a call by the old name is answered as `local_run`. Agents without a folder keep `RunOnHost` while `hostExec` is on. Both `RunOnHost` and `hostExec` are deprecated and may be removed from 0.6. A directory the folder picker could not connect (your home folder, a credential folder) is not moved, and the old setting keeps working.
- **Host commands, local MCP servers and the native environment's commands now have network** on a desktop install without an egress relay, through the app's own relay and the list of sites in Settings → 本机. A rule naming `RunOnHost` applies to `local_run` too.
