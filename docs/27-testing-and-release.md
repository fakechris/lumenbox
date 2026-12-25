<!-- doc: 27-testing-and-release
     title: Testing and release stability: ours, against OpenClaw and Hermes
     family: spec
     status: current
     domain: testing-and-release
     updated: 2026-12-14
-->
# Testing and release stability: ours, against OpenClaw and Hermes

Status: **written 2026-09-01**, after the owner asked how mature products build
their test data and mocks, and what guarantees a release. Both references were
read at source: OpenClaw (`~/source/claw/openclaw`, 1,799 test files, five
vitest configs) and Hermes (`~/sdcard/source/hermes-agent`, 3,297 pytest files
plus ~916 vitest). What follows is what they do, what we do, and the five things
that changed today because the comparison found them.

## What the audit cost us to learn — three live defects, found by building the checks

**1. Our test suite was writing into the live installation.** The orchestrator
opens its usage ledger off `agentboxHome()`, so `resume-integration.test.ts` had
been appending to the real `~/.agentbox/usage.jsonl` on every run — a person's
spend record, polluted by tests, silently. `resume.ts` already carried the scar
of this class ("how a sibling of this file wrote into a developer's home
directory from a test that had asked for no file at all"); the class was never
closed. Now `agentboxHome()` **refuses its default under `AGENTBOX_TEST=1`**.

**2. A test passed only because of a credential in the developer's shell.**
`compaction.test.ts`'s summary-routing test minted a client for a second wire
using whatever `MINIMAX_CODE_CN_API_KEY` happened to be exported. It would have
failed on any machine without the key. Now it sets its own fake one.

**3. The packaged CLI was broken on main, and every check was green.** The
catalog reads persona files from disk relative to its module; esbuild bundles
code, not data, so `dist/cli.js --help` died on `ENOENT … dist/catalog-data/experts/lin.md`
— for a day, since PR #14. `npm run build` exited zero the whole time, because
"the bundler was happy" and "the artifact runs" are different claims.

**And a fourth, from looking rather than building: CI had been red on `main` for
at least five consecutive pushes** (lint), and nobody — me included — had looked.
A gate whose failures nobody reads is not a gate.

## How the three of us build test data

| | Ours (before → after) | OpenClaw | Hermes |
| --- | --- | --- | --- |
| Runner | `node --test`, one flat run → **hermetic runner with an env allowlist** | vitest, 5 configs, custom parallel runner with per-file quarantine lanes | pytest via a custom runner, **`env -i` allowlist**, per-file subprocess isolation |
| Tiers | none → still none (open) | unit / gateway / extensions / e2e / live, split by *blast radius* not by style | unit / integration (marker-excluded by default) / e2e / docker / OS-specific / live |
| Vendor payload fixtures | a handful inlined as real captured strings (`meet_number`) | **none** — every payload is a developer's mental model | **none** meaningful (one normalized MCP `tools/list`) |
| Model fake | **one `fakeModel`, in `src/host/testing/`** — every site converted | one behavioural simulator swapping `fetch` (`test-helpers.openai-mock.ts`), used by one file | 72 files each redefining their own `_FakeOpenAI`; the one real fake is a **984-line OpenAI-compatible mock server** in the desktop e2e |
| Snapshots | none | **zero, deliberately** — replaced by committed-artifact diffs | **zero** — replaced by generated golden vectors with provenance stamps |
| Credential isolation | none → **allowlist strips everything unnamed** | deletes vendor tokens in setup, inverts for live runs | deletes 16 suffix patterns + ~110 names; import-time home sandbox |
| Network guard | **loopback only; anything else throws where it was called** | none — compensated by 46 `process.env.VITEST` branches in production code | none global; one package-scoped socket guard that asserts zero attempts at teardown |
| Live tier | none (open) | 13 files, gated on **flag AND credential** so a missing key skips rather than fails | 3 files + a branch-prefix Windows lane; **CI never holds a model key** |

Two things both mature repos do that are worth more than their size suggests:

**A shared contract assertion per pluggable interface.** OpenClaw's
`test/helpers/inbound-contract.ts` is twelve lines applied across six channel
adapters — adding a channel that does not satisfy it fails. It encodes the
invariant rather than the output, which is why it survives refactors that would
break any snapshot.

**Generated goldens with provenance and an `expect` field.** Hermes generates
`tests/conformance/vectors/*.json` through the real renderers, stamps the
generator commit into the file, and has a test that regenerates into a tmpdir and
diffs — failing with the exact regeneration command. Each vector declares
`parity | semantic | divergent`, so *intentional* divergence is data rather than
a red test.

Two things neither does, and we should not copy the absence of: **recorded
vendor payloads**. Both compensate with a live tier run against real credentials
by a maintainer. We have real credentials and a live installation on this
machine — which is exactly why our tests must not see them, and why a small
captured-payload corpus is the cheaper insurance for us than a live tier.

## What guards a release

### GitHub Actions (normal release)

After the version PR assembles the notes (step 0 below) and merges, open **Actions →
Release LumenBox → Run workflow**. Select the ref containing the version commit and enter the
version from its `package.json`, without the `v`. Don't create the tag first: the workflow
refuses an existing tag or GitHub release and targets the commit it built.

Leave **publish** off to create a draft GitHub release. The Linux preflight compares the
Box build context and pinned engines with the input hash on the published index. App version
and commit stamps do not trigger a rebuild. The image includes the Host bundle and its Web
resources, so changes to those files do count. An unchanged context reuses the verified
version and digest without publishing any tags. Select **refresh_runtime** to rebuild system
packages even if the inputs match.

Debian packages come from two sources (INV-3087, INV-3097). Packages inherited unchanged from the
base, for example libc6 when apt finds it sufficient, follow the pinned Dockerfile digest. Dependabot
checks for digest updates on its daily schedule. Review the distribution version on both platforms and
merge the update before releasing to include those fixes. A new digest invalidates existing receipts
and triggers a Box rebuild. A scheduled check alone does not deliver patches.

For packages apt needs to fetch, each release checks the available versions.
Before the preflight, one `apt-check` job per architecture runs on that architecture's own runner. Each
resolves every `RUN apt-install <group>` of the Dockerfile in the digest-pinned base against Debian's
signed indexes, with dependencies and security updates included (`scripts/box-apt.mjs`). Each writes
a lock per group under `docker/box/apt-lock/<arch>/`. A second release with the same packages has the
same inputs and reuses the Box, so an App-only release adds no Box bytes. A changed package, even only
a dependency, rebuilds from its own group, and the image installs exactly the locked versions after
checking each digest. When the check ran is recorded in a receipt that is not an input. A build refuses
a check over 24 hours old, and a check that cannot finish fails the release rather than passing as
unchanged. The pitfall and how to verify it: `docs/solutions/box-apt-lock.md`.

For new images, the workflow checks a Mac candidate before the first push. Native runners
publish both architectures using separate registry caches. A download estimate above 32 MiB
per architecture raises a warning. The first release without a prior input hash builds both
images and may require a large download. **New Docker Hub tags are pushed even for a draft.**
The final Mac build embeds the checked multi-platform digest and runs the package checks again.

The Linux image check runs the current Host client against the pinned v0.5.1 image,
then the stable and current clients against the candidate. Update the stable checkout SHA
and published image digest together in `image-build-check.yml` and `box-version-matrix.mjs`.
The matrix uses fresh volumes with test markers and stops the candidate to exercise rollback.
Each architecture uploads its own matrix report.

The Box registry transfer lab starts a fresh BuildKit node for each sample. Only the
baseline exports cache. The daemon and single-engine samples import it, the cold build
starts without it, and refresh ignores it. The App-only sample exercises the planner.
The report counts verified compressed layer bodies missing from the baseline, excluding
HTTP headers, manifests and configuration. This measures the cost with the original layers
retained. Client eviction or a registry mirror can change the cost on a particular installation.
No published tags are modified by these checks.

A macOS runner builds and ad-hoc signs the Apple Silicon DMG and ZIP,
without an Apple account or any Mac secrets. `release-check` verifies the app, its DMG and ZIP,
and skips only the notarization check. The public workflow always uses
ad-hoc signing and has no Developer ID or notarization option. **Never use the company
Developer ID (team `A69VRB2X6U`) for public releases, on GitHub or on a local Mac.**

Ad-hoc signature verification and upgrade continuity do not prove Gatekeeper acceptance for
a browser download. Publish the [installation limits for personal and managed Macs](37-onboarding.md#1-install-the-app)
with the release.

The release includes one Apple Silicon DMG, one ZIP, their `SHA256SUMS`, and
`third-party-licenses.txt`. Use a non-publishing candidate build for upgrade/downgrade
acceptance (step 4); do not use the release workflow as a dry run. The cloud workflow rebuilds
the installers. Claim that the exact release installer passed the upgrade only if its checksum
matches the tested candidate's or the release installer itself was tested. Set **publish** only
if intentionally publishing immediately after the automated checks; it does not run the
upgrade/downgrade acceptance run.

One-time setup in **fakechris/lumenbox → Settings → Secrets and variables → Actions → Secrets →
New repository secret**:

| Repository secret | Value |
| --- | --- |
| `DOCKERHUB_USERNAME` | Docker Hub account that can push to `fakechris/lumenbox`. |
| `DOCKERHUB_TOKEN` | Docker Hub → Account settings → Personal access tokens: create a token with Read & Write access. Use the token, not the account password. |

The public workflow has no macOS signing or notarization credential inputs. Internal/local
Developer ID build guidance is documented separately under step 3 below; it is not an option
for public GitHub releases.

The four full-release engine versions live in the checked-in
`docker/box/engine-versions.json`; the release workflow and no-push architecture check read
that same lock. No Actions variables are needed for engine versions. Update the lock in a
reviewed change before dispatch. No GitHub token needs to be added: GitHub provides one, with
write access limited to preflight (to see drafts) and the final release job. Reduced-engine
images for separate tags or repositories still use the fallback procedure.

### Release order and local fallback

The order a release goes out in, mechanical since INV-858 (2026-09-29, after 0.3.0 shipped
installers with three packages in node_modules and every new user's first launch died):

0. **The notes are assembled in the version pull request** (INV-2375). Between releases every pull
   request that changes what a user runs adds one fragment, `docs/releases/next/<slug>.md` (format
   and sections in `scripts/release-notes.mjs`; the rule in AGENTS.md), or one saying
   `section: none` and why; CI's `check` job fails a pull request or a merge-queue group that has
   neither. The version pull request bumps `package.json`, runs
   `node scripts/release-notes.mjs --assemble <version>`, which writes `docs/releases/v<version>.md`
   in the fixed section order and removes the fragments it consumed, and
   `node scripts/release-notes.mjs --missing v<previous>`, which lists merged commits since the last
   tag that changed what a user runs and carried no note; each is written up or judged noteless
   before the notes go out. The person writes every `[TO WRITE AT RELEASE: …]` — the headline, the
   first paragraph, the upgrade line, the download and image lines — and `release:check` refuses the
   notes while one remains, or while a fragment is left over (`RELEASE_CHECK_SKIP_FRAGMENTS=1`, which
   CI sets, since fragments accumulate on `main` by design). An accumulating `v<next>.md` from before
   fragments is tolerated by `--check` and folded in by `--assemble`.
1. **Build and push the image first**: set `LUMENBOX_RELEASE_IMAGE=1`, then
   `npm run push:image` (needs Go, Docker Buildx and `docker login`). The build reads all four
   pins from `docker/box/engine-versions.json`. It builds both watchdog binaries and publishes `fakechris/lumenbox:<version>`
   and `:latest` as linux/amd64 + linux/arm64 manifests using the `lumenbox-release`
   docker-container builder. Cross-platform builds need binfmt/QEMU or native builder nodes.
   `npm run build:image` remains a single-platform local developer build, not a release push.
   **Behind a proxy** (INV-2014): BuildKit in a docker-container builder does not inherit the
   Docker daemon's proxy, so `docker pull` works while the build fails at the base image (TLS
   handshake timeout, EOF). A newly created `lumenbox-release` builder takes the daemon's
   HTTPProxy, HTTPSProxy and NoProxy from `docker info`; one created before without them is named
   in the output — `docker buildx rm lumenbox-release` and push again. The buildx client fetches
   its registry token itself, through the `HTTPS_PROXY` of the shell that runs `npm run push:image`,
   so export it there too when the token request is what times out.
   **A release that carries fewer engines says so** (INV-2201): `LUMENBOX_RELEASE_ENGINES`, a
   comma-separated list of `opencode`, `claude`, `pi`, `mcode`; unset means all four, which is
   every release so far. A commercial build is `LUMENBOX_RELEASE_ENGINES=pi` with only
   `PI_VERSION` exported — Claude Code may not be redistributed, and the other engines are
   installed by the operator under their own licences (docs/106 §3). The build refuses a pin
   for an engine the declaration leaves out, so a `CLAUDE_CODE_VERSION` still exported from the
   last full build stops the build instead of going into the image. Export the same variable
   for step 2: `release:check` then requires exactly the declared engines in the published
   image's `/etc/lumenbox/contract.json` — a declared engine missing fails, and so does an
   engine nobody declared. Publish such an image under its own repository or tag
   (`--image`, `AGENTBOX_IMAGE_REPO`), never over the full one.
   Local fallback builds without a packaged Box pin still pull the package version tag.
   Publish that tag before distributing those builds.
2. **`npm run release:check`**, which now also refuses to bless a release whose packaged
   zips do not carry the full production dependency closure, whose third-party licence list
   (`dist/third-party-licenses.txt` and `.json`, written by `npm run build:licenses`, which
   `npm run build` runs) is missing, for another version or short of a package in that closure or
   Electron, whose zips do not carry that list, which has no `SECURITY.md` naming a private way to
   report (docs/106 §5 R10), whose dmg is missing beside a
   zip, whose image carries other engines than the release declares, or whose image tag is absent from Docker Hub or lacks either Linux architecture (skippable with
   `RELEASE_CHECK_SKIP_IMAGE=1`, which CI sets — the gate belongs to the publishing machine).
   **And it walks a whole conversation on the real page** (INV-2388): `npm run walk`
   (`scripts/conversation-walk.mjs`), which `release:check` runs and refuses to pass without, in
   Chinese and in English at once. 0.4.14 shipped with `[object Object]` in the working line,
   typed messages missing from the thread and a scrambled order while every unit test and the
   first-install acceptance were green: nothing had walked a back-and-forth piece of work. The
   walk does, on the real server with a temporary home, a scripted model (`scripts/lib/walk-script.mjs`)
   and headless Chromium on loopback, and reads the page's text and structure at each step
   (`scripts/lib/walk-steps.mjs`): a message and the working line (and after a reload mid-turn),
   Stop mid-stream, an AskUser question answered by typing, a "Please do" request that typing does
   not settle and a Reply that does, a "Please tell me" request settled by the next message, a
   consent allowed once (and after a reload) and one refused with a reason, a result sent back
   and accepted, two messages sent while busy (and after a reload), "Remind me later" and the card
   coming back, three things waiting at once, a command on this computer with its two kinds of
   "always", a drawing in a reply and its correction, and the new-agent panel beside another sandbox's agent. Every step also holds: each
   typed message is exactly one of the person's bubbles, in order; no `[object …]`, `undefined`,
   `NaN`, raw key or raw JSON outside code; no English sentence on the Chinese cards and lines;
   the waiting entry sits between the thread and the composer under its folded cap with half the
   window left to the thread; "Needs you" equals what waits. A failing step prints what was
   expected and what was seen, and leaves its screenshot, page text, the board and the server
   log in the run directory. A defect the walk sees and that is already reported is said as
   `KNOWN` in the step that sees it (`known:` in the step table) and does not fail the run; once
   fixed, the step passes plainly and the `known:` line goes. `RELEASE_CHECK_SKIP_WALK=1` only
   where another step ran it: CI walks it in two jobs beside the layout check (`--part 1/2`, `--part 2/2`,
   INV-3539), and `walk-parts` fails unless every step ran in one of them and only one, in each language.
   The second half begins at the step marked `partStart`, on a fresh server, so a step from there on may
   not need what an earlier one left behind. What the two halves do not check: that the first half's
   messages are still there, once and in order, through the second half. Only the walk in one piece holds
   that, which is `npm run walk` without `--part` and what `release:check` runs. To see that
   it still catches what it was written for, run it against the 0.4.14 tag with
   `npm run walk -- --root <a detached worktree of v0.4.14 with node_modules linked>`.
3. **Build the app** (`npm run dist:mac`, …), and upload only artifacts the check above
   saw. Overriding `AGENTBOX_DIST_DIR` points the check at a candidate directory. The
   dist scripts write the third-party licence list again from the tree being packed, which
   electron-builder then packs as `dist/third-party-licenses.txt` (publish it beside the
   installers too), and stamp the short commit into the packaged `package.json` (`buildCommit`),
   which is the version line's only source on a machine with no `.git` (INV-876).
   **Public macOS releases are ad-hoc signed and are not Apple-notarized.** The public workflow
   must bind no Developer ID or notarization credentials and sets `LUMENBOX_MAC_SIGNING=adhoc`
   for both `dist:mac` and `release-check`. `scripts/dist.mjs` uses an empty temporary keychain,
   disables identity auto-discovery, and passes electron-builder the ad-hoc identity (`-`). The
   release check still verifies every app and the app inside each dmg; do not add quarantine-removal
   commands or relax the signature check. Gatekeeper may block the first open; the
   [installation guide](37-onboarding.md#1-install-the-app) explains where to get help on
   personal and managed Macs. Make `SHA256SUMS` only after validation.
   **Internal Developer ID builds only (local; not through the public GitHub workflow):** with
   `APPLE_KEYCHAIN_PROFILE=lumenbox`, electron-builder notarizes and staples each `.app`, and
   `scripts/dist.mjs` submits each signed dmg to the notary service and staples it. `release:check`
   requires `stapler validate` and `spctl --assess` unless `RELEASE_CHECK_SKIP_NOTARIZE=1` is set
   for a build that will not be published. Make `SHA256SUMS` after stapling.
   **A local build on one Mac (not through the public GitHub workflow):** `LUMENBOX_MAC_SIGNING=self-signed`
   signs the app with a certificate this machine makes once and keeps
   (`~/Library/Keychains/lumenbox-local.keychain-db`, the identity `LumenBox Local Code Signing`,
   trusted for this user only). The reason is the code identity: macOS records a login item
   against the identity of the app that registered it, an ad-hoc signature has only the cdhash of
   that exact build, and so every update that registered itself left another row in Login Items —
   one row per version, each with the same name and the same path, each removed on its own. A
   certificate carries the same requirement in every build (`identifier "io.lumenbox.app" and
   certificate leaf = H"..."`), so the system updates one record and keeps one row. Measured on
   macOS 14.6: two builds under an ad-hoc signature left two rows, two builds under this
   certificate left one. electron-builder's identity lookup accepts only Apple's certificate
   names, so the local certificate is applied by the sign hook (`electron/mac-local-sign.mjs`).
   This build is not notarized, says it runs on this machine and nowhere else, and is not a
   release.
   **The signing identity is checked always, and cannot be skipped** (INV-2309). After a `--mac`
   build, `scripts/dist.mjs` reads every built app and the app inside every dmg with
   `codesign --verify --deep --strict` and `codesign -dv --verbose=2`, and fails unless each
   verifies and matches the configured identity. `LUMENBOX_MAC_SIGNING=adhoc` requires
   `Signature=adhoc` with no signing authority; `self-signed` requires the local certificate's
   authority; `developer-id` requires a Developer ID Application
   authority for the team in `MAC_SIGNING_TEAM_ID` (not the company team). With no signing mode
   set, the local default still expects the internal team `A69VRB2X6U` and must not be published.
   Only that default permits `DIST_SKIP_SIGNING_CHECK=1`, for a local build that will never
   be published. `release:check` reads the same and has no switch to skip signing:
   `RELEASE_CHECK_SKIP_NOTARIZE=1` skips `spctl` and the stapler only, never the signature gate.
   A refusal names what was found (ad-hoc, another team, not signed, a bundle that does not
   verify). In Developer ID mode, one possible cause is that electron-builder could not reach
   the configured certificate; public ad-hoc builds must be fixed and rebuilt if their signature
   does not verify, never switched to a Developer ID identity. To confirm by
   hand before uploading, for each app and each dmg's app (`hdiutil attach -nobrowse -readonly`):
   `codesign -dv --verbose=2 <app>` must match the chosen signing mode;
   `codesign --verify --deep --strict <app>` must print nothing and exit 0; and once notarized,
   `spctl --assess --type execute -vv <app>` must say `accepted`.
   *The 0.4.12 incident (2026-11-28):* v0.4.12 was published with four mac packages that were
   ad-hoc signed (`Signature=adhoc`, `TeamIdentifier=not set`) and failed
   `codesign --verify --deep --strict` ("code has no resources but signature indicates they must
   be present"); every download opened as "LumenBox is damaged and can't be opened" until the
   release was put back to draft. The build had fallen back to ad-hoc signing, and release:check
   passed it because its only signature reading sat inside the notarization gate, which the
   publishing machine skips for want of notary credentials.
   One-time setup on the publishing Mac: an App Store Connect API key (Developer role, team
   A69VRB2X6U), its `.p8` kept outside the repository, stored once with
   `xcrun notarytool store-credentials lumenbox --key <AuthKey_ID.p8> --key-id <ID> --issuer <issuer>`.
   The secret then lives in the keychain; nothing in the repository or the build log names it.
4. **Before publishing: an upgrade run from the previous release** (INV-2209). The candidate
   dmg from step 3, checked against the sums about to be published, walked by
   `scripts/onboarding-e2e.mjs --upgrade-from <previous> --downgrade-check`: the previous release
   installed and used (key, box, a second agent, a conversation, a memory, a routine, a task, a
   file in each box volume), then the candidate started on that home and box, and every item read
   back, the format record checked, a new message answered; then the previous app started on the
   upgraded home must refuse it. "Data from the previous version loads unchanged" goes into the
   release note only after this passed. Runbook: [86](86-onboarding-acceptance.md).
5. **After publishing, a new user's first run on another Mac** (INV-1447):
   `scripts/onboarding-e2e.mjs` downloads the published DMG, checks it against SHA256SUMS,
   and walks no-Docker guidance → key in Settings → Start the box (a real first pull) →
   green dot → first reply, isolated from whatever already runs there. Runbook:
   [86](86-onboarding-acceptance.md).

| | Ours (after today) | OpenClaw | Hermes |
| --- | --- | --- | --- |
| CI gate | typecheck, lint, test-floor, build, **release-check** | typecheck/lint/tests; `release-check` **push-only, never on PRs** | 16-workflow aggregator, fail-open change classifier, SHA-pinned actions |
| Artifact check | **the built CLI is launched and must print usage**; no build-machine paths in the daemon bundle; base image digest-pinned *and* dependabot present; **packaged zips carry the full prod dependency closure, a dmg beside every zip, and the image tag live on Docker Hub** (INV-858) | `npm pack` contents asserted; the only real launch check is `openclaw --version` inside the built image | post-build smoke = 25 docker tests against the loaded image |
| Suite-shrink guard | floor 200 → **975, and staleness now reports itself every run** | none | structural: OS-marker lanes fail on "no tests collected" |
| Release script | none (open) | version alignment, appcast floors, pack contents — and **the gate itself is unit-tested** | a changelog formatter that gates on nothing |
| Self-heal | `agentbox box doctor` exists, not wired to updates | `doctor --non-interactive --fix` runs **automatically after every update** | `hermes doctor` / `hermes verify`, manual |

## A stable line (INV-2201, docs/106 §2)

`main` moves fast and promises one thing: data from the previous release loads. A **stable line**
is what somebody builds on. The promises of docs/106 §3 are made for stable lines only.

- **The branch** is `stable/0.N`, cut from a `main` release that passed the acceptance run
  ([86](86-onboarding-acceptance.md)). Its releases are tagged `0.N.z`. A new `N` is a new line.
- **It receives fixes only**: security, data loss, crashes, and a Stable interface that stopped
  working. No features, no prompt or behaviour tuning.
- **Fixes flow one way.** A fix is merged to `main` first, with its test, and then picked to the
  stable branch (`git cherry-pick -x`, in a pull request against `stable/0.N`). A fix that exists
  only on the stable branch is a fix the next line loses.
- **The stable branch is checked on its own**, never on `main`'s word: its own `npm test`, its own
  `npm run release:check`, and its own acceptance run, before a tag. Everything under "What guards
  a release" applies to it unchanged.
- **A line lasts 12 months** from its cut and overlaps the next by at least three.
- **No stored-data change inside a line.** The home's format number (docs/05 §2.0) does not move
  between `0.N.z` releases, so any `z` reads any other `z`'s home. Across lines it moves by numbered
  migrations, run in order at start after a backup; an older binary refuses a newer home.
- **Each line leaves a fixture behind.** Before the next line is cut, the last release of this one
  writes its home with `scripts/upgrade-fixture.ts` (run from that release's tag; the script says
  how) into `src/fixtures/home-<version>/`, and a test in `src/home-format.test.ts` opens it with
  the current code and reads it back. `home-0.4.9` is the first. A fixture is never regenerated:
  it is what that release wrote.

The fixture covers the home in the suite; the real upgrade — the previous line's app installed and
used, the candidate started on its home, box and volumes — is the acceptance run's upgrade mode,
step 4 of the release order above.

## What changed today

- `scripts/test-env.mjs` — an allowlisted environment for test runs (`TZ=UTC`,
  no credentials, `AGENTBOX_TEST=1`). `npm test` and CI both go through it.
- `agentboxHome()` refuses its default under test, naming the fix.
- `scripts/release-check.mjs` — launches the built CLI, refuses build-machine
  paths in the daemon bundle, and requires the base image to be digest-pinned
  **with dependabot watching it**, because a pin nobody moves is a CVE that ages.
- `scripts/copy-catalog-data.mjs` — runtime data ships beside the bundle that
  reads it, for both `dist/` and the image.
- The test floor is 986 and complains when it goes stale.
- CI is green again, and now runs the release check.
- `src/channels/fixtures/feishu-messages.json` + `feishu-corpus.test.ts` — 27 real
  shapes (INV-128, 2026-10-25; seven before), captured from the operator's tenant and
  sanitised, each with provenance and the outcome the receiver owes it; driven through the
  real receiver (`receiverFor`) with no credentials or network. `feishu-negatives.json`
  holds six synthetic refusals, labelled synthetic. Mutation-checked: flattening `post`
  content turns it red. Known gap: the corpus is the API-history shape (`mentions[].id` a
  string where the live event nests `open_id`); the test maps that one field.
- `scripts/public-content.mjs` (INV-1381) — every markdown file under docs/ plus README and
  AGENTS fails the suite on a local home directory, a tailnet or LAN address, a `*.ts.net`
  name, a non-placeholder email, or an internal host name listed (as a SHA-256 hash) in
  `scripts/public-content.json`. Ticket ids stay allowed. The first run cleaned twelve docs;
  git history still holds the old text.
- `scripts/test-network-guard.mjs` — loopback only, everything else throws where
  it was called. The suite passes under it, which is the evidence that nothing
  was quietly reaching a vendor.
- `src/host/test-guards.test.ts` — the guards have their own tests, which double
  as proof the runner was used: run the suite the wrong way and they fail. The
  `test:raw` bypass is gone for the same reason.
- `src/host/testing/fake-model.ts` — one programmable stand-in for the client,
  replacing thirteen ad-hoc ones. It answers each call exactly once (a `respond`
  with side effects fired twice under the first draft), and knows the three
  surfaces the code actually uses: `stream`, `create` — the summariser's path —
  and raw stream events.

## Open, ranked

1. **A captured-payload corpus — Feishu done, DingTalk open.** 27 real Feishu shapes are
   in (INV-128). DingTalk has no history API a script can read; its stream events have to
   be recorded as they arrive, and none have been. Until an operator records a day of
   DingTalk traffic the DingTalk parsers stay pinned by hand-written literals and the
   adapter contract only. Still missing on the Feishu side: a `video_chat` message, a
   `share_chat`/`merge_forward`, and a live-event capture to replace the API shape.
2. **A contract assertion per adapter**, in OpenClaw's shape — one function every
   channel's tests must satisfy.
3. **Tiering and a live tier** — only once there is something a live run protects
   that the smoke suite does not. One live run now exists: `scripts/preset-matrix.mjs`
   (docs/84, INV-1359) runs every Delegate preset × configured provider × five scenarios
   against a dedicated box and writes a dated table; run it before a release that touches
   the presets, the relay, or the image's engines. Its first run found the image's
   root-owned npm cache (fixed, guarded by `release-check`).

## The network is denied twice (INV-1238, 2026-10-20)

`npm test` keeps a test off the network in two layers, and says which are in force on its
first line:

- **In the process**, `scripts/test-network-guard.mjs` refuses `fetch`, `http`/`https`,
  `net.connect` / `createConnection` / `Socket.connect` and `tls.connect` to anything but
  loopback and Unix sockets, naming the target in the error (`BlockedByTestGuard`). The patched
  builtins are synced to their ESM bindings, so `import { connect } from "node:net"` is caught
  too.
- **At the operating system**, `scripts/test-floor.mjs` runs the whole suite under macOS
  `sandbox-exec` (`deny network-outbound`, loopback and Unix sockets allowed) or a Linux network
  namespace (`unshare -rn`, only `lo` up). A `curl` or `git fetch` a test spawns fails there;
  `src/host/test-guards.test.ts` spawns one to prove it. Where neither is usable the runner prints
  `network: NOT denied by the OS — <why>` and goes on with the in-process layer alone; the
  self-test then reports the gap instead of asserting the deny. `AGENTBOX_TEST_NO_SANDBOX=1`
  switches the OS layer off on purpose. CI (Linux) has it on.

## The stable surface only grows (INV-2201, 2026-11-27)

What somebody outside may depend on — the Stable list of docs/106 §3 — is held the way the prompt
is: `surface-baseline.json`, one item to a line, checked by `npm run arch`
(`scripts/surface-ratchet.mjs`). It is read off the code, not kept by hand: the commands for
running an installation and their flags (from `src/cli.ts`'s dispatch), `AgentboxConfig`'s keys and
declared types, the variables `agentbox help` lists, the MCP side door's tools, input fields,
capability map and task states, the webhook authentication headers, skill frontmatter keys, rule
fields and the template format.

- **An addition fails until the baseline has it.** `node scripts/surface-ratchet.mjs
  --write-baseline` writes it, and the pull request adds a release note
  (`docs/releases/next/<slug>.md`): an addition is a promise from then on.
- **A removal or a changed type fails**, unless the item is in the deprecation list
  (`src/deprecations.ts`: what, since which line, what replaces it, removable from) and the
  release line has reached `removableFrom`. Only then does `--write-baseline` let go of the entry.
- **The deprecation list is the one place** "deprecated" is said. `agentbox web` reports at start
  any deprecated `config.json` key or environment variable the installation still uses; the
  release notes for a line are written from the same list.

Not held, so the tick is not read as more: exit statuses, the files `audit export` writes, HTTP
status codes, a flag read by a helper outside the command's own function, and the client API.

## npm CLI package (`@lumenopen/lumenbox`)

Publishing a GitHub Release (or manually dispatching `.github/workflows/npm-publish.yml` on `main`) builds the runtime bundle, stages it via `scripts/pack-npm.mjs` into `dist-npm/`, runs a `--help` smoke check, and publishes [`@lumenopen/lumenbox`](https://www.npmjs.com/package/@lumenopen/lumenbox) to npm using **OIDC Trusted Publishing** with Sigstore provenance (no `NPM_TOKEN` required):

- Re-run or publish a specific version manually: `gh workflow run npm-publish.yml --repo fakechris/lumenbox --ref main` (optional `-f version=X.Y.Z`; defaults to `package.json`).
- Root `package.json` remains unchanged for Electron packaging and existing release checks.
