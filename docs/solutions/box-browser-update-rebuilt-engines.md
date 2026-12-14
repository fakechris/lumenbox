---
module: docker/box
tags: [build, docker, chromium, engines, layers]
problem_type: best-practice
found: 2026-12-14, INV-3088
---
# A Chromium update rebuilt every engine and the desktop above it

**Symptom.** A release whose only change was a Debian Chromium security fix sent users new desktop-app, Python, uv and engine layers. The layers were large, though none of their contents had changed.

**Cause.** Chromium was the fourth layer of `runtime`, and every engine stage was `FROM runtime`. A new Chromium lock invalidated every later `RUN`, including each engine's `npm install`. That reinstall writes the same files with new times, so `COPY --link` from the engine stage produced a new blob.

**Fix.** One digest, `FROM debian@sha256:… AS debian-base`. The apt groups stay on one chain (`system` → `runtime`), which is what `scripts/box-apt.mjs`'s cumulative resolution assumes. Chromium is the last `runtime` layer, after Python and uv. Its policy file is written in a layer before it. Engines build `FROM engine-build`: `debian-base` plus Node's `/usr/local/bin` and `/usr/local/lib/node_modules`, copied by content from `system`. A rerun of the Node step yields the same files, so the engine installs stay cached. Never add a `RUN apt-install` outside that chain. A group resolved on top of packages its stage does not have would install unverified dependencies.

**Verify.** `node --test scripts/box-release.test.mjs` checks the stage graph, the group order and the browser checks. On each architecture, `node scripts/box-layer-lab.mjs <arch> transfer.json` (the Box registry transfer lab workflow) rebuilds the Chromium group alone. It asserts that every layer before its lock, the four engine layers and hostd/boxd/package are unchanged. `chromiumOnly` records the new bytes, and `inv3086` the full vs default image. The report's `boundaries` say what the simulation leaves out.
