section: Upgrading
inv: INV-3086

- The sandbox image now comes with two coding engines, opencode and pi, and no longer bundles Claude Code or MiniMax Code. The two omitted layers accounted for about 109 MiB in the 0.5.3 arm64 image. Delegate still lists Claude Code and MiniMax Code. They are marked as not installed yet, and the agent asks you before it installs the pinned version into the work folder, where it stays across rebuilds and updates. Your model provider is the same whichever engine you use.
- Updating keeps your running work. A sandbox on an older image keeps the engines it had. If an earlier task used an engine the updated sandbox does not have, that task stays in the record. It is not rerun on another engine, and the agent tells you how to install the engine and carry on. To build an image that includes all four engines, set `LUMENBOX_RELEASE_ENGINES=opencode,claude,pi,mcode`.
