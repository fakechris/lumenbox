---
module: release
tags: [boxd, host-box, node, electron-builder, packaging]
problem_type: runtime-error
found: 2026-11-29, INV-2390 (0.4.15)
---
# The packaged app carried no box daemon, so a node's native environment never started

**Symptom.** On an installed app registered as an organisation node, the organisation lists the node's Docker box but never its native environment. `node.log` says `<name>-native did not start: no box daemon at …/Contents/Resources/app/docker/box/boxd.cjs`. `find LumenBox.app -name boxd.cjs` finds nothing.

**Cause.** The native environment (`agentbox host up`, `agentbox node run`) spawns `docker/box/boxd.cjs` under the package root. That file is built (`npm run build:boxd`) and gitignored, and electron-builder's `build.files` did not name it, so every app was packed without it. The node runner only logged the failure on the node machine.

**Fix.** `build.files` names `docker/box/boxd.cjs`. `scripts/dist.mjs` builds it before electron-builder runs. `asar` stays off, so the spawned node process reads the file at the same path from a checkout and from `Resources/app/`. The path has one home, `BOXD_BUNDLE` / `boxdBundle()` in `src/box/headless-boxd.ts`. A node box that does not start is reported to the organisation (`failed` in `POST /api/boxes/register`), and `GET /api/nodes` lists it as `failed` / `DaemonDidNotStart` with the reason.

**Verify.** `npm run release:check`: "every packaged app carries the box daemon where the code looks for it, and it starts headless" reads the bundle out of each staged app and zip of this version, then starts it headless and asks `/health`. Without a dist-app it checks only the packing rule. Also `node --experimental-transform-types --test src/web/node-enrol.test.ts` (the failure appears in the organisation's list).
