section: Upgrading
inv: INV-2395

- If you run `agentbox host up`: a command there that read files outside the folders you gave it now fails with "Not readable from this box". Connect the folder for the agent in Settings → 本机, or restart with `agentbox host up <name> --repo <folder>:ro` (`:ro` for reading only). A private registry set in `~/.npmrc`, `~/.yarnrc.yml` or `pip.conf` is no longer seen from there, because those files carry tokens.
