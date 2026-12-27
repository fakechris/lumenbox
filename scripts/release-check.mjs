/**
 * What has to be true of the *artifact*, not of the source, before a build is believed.
 *
 * `npm run check` proves the source typechecks, lints and passes its tests; the build step
 * proves the bundler exits zero. Neither proves the thing that ships runs — and the gap is
 * not theoretical: a bundle can be written, be non-empty, and throw on its first import
 * because a dependency was externalised that should not have been. OpenClaw's CI asserts
 * `test -s dist/index.js` and calls it a smoke test; the only check there that catches a
 * dead binary is the one that actually launches it in the built image.
 *
 * So this loads what was built and asks it to speak:
 *
 *   - the CLI bundle imports without throwing, and prints its usage
 *   - the box daemon bundle starts headless and answers its health, as this computer's native
 *     environment starts it
 *   - the daemon bundle contains no absolute path from this machine, which is how a
 *     bundle "works here" and dies in the container
 *   - the image's Dockerfile still pins its base by digest, so a rebuild is reproducible
 *   - the release notes for this version exist, have nothing left to write, and no note fragment
 *     or older accumulating file is left out of them (INV-2375)
 *   - the packaged app in dist-app/ carries the full production dependency closure, and a
 *     dmg exists beside every zip (the 0.3.0 installers shipped with three packages and
 *     crashed on every new user's first import — a green check above would not have seen it)
 *   - the packaged app carries the box daemon where the code looks for it, and that copy starts
 *     headless (0.4.15 packed none: every organisation node lost its native environment, INV-2390)
 *   - the third-party licence list exists for this version, names the whole closure and Electron,
 *     and is inside every packaged zip; SECURITY.md names a private way to report (docs/106 R10)
 *   - the image tag this app pulls at its version exists on Docker Hub, because a fresh
 *     install's first "Start the box" pulls exactly that tag (skippable per environment)
 *   - every macOS app, and the app inside every dmg or zip, of this version passes
 *     `codesign --verify --deep --strict` and matches the requested signing mode — with
 *     no switch, because 0.4.12 shipped ad-hoc signed past a skipped notarization gate (INV-2309)
 *   - every macOS app and dmg of this version is notarized and stapled, because Gatekeeper
 *     blocks a downloaded app that is not, and the build skips notarizing without a word
 *     when it has no Apple credentials (every release through 0.3.8; skippable per environment)
 *
 *   - a whole conversation walked on the real page, in both languages, reads right: every typed message is the
 *     person's bubble in order, no raw value or key, what waits sits above the composer and is counted once (INV-2388;
 *     `npm run walk`, skippable only with RELEASE_CHECK_SKIP_WALK=1 where another step ran it)
 *
 * Not here: anything needing a real box or an X server. `npm run smoke` covers those
 * in its disposable eval container and home and takes minutes — it belongs to a release, and this
 * belongs to every build that claims to be one.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assess, macArtifacts, macZipArtifacts } from "./notarization.mjs";
import { FRAGMENT_DIR, legacyNotes, PLACEHOLDER, readFragments, RELEASES_DIR } from "./release-notes.mjs";
import { SHIPPED_DEV_DEPENDENCIES } from "./third-party-licenses.mjs";
import { macSigningPolicy, signatureProblems, signingIdentity, signingRefusal } from "./signature.mjs";
import { boxdBundleRelative, extracted, packagedBundles, packingProblem, startsHeadless } from "./packaged-boxd.mjs";
import { publishedEngineContract, releaseEngines, releaseOnRequest, requireDeclaredEngines, requireReleasePlatforms } from "./image-release.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const { version, boxImage } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const boxVersion = process.env.BOX_VERSION ?? boxImage?.version ?? version;
const boxDigest = process.env.BOX_DIGEST ?? boxImage?.digest;
const imageOnly = process.argv.includes("--image-only");
const failures = [];
const note = message => console.log(`  ${message}`);

function check(name, run) {
  try {
    run();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}`);
    note(error instanceof Error ? error.message : String(error));
  }
}

/** The same, for a check that has to wait (a daemon started and asked). */
async function checkWaiting(name, run) {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}`);
    note(error instanceof Error ? error.message : String(error));
  }
}

if (imageOnly) {
  if (process.env.RELEASE_CHECK_SKIP_IMAGE === "1") throw new Error("--image-only cannot skip the image checks");
  checkEngineContract();
  checkPublishedTag();
  finish();
  process.exit(0);
}

check("the CLI bundle exists and is not a stub", () => {
  const path = join(root, "dist/cli.js");
  if (!existsSync(path)) throw new Error(`${path} is missing — run npm run build:cli`);
  const size = statSync(path).size;
  if (size < 10_000) throw new Error(`${path} is ${size} bytes, which is not a built CLI`);
});

check("the CLI runs and prints its usage", () => {
  // The real question — a bundle that imports a module the bundler externalised dies
  // here and nowhere earlier. `--help` is chosen because it exercises module load and
  // argument parsing without touching a box, a network or a config file.
  const out = execFileSync(process.execPath, [join(root, "dist/cli.js"), "--help"], {
    encoding: "utf8",
    timeout: 30_000,
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", AGENTBOX_TEST: "1" },
  });
  if (!/^Usage: lumenbox <command>/m.test(out)) throw new Error("usage text did not name the lumenbox command");
});

check("the ShowUI browser bundle exists (docs/79)", () => {
  // Not committed, built from src/; a release without it shows no cards and logs a 404.
  const path = join(root, "vendor/a2ui.js");
  if (!existsSync(path)) throw new Error(`${path} is missing — run npm run build:vendor`);
  const size = statSync(path).size;
  if (size < 100_000) throw new Error(`${path} is ${size} bytes, which is not the A2UI bundle`);
});

await checkWaiting("the box daemon bundle starts headless and answers its health", async () => {
  const path = join(root, boxdBundleRelative(root));
  if (!existsSync(path)) throw new Error(`${path} is missing — run npm run build:boxd`);
  const size = statSync(path).size;
  if (size < 10_000) throw new Error(`${path} is ${size} bytes, which is not a built daemon`);
  await startsHeadless(path);
});

check("no absolute path from this machine is baked into the daemon", () => {
  // A bundle carrying /Users/<somebody> works on the machine that built it and fails in
  // the container, at runtime, with a path nobody recognises.
  const text = readFileSync(join(root, "docker/box/boxd.cjs"), "utf8");
  const leaked = text.match(/\/(?:Users|home)\/[a-z0-9_.-]+\/[^\s"'`]{4,}/gi) ?? [];
  const real = leaked.filter(path => !path.startsWith("/home/box") && !path.startsWith("/home/hostd"));
  if (real.length > 0) {
    throw new Error(`build-machine paths in the bundle: ${[...new Set(real)].slice(0, 3).join(", ")}`);
  }
});

check("the box image pins its base by digest, and something unfreezes it", () => {
  // A tag can move under a rebuild; a digest cannot. Same rule the CI pins its actions by.
  const dockerfile = readFileSync(join(root, "docker/box/Dockerfile"), "utf8");
  const first = dockerfile.split("\n").find(line => /^FROM\s/i.test(line)) ?? "";
  if (!/@sha256:[a-f0-9]{64}/.test(first)) {
    throw new Error(`the first FROM is not digest-pinned: ${first.trim()}`);
  }
  // The half that is easy to forget: a pin with no updater is a security hole that ages
  // while looking deliberate. Asserted together, because they are one mechanism.
  const dependabot = join(root, ".github/dependabot.yml");
  if (!existsSync(dependabot)) {
    throw new Error("the base is pinned but .github/dependabot.yml is missing to move it");
  }
  const config = readFileSync(dependabot, "utf8");
  if (!/package-ecosystem:\s*docker/.test(config)) {
    throw new Error("dependabot does not watch the docker ecosystem, so the pin will rot");
  }
});

check("the box image hands npm's cache to the box user after the engines are installed", () => {
  // The engine installs run as root with HOME=/home/box, so npm's cache lands root-owned in the
  // box user's home; a runtime `Delegate install: true` then fails with EACCES (0.3.7, INV-1359).
  const dockerfile = readFileSync(join(root, "docker/box/Dockerfile"), "utf8");
  const lastInstall = dockerfile.lastIndexOf("npm install -g");
  const handover = dockerfile.lastIndexOf("chown -R box:box /home/box/.npm");
  if (lastInstall < 0 || handover < lastInstall) {
    throw new Error("docker/box/Dockerfile must chown /home/box/.npm to box:box after the last npm install -g");
  }
});

// ── the two gates 0.3.0 shipped without (INV-854 → INV-858) ─────────────────────────
//
// Everything above proves bundles built from this checkout load. Neither proved what
// electron-builder *packed* — and 0.3.0 published four installers whose app/node_modules
// held exactly the three top-level packages, so every new user's first launch died on the
// first import with a green check behind it. And once the app began pulling its box image
// at the package version, an app published before its image exists breaks every fresh
// install of that version on the first "Start the box" click.

// Overridable so a candidate directory can be checked — and so the negative path of this
// gate itself is runnable against a sabotaged copy rather than a rebuilt app.
const distDir = process.env.AGENTBOX_DIST_DIR ?? join(root, "dist-app");

/** Every non-dev package name the packaged app imports from, per the lock it builds with. */
function expectedPackagedPackages() {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const entry = name => lock.packages?.[`node_modules/${name}`];
  const expected = new Set();
  const queue = Object.keys(manifest.dependencies ?? {});
  while (queue.length > 0) {
    const name = queue.pop();
    if (expected.has(name)) continue;
    expected.add(name);
    for (const dep of Object.keys(entry(name)?.dependencies ?? {})) queue.push(dep);
  }
  return expected;
}

/** Top-level package names inside an artifact's app/node_modules, from `unzip -l`. */
function zipPackages(path) {
  const out = execFileSync("unzip", ["-l", path], {
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const names = new Set();
  for (const match of out.matchAll(/node_modules\/(@[^/\s]+\/[^/\s]+|[^@\s/][^/\s]*)\//g)) {
    names.add(match[1]);
  }
  return names;
}

check("every packaged app carries the full production dependency closure", () => {
  const zips = existsSync(distDir)
    ? readdirSync(distDir).filter(name => name.startsWith(`LumenBox-${version}`) && name.endsWith(".zip"))
    : [];
  if (zips.length === 0) {
    note(`no LumenBox-${version} zip in ${distDir} — nothing built to publish; gate skipped, but do not publish without it`);
    return;
  }
  const expected = expectedPackagedPackages();
  for (const name of zips) {
    if (boxDigest) {
      const packed = JSON.parse(execFileSync("unzip", ["-p", join(distDir, name), "LumenBox.app/Contents/Resources/app/package.json"], { encoding: "utf8" }));
      if (packed.boxImage?.digest !== boxDigest || packed.boxImage?.version !== boxVersion) throw new Error(`${name} lacks the verified Box pin`);
    }
    const packaged = zipPackages(join(distDir, name));
    const missing = [...expected].filter(pkg => !packaged.has(pkg));
    if (missing.length > 0) {
      throw new Error(
        `${name} is missing ${missing.length} packaged package(s), first few: ` +
          `${missing.slice(0, 5).join(", ")}. This is the 0.3.0 failure: an app whose ` +
          `node_modules holds ${packaged.size} top-level packages instead of the ` +
          `${expected.size} the app imports. Rebuild on a clean node_modules (npm ci, then dist).`
      );
    }
    note(`${name}: ${packaged.size} top-level packages, all ${expected.size} expected present`);
  }
});

await checkWaiting("every packaged app carries the box daemon where the code looks for it, and it starts headless (INV-2390)", async () => {
  // 0.4.15 packed none: an organisation node's native environment failed to start in every installed
  // app, and the source checks above were green. The packing rule is read on every run (CI too);
  // the artifacts only where they were built.
  const relative = boxdBundleRelative(root);
  const problem = packingProblem(JSON.parse(readFileSync(join(root, "package.json"), "utf8")), readFileSync(join(root, "scripts/dist.mjs"), "utf8"), relative);
  if (problem !== undefined) throw new Error(problem);
  const built = packagedBundles(distDir, version, relative);
  if (built.length === 0) return note(`the packing rule carries ${relative}; no LumenBox ${version} app in ${distDir} to read it from — gate skipped, but do not publish without it`);
  for (const app of built) {
    if (app.zip !== undefined && app.entry === undefined) throw new Error(`${app.name} carries no ${relative}: this computer's native environment cannot start from it. Rebuild with npm run dist:mac`);
    if (app.path !== undefined && !existsSync(app.path)) throw new Error(`${app.name} carries no ${relative}: this computer's native environment cannot start from it. Rebuild with npm run dist:mac`);
    const copy = app.zip !== undefined ? extracted(app.zip, app.entry) : undefined;
    try {
      await startsHeadless(copy?.path ?? app.path, app.runtime !== undefined ? { runtime: app.runtime } : {});
    } finally {
      if (copy !== undefined) rmSync(copy.dir, { recursive: true, force: true });
    }
    note(`${app.name}: carries ${relative}, and it starts headless`);
  }
});

// ── what a release owes the people outside it (docs/106 §5 R10, INV-2217) ─────────────

check("the third-party licence list names every component the app carries", () => {
  // Written by the build (npm run build:licenses) and by dist before packing; a release without it
  // ships other people's code with no notice of their licences.
  const listPath = join(root, "dist/third-party-licenses.json");
  if (!existsSync(listPath) || !existsSync(join(root, "dist/third-party-licenses.txt"))) {
    throw new Error("dist/third-party-licenses.txt and .json are missing — run npm run build:licenses (npm run build does)");
  }
  const list = JSON.parse(readFileSync(listPath, "utf8"));
  if (list.version !== version) throw new Error(`the list is for ${list.version}, this is ${version}: run npm run build:licenses again`);
  const listed = new Set(list.components.map(component => component.name));
  const missing = [...expectedPackagedPackages(), ...SHIPPED_DEV_DEPENDENCIES].filter(name => !listed.has(name));
  if (missing.length > 0) throw new Error(`not in the list: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""} — run npm run build:licenses on this tree`);
  const zips = existsSync(distDir) ? readdirSync(distDir).filter(name => name.startsWith(`LumenBox-${version}`) && name.endsWith(".zip")) : [];
  for (const name of zips) {
    const listing = execFileSync("unzip", ["-l", join(distDir, name)], { encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
    if (!/\/dist\/third-party-licenses\.txt\s*$/m.test(listing)) throw new Error(`${name} does not carry dist/third-party-licenses.txt: rebuild with npm run dist:mac`);
  }
  note(`${list.components.length} components listed${zips.length > 0 ? `, and every ${version} zip carries the list` : ""}`);
});

check("a security contact is published for private reports", () => {
  const text = existsSync(join(root, "SECURITY.md")) ? readFileSync(join(root, "SECURITY.md"), "utf8") : "";
  if (!/security\/advisories\/new/.test(text)) throw new Error("SECURITY.md is missing, or names no private way to report a vulnerability");
});

check(`the release notes for ${version} are assembled, written and leave no fragment behind (INV-2375)`, () => {
  // Assembled by `node scripts/release-notes.mjs --assemble <version>` in the version pull request.
  const notes = join(root, RELEASES_DIR, `v${version}.md`);
  if (!existsSync(notes)) throw new Error(`${RELEASES_DIR}/v${version}.md is missing: run node scripts/release-notes.mjs --assemble ${version}`);
  if (readFileSync(notes, "utf8").includes(PLACEHOLDER)) throw new Error(`${RELEASES_DIR}/v${version}.md still says "${PLACEHOLDER}": write those parts`);
  // Between releases fragments accumulate on main by design, so CI, which runs this on every push, skips this half.
  if (process.env.RELEASE_CHECK_SKIP_FRAGMENTS === "1") return note("RELEASE_CHECK_SKIP_FRAGMENTS=1 — unconsumed fragments not checked");
  const left = [...readFragments(root).map(f => `${FRAGMENT_DIR}/${f.name}`), ...legacyNotes(root, version)];
  if (left.length > 0) throw new Error(`not in the ${version} notes: ${left.join(", ")}. Run node scripts/release-notes.mjs --assemble ${version} again`);
});

check("every packaged dmg exists beside its zip (same staged app, same tree)", () => {
  // The dmg is produced from the same per-arch staged .app as that arch's zip, so the
  // closure check on the zips covers its contents; what this gate adds is that a dmg
  // exists to upload at all — half a release (zip-only) shipped silently once before
  // anyone noticed. Mount-and-verify per dmg would double the cost for that assurance.
  const files = existsSync(distDir) ? readdirSync(distDir) : [];
  const zips = files.filter(name => name.startsWith(`LumenBox-${version}`) && name.endsWith(".zip"));
  if (zips.length === 0) {
    note(`no artifacts for ${version} in ${distDir}; dmg gate skipped`);
    return;
  }
  const problems = [];
  for (const zip of zips) {
    const arch = zip.includes("-arm64") ? "arm64" : "x64";
    const dmg = arch === "arm64" ? `LumenBox-${version}-arm64.dmg` : `LumenBox-${version}.dmg`;
    const path = join(distDir, dmg);
    if (!existsSync(path)) {
      problems.push(`${dmg} missing for ${zip}`);
    } else if (statSync(path).size < 50 * 1024 * 1024) {
      problems.push(`${dmg} is ${statSync(path).size} bytes, which is not the app`);
    }
  }
  if (problems.length > 0) throw new Error(problems.join("; "));
});

function verifyEngineContract() {
  // Read from the image itself, not the build log: /etc/lumenbox/contract.json is what the
  // Dockerfile writes from its pins, so an empty field is an engine the box does not have.
  const repo = process.env.AGENTBOX_IMAGE_REPO ?? "fakechris/lumenbox";
  const image = boxDigest ? `${repo}@${boxDigest}` : `${repo}:${boxVersion}`;
  // What the release declared (LUMENBOX_RELEASE_ENGINES; opencode and pi when unset, the rest on
  // request, INV-3086). Read before the image is, so a mistyped declaration fails here even where
  // the image gate is skipped.
  const declared = releaseEngines(process.env);
  const onRequest = releaseOnRequest(process.env);
  const contract = publishedEngineContract(args => execFileSync("docker", args, {
    encoding: "utf8", timeout: 10 * 60_000, stdio: ["ignore", "pipe", "pipe"],
  }), image, { skipImage: process.env.RELEASE_CHECK_SKIP_IMAGE === "1", requireEngines: imageOnly || process.env.RELEASE_CHECK_REQUIRE_ENGINES === "1" }, note);
  if (contract === undefined) return;
  // No less and no more: an engine missing is the 0.3.7 box, an engine nobody declared is one that may not be shipped.
  note(`${image} carries ${requireDeclaredEngines(contract, declared, image, onRequest).join(", ")}; declared: ${declared.join(", ")}; on request: ${onRequest.join(", ") || "none"}`);
}

function checkEngineContract() {
  check("the image at this version carries the delegated engines this release declares, and no other (the 0.3.7 engine-less box)", verifyEngineContract);
}
checkEngineContract();

const signing = macSigningPolicy(process.env);
const identity = signingIdentity(signing);
check("every macOS app, dmg and zip of this version is signed with " + identity, () => {
  // Not skippable, and not by RELEASE_CHECK_SKIP_NOTARIZE either: the publishing machine sets that
  // on every release, which is how 0.4.12 shipped ad-hoc signed with no check reading it (INV-2309).
  const artifacts = [...macArtifacts(distDir, version), ...macZipArtifacts(distDir, version)];
  if (artifacts.length === 0) {
    note(`no macOS artifacts for ${version} in ${distDir}; signing-identity gate has nothing to read`);
    return;
  }
  const found = signatureProblems(artifacts, distDir, signing);
  if (found.problems.length > 0) throw new Error(`${signingRefusal(found)} Do not publish these artifacts.`);
  for (const foundIdentity of found.identities) {
    note(foundIdentity.artifact + ": Signature=" + foundIdentity.signature + ", TeamIdentifier=" + foundIdentity.teamIdentifier +
      ", Authority=" + foundIdentity.authority + ", verifies deep and strict");
  }
});

check("every macOS app and dmg of this version is notarized and stapled", () => {
  const artifacts = macArtifacts(distDir, version);
  if (artifacts.length === 0) {
    note(`no macOS artifacts for ${version} in ${distDir}; notarization gate skipped`);
    return;
  }
  if (signing.mode === "adhoc") {
    note("Ad-hoc signing — notarization gate skipped; Gatekeeper may block first open");
    return;
  }
  if (process.env.RELEASE_CHECK_SKIP_NOTARIZE === "1") {
    note("RELEASE_CHECK_SKIP_NOTARIZE=1 — notarization gate skipped (spctl and stapler only; the signing identity was still checked above)");
    return;
  }
  if (process.platform !== "darwin") throw new Error("macOS artifacts can only be assessed on macOS; set RELEASE_CHECK_SKIP_NOTARIZE=1 if this is not the publishing machine");
  const problems = [];
  for (const artifact of artifacts) {
    const verdict = assess(artifact);
    const name = artifact.path.slice(distDir.length + 1);
    if (verdict.ok) note(`${name}: notarized and stapled`);
    else problems.push(`${name}: ${verdict.problems.join("; ")}`);
  }
  if (problems.length > 0) {
    throw new Error(
      `${problems.join(". ")}. A browser download of this app is blocked on first open. Build with ` +
        "APPLE_KEYCHAIN_PROFILE set (docs/27), or RELEASE_CHECK_SKIP_NOTARIZE=1 for a build that will not be published."
    );
  }
});

function verifyPublishedTag() {
  if (process.env.RELEASE_CHECK_SKIP_IMAGE === "1") {
    note("RELEASE_CHECK_SKIP_IMAGE=1 — image gate skipped (CI has no business depending on the Hub per push)");
    return;
  }
  const repo = process.env.AGENTBOX_IMAGE_REPO ?? "fakechris/lumenbox";
  let body;
  try {
    // The Hub tags API, not `docker manifest inspect`: it answers without a docker
    // daemon or a login, which is the context a release check actually runs in.
    body = execFileSync(
      "curl",
      ["-fsS", "--max-time", "30", `https://hub.docker.com/v2/repositories/${repo}/tags/${boxVersion}`],
      { encoding: "utf8", timeout: 45_000 },
    );
  } catch (error) {
    const status = error?.status ?? "";
    if (String(status).includes("22") || /HTTP.*404/.test(String(error))) {
      throw new Error(
        `Docker Hub has no ${repo}:${boxVersion}. A fresh install of this app pulls exactly ` +
          "that tag on first start — build and push the image first (npm run build:image, " +
          "npm run push:image), then publish the app."
      );
    }
    throw new Error(
      `could not reach Docker Hub to confirm ${repo}:${boxVersion} exists (${error.message}). ` +
        "A release must not ship on an unverified tag: check the network, or set " +
        "RELEASE_CHECK_SKIP_IMAGE=1 only if you have verified the tag another way."
    );
  }
  const tag = JSON.parse(body);
  if (boxDigest && tag.digest !== boxDigest) throw new Error("Docker Hub tag no longer matches the packaged Box digest");
  if (tag.name !== boxVersion) {
    throw new Error(`Docker Hub answered with tag "${tag.name}" where ${boxVersion} was asked for`);
  }
  requireReleasePlatforms(tag, `${repo}:${boxVersion}`);
  note(`${repo}:${boxVersion} is on Docker Hub`);
}

function checkPublishedTag() {
  check("the image tag this app pulls exists on Docker Hub before the app ships", verifyPublishedTag);
}
checkPublishedTag();

// A whole conversation on the real page, both languages (INV-2388): 0.4.14 shipped with "[object Object]" in the working line
// and typed messages missing from the thread while every check above and the first-install acceptance were green. It needs
// a headless Chromium (`npx playwright-core install chromium`), and takes a minute or two; CI runs it in its own step.
await checkWaiting("a whole conversation walked on the real page reads right, in Chinese and in English (INV-2388)", async () => {
  if (process.env.RELEASE_CHECK_SKIP_WALK === "1") return note("RELEASE_CHECK_SKIP_WALK=1 — the conversation walk was not run here; run npm run walk before publishing");
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(process.execPath, ["--experimental-transform-types", join(root, "scripts/conversation-walk.mjs")], { cwd: root, encoding: "utf8", timeout: 600_000 });
  const lines = `${run.stdout ?? ""}${run.stderr ?? ""}`.split("\n").filter(line => /^\s*(FAIL|KNOWN)|^\s{7}\S|conversation walk:|known defect/.test(line));
  for (const line of lines) note(line.trim());
  if (run.status !== 0) throw new Error(`npm run walk failed (exit ${run.status ?? run.signal}); RELEASE_CHECK_SKIP_WALK=1 only where another step ran it`);
});

function finish() {
  console.log("");
  if (failures.length > 0) {
    console.error(`[release-check] ${failures.length} check(s) failed: ${failures.join(", ")}`);
    console.error("[release-check] The source may be fine; what would ship is not.");
    process.exit(1);
  }
  if (imageOnly) console.log("[release-check] the published image carries both platforms and the declared engines. OK.");
  else {
    console.log("[release-check] the built artifacts load and are pinned. OK.");
    console.log("[release-check] Still yours to run before shipping: npm run smoke, in its disposable eval box and home.");
  }
}
finish();
