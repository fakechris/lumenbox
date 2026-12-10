---
module: box
tags: [docker, architecture, release]
problem_type: runtime-error
found: 2026-11-20, INV-1961 (0.4.5)
---
# A single-platform box image restart-loops on a different architecture

**Symptom.** On amd64, `fakechris/lumenbox:0.4.5` restarts with `exec /usr/local/bin/box-init: exec format error`.

**Cause.** The published image is linux/arm64 only. Docker can create its container on an amd64 engine, but cannot execute its entrypoint natively.

**Fix.** Before creating a box or its gate, compare the local image platform with the Docker server platform. Refuse known mismatches; unavailable inspections retain the previous behavior. From a checkout, run `npm run build:image` (requires the Go toolchain), then `agentbox box up --recreate`, or select a release image publishing the server's platform. Release publishers use `npm run push:image`: Buildx publishes linux/amd64 and linux/arm64 together, with a watchdog compiled for each. The release gate refuses a tag missing either platform.

**Verify.** Compare `docker image inspect --format '{{.Os}}/{{.Architecture}}' fakechris/lumenbox:0.4.5` with `docker version --format '{{.Server.Os}}/{{.Server.Arch}}'`. On a mismatch, `agentbox box up` must refuse with both platforms and install instructions, leaving no new container in `docker ps -a`.

## A wrong-platform tag of the published name is already here (INV-2896, 0.4.28)

**Symptom.** Settings → Sandboxes says `fakechris/lumenbox:0.4.28 · the new image is ready`, Apply update fails with `Cannot start image …: its platform is linux/amd64, but the Docker server platform is linux/arm64`, and no pull was tried — although the registry publishes linux/arm64 for that tag.

**Cause.** "Is the image here?" was answered by the tag alone (`imageState().needsPull`, `ensureLocalImage`). A release run on an Apple Silicon machine leaves a single-platform `fakechris/lumenbox:<version>` (and `<version>-amd64`) in the local Docker, and the published name then reads as already present. The platform check came after that and could only refuse; its advice (build locally, or use another image) pointed away from the one-line fix.

**Fix.** An image that is here but made for another platform than the Docker server runs counts as not usable here:
- `imageState().needsPull` is true for it, and Settings → Sandboxes says it has to be downloaded first (`imageWord` puts `needsPull` before "ready", also while a box runs).
- `ensureLocalImage` pulls it again, for the server's platform, before the platform check, on both the new-box and the `--recreate` path (`BoxManager.readyImage`); the old container is still removed only after the pull has worked. A pull that fails leaves the box and every local image alone, and the error names both the platform problem and why the pull failed.
- `BoxManager.pull` always asks for the server's platform (`--platform linux/arm64`), so `DOCKER_DEFAULT_PLATFORM` or an earlier local tag cannot bring back another one.
- A pull that fails with `no matching manifest` / `does not provide the specified platform` is reported as "the registry has this tag, but no image for this Docker server's platform", not as a missing tag or a silent network.
- The platform diagnostic leads with `docker pull --platform <server platform> <image>`; the checkout build stays as the second way.

A platform that cannot be read (either `docker` call fails or answers nothing) is still no mismatch.

**Verify.** On an arm64 Docker server: `docker pull --platform linux/amd64 <small multi-platform image>`, then `imageState` for it says `needsPull: true` and `box up` / `box up --recreate` pulls it again and ends with `docker image inspect` showing `linux/arm64`. Pointing the box at a locally tagged amd64 image whose name the registry does not have fails with both reasons and leaves the image in place. `src/box/docker.test.ts`, `src/box/box-update.test.ts` and `src/web/next-page-ui.test.ts` pin each of these.
