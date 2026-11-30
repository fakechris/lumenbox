section: Security
inv: INV-2395

- Commands an agent runs in this computer's native environment (`agentbox host up`) now read only the folders connected for that agent, its own work and temp directories, the system's directories and the places common tools need to run (git's `~/.gitconfig`, nvm, cargo, rustup, uv…). Documents, Downloads and other repositories are refused, and so are token files such as `~/.npmrc` and `~/.cargo/credentials.toml`. A refused read names the path and says how to connect the folder.
