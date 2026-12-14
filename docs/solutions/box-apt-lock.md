---
module: release
tags: [build, docker, apt, security, cache]
problem_type: best-practice
found: 2026-12-14, INV-3087
---
# A calendar build argument rebuilds the whole Box every week and still waits a week for a fix

**Symptom.** The first release of every week pushed a new runtime on both architectures, hundreds of
MiB per user, even when Debian had changed nothing the Box installs. Between those weeks, a Chromium
security fix waited for the next one.

**Cause.** `APT_EPOCH` (a seven-day interval) was a build argument. An `ARG` reaches every later
`RUN`, so a new value misses the cache for every layer after it, whatever Debian holds. The calendar
was standing in for the question "did any package we install change?", and it answered that badly
both ways.

**Fix.** Ask Debian directly, on every release, natively per architecture, in the digest-pinned base
(`scripts/box-apt.mjs resolve <arch>`, the `apt-check` job of the release workflow). Each
`RUN apt-install <group> …` of the Dockerfile is resolved against the signed indexes
(`apt-get update --error-on=any`, `Signed-By` sources, no `Release` without `InRelease`). The result
covers the packages apt would fetch, including dependencies it needs to install or upgrade.
Packages already satisfied by the base follow its separate digest update cycle. The resolver writes one
lock per group under `docker/box/apt-lock/<arch>/`. Each row holds the name, version, architecture,
.deb SHA-256, size and archive. The locks are build inputs, so the same resolution gives the same
`com.lumenbox.inputs` and reuses the published Box. The check time, index dates and digests go in
`receipt.json` beside them, which `boxInputs` leaves out. `apt-install` installs exactly the locked
versions and checks each .deb against its digest before dpkg sees it. A release build refuses a missing,
incomplete, tampered, snapshot or over-24-hour check. A failed check fails the release and is never read
as "no change". `refresh_runtime` still rebuilds without cache.

Do not add an `ARG` to the runtime stage for anything that changes with time. Do not let
`apt-get update` warnings pass: a partly fetched index resolves old versions and looks like "no change".

**Verify.** `node --test scripts/box-release.test.mjs scripts/image-release.test.mjs` exercises the
injected cases: two windows with the same packages reuse the Box, an indirect-only upgrade and a
Chromium security update each rebuild from their own group, and an unreachable index and a stale
check fail with what to do. On each architecture, run `node scripts/box-apt.mjs resolve <arch>` twice.
The lock files are byte-identical unless Debian published in between. Add `--snapshot <YYYYMMDDTHHMMSSZ>`
to pin the archive state; a release refuses such a lock. The Box registry transfer lab records the
second check as `samples.recheck`. In a built image, `/etc/lumenbox/apt-lock/<group>.lock` is the lock
it was built from: diff two images' locks to see what changed.
