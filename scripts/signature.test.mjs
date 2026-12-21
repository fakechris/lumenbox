/** The signing-identity gate (INV-2309): the verdict on what codesign prints, the dmg it mounts, and that nothing skips it. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { macSigningPolicy, signatureProblems, signatureVerdict, signingRefusal } from "./signature.mjs";
import { signingFailure } from "./dist.mjs";

const verified = { code: 0, output: "" };
// What codesign printed for the 0.4.12 arm64 app as published.
const noResources = { code: 1, output: "/x/LumenBox.app: code has no resources but signature indicates they must be present\n" };
const adhoc = {
  code: 0,
  output:
    "Executable=/x/LumenBox.app/Contents/MacOS/LumenBox\nIdentifier=Electron\nFormat=app bundle with Mach-O thin (arm64)\n" +
    "CodeDirectory v=20400 size=392 flags=0x20002(adhoc,linker-signed) hashes=9+0 location=embedded\nSignature=adhoc\n" +
    "Info.plist=not bound\nTeamIdentifier=not set\nSealed Resources=none\nInternal requirements=none\n",
};
// What it printed for a correctly signed app (0.4.11, installed).
const developerId = {
  code: 0,
  output:
    "Executable=/x/LumenBox.app/Contents/MacOS/LumenBox\nIdentifier=io.lumenbox.app\nSignature size=9066\n" +
    "Authority=Developer ID Application: Example Co., Ltd. (A69VRB2X6U)\nAuthority=Developer ID Certification Authority\n" +
    "Authority=Apple Root CA\nTeamIdentifier=A69VRB2X6U\nSealed Resources version=2 rules=13 files=7768\n",
};
const otherTeam = { code: 0, output: developerId.output.replaceAll("A69VRB2X6U", "Q7ZX4KJ2PL") };

test("a Developer ID app of the project's team that verifies deep and strict is accepted", () => {
  assert.deepEqual(signatureVerdict(verified, developerId), {
    ok: true,
    problems: [],
    causes: [],
    identity: { signature: "Developer ID", teamIdentifier: "A69VRB2X6U", authority: "present" },
  });
});

test("an explicit own-team signature must match the configured team, never the internal one", () => {
  const env = { LUMENBOX_MAC_SIGNING: "developer-id" };
  assert.throws(() => macSigningPolicy(env), /Set MAC_SIGNING_TEAM_ID/);
  assert.throws(() => macSigningPolicy({ ...env, MAC_SIGNING_TEAM_ID: "A69VRB2X6U" }), /internal builds only/);
  assert.throws(() => macSigningPolicy({ ...env, LUMENBOX_MAC_SIGNING: "" }), /must be adhoc, self-signed or developer-id/);
  const policy = macSigningPolicy({ ...env, MAC_SIGNING_TEAM_ID: "Q7ZX4KJ2PL" });
  assert.equal(signatureVerdict(verified, otherTeam, policy).ok, true);
  assert.match(signatureVerdict(verified, developerId, policy).problems[0], /not Q7ZX4KJ2PL/);
  assert.equal(signatureVerdict(verified, adhoc, policy).ok, false);
});

test("a local build is signed with the machine's own certificate, and an ad-hoc one is refused", () => {
  const policy = macSigningPolicy({ LUMENBOX_MAC_SIGNING: "self-signed" });
  assert.deepEqual(policy, { mode: "self-signed", localIdentity: "LumenBox Local Code Signing" });
  const local = {
    code: 0,
    output:
      "Executable=/x/LumenBox.app/Contents/MacOS/LumenBox\nIdentifier=io.lumenbox.app\n" +
      "Authority=LumenBox Local Code Signing\nTeamIdentifier=not set\nSealed Resources version=2 rules=13 files=7768\n",
  };
  assert.equal(signatureVerdict(verified, local, policy).ok, true);
  const adHoc = signatureVerdict(verified, adhoc, policy);
  assert.equal(adHoc.ok, false);
  assert.match(adHoc.problems[0], /ad-hoc signed/);
  const other = signatureVerdict(verified, developerId, policy);
  assert.equal(other.ok, false);
  assert.match(other.problems[0], /not the local certificate/);
});

test("ad-hoc mode requires a verifying signature with no certificate authority", () => {
  const policy = macSigningPolicy({ LUMENBOX_MAC_SIGNING: "adhoc" });
  const sealedAdhoc = { code: 0, output: "Signature=adhoc\nTeamIdentifier=not set\nSealed Resources version=2 rules=13 files=7768\n" };
  assert.deepEqual(signatureVerdict(verified, sealedAdhoc, policy), {
    ok: true,
    problems: [],
    causes: [],
    identity: { signature: "adhoc", teamIdentifier: "not set", authority: "none" },
  });
  const companyTeam = signatureVerdict(verified, {
    code: 0,
    output: sealedAdhoc.output.replace("TeamIdentifier=not set", "TeamIdentifier=A69VRB2X6U"),
  }, policy);
  assert.equal(companyTeam.ok, false);
  assert.match(companyTeam.problems[0], /TeamIdentifier=not set.*A69VRB2X6U/);
  assert.deepEqual(companyTeam.identity, { signature: "adhoc", teamIdentifier: "A69VRB2X6U", authority: "none" });
  assert.equal(signatureVerdict(verified, {
    code: 0,
    output: sealedAdhoc.output.replace("TeamIdentifier=not set", "TeamIdentifier="),
  }, policy).ok, true);
  assert.deepEqual(signatureVerdict(noResources, adhoc, policy).causes, ["invalid"]);
  assert.match(signatureVerdict(verified, developerId, policy).problems[0], /expected an ad-hoc signature.*Developer ID Application/);
  assert.equal(signatureVerdict(verified, { code: 0, output: sealedAdhoc.output + developerId.output }, policy).ok, false);
  assert.equal(signatureVerdict(verified, { code: 0, output: "" }, policy).ok, false);
  const unsigned = { code: 1, output: "/x/LumenBox.app: code object is not signed at all\n" };
  const unsignedAdhoc = signatureVerdict(unsigned, unsigned, policy);
  assert.equal(unsignedAdhoc.ok, false);
  assert.match(unsignedAdhoc.problems[0], /^not signed/);
  assert.deepEqual(unsignedAdhoc.causes, ["adhoc"]);
});

test("ad-hoc, missing resources and the wrong team are each refused, saying what was found and why", () => {
  const asShipped = signatureVerdict(noResources, adhoc);
  assert.equal(asShipped.ok, false);
  assert.deepEqual(asShipped.problems, [
    "ad-hoc signed (Signature=adhoc, TeamIdentifier=not set), not Developer ID",
    'invalid (codesign --verify --deep --strict: "code has no resources but signature indicates they must be present")',
  ]);
  assert.deepEqual(signatureVerdict(verified, adhoc).causes, ["keychain"], "ad-hoc alone is refused, not only with broken resources");
  // Missing resources under an otherwise right signature: the verify alone refuses it.
  assert.deepEqual(signatureVerdict(noResources, developerId).causes, ["invalid"]);
  const wrongTeam = signatureVerdict(verified, otherTeam);
  assert.equal(wrongTeam.ok, false);
  assert.match(wrongTeam.problems[0], /team Q7ZX4KJ2PL .*not A69VRB2X6U/);
  assert.deepEqual(wrongTeam.causes, ["identity"]);
  const apple = { code: 0, output: developerId.output.replace("Developer ID Application:", "Apple Development:") };
  assert.match(signatureVerdict(verified, apple).problems[0], /not a Developer ID Application certificate/);
  assert.match(signatureVerdict(noResources, { code: 1, output: "/x: code object is not signed at all\n" }).problems[0], /^not signed/);
  assert.match(signingRefusal({ problems: asShipped.problems, causes: asShipped.causes }), /could not reach the Developer ID Application certificate in the keychain/);
});

/** A fake codesign/hdiutil: each app path answers as `answers[path]`; hdiutil attach puts a LumenBox.app in the mount point. */
function fakeTools(answers, calls = []) {
  // The path a caller asks about is the one it was given; macOS answers with the resolved one
  // (/var is a link to /private/var), so a fake keyed by the given path has to answer both.
  const answer = path => {
    if (answers[path]) return answers[path];
    try {
      const resolved = realpathSync(path);
      if (answers[resolved]) return answers[resolved];
    } catch {
      // The path does not exist; the caller's own answer stands or does not.
    }
    return undefined;
  };
  return (command, args) => {
    calls.push([command, ...args]);
    if (command === "unzip") {
      const zip = args[1];
      if (args[0] === "-Z1") return { code: 0, output: "LumenBox.app/Contents/Info.plist\n" };
      const extraction = args[args.indexOf("-d") + 1];
      const app = join(extraction, "LumenBox.app");
      mkdirSync(join(app, "Contents"), { recursive: true });
      writeFileSync(join(app, "Contents", "Info.plist"), "");
      answers[app] = answers[zip];
      answers[realpathSync(app)] = answers[zip];
      return { code: 0, output: "" };
    }
    if (command === "hdiutil" && args[0] === "attach") {
      const mount = args[args.indexOf("-mountpoint") + 1];
      mkdirSync(join(mount, "LumenBox.app"));
      answers[join(mount, "LumenBox.app")] = answers[args.at(-1)];
      return { code: 0, output: "" };
    }
    if (command === "hdiutil") return { code: 0, output: "" };
    const [verify, describe] = answer(args.at(-1)) ?? [];
    return args[0] === "--verify" ? verify : describe;
  };
}

test("the app inside a dmg is read from a read-only mount that is detached after, and each artifact is named", () => {
  const dist = mkdtempSync(join(tmpdir(), "signature-"));
  const mountRoot = mkdtempSync(join(tmpdir(), "signature-mounts-"));
  const app = join(dist, "mac-arm64", "LumenBox.app");
  const dmg = join(dist, "LumenBox-0.4.12-arm64.dmg");
  const calls = [];
  const found = signatureProblems([{ kind: "app", path: app }, { kind: "dmg", path: dmg }], dist, {
    run: fakeTools({ [app]: [verified, developerId], [dmg]: [noResources, adhoc] }, calls),
    mountRoot,
  });
  assert.deepEqual(found.problems.map(problem => problem.split(":")[0]), ["LumenBox-0.4.12-arm64.dmg (its LumenBox.app)", "LumenBox-0.4.12-arm64.dmg (its LumenBox.app)"]);
  const attach = calls.find(call => call[1] === "attach");
  assert.ok(attach.includes("-readonly") && attach.includes("-nobrowse"));
  assert.ok(calls.some(call => call[0] === "hdiutil" && call[1] === "detach" && call[2] === attach[attach.indexOf("-mountpoint") + 1]));
  assert.deepEqual(signatureProblems([{ kind: "app", path: app }], dist, { run: fakeTools({ [app]: [verified, developerId] }) }).problems, []);
  const adhocFound = signatureProblems([{ kind: "app", path: app }, { kind: "dmg", path: dmg }], dist, {
    mode: "adhoc", run: fakeTools({ [app]: [verified, adhoc], [dmg]: [verified, developerId] }), mountRoot,
  });
  assert.match(adhocFound.problems[0], /LumenBox-0\.4\.12-arm64\.dmg.*expected an ad-hoc signature/);
});

test("the app inside each macOS zip is verified strictly without shell interpolation and the extraction is removed", () => {
  const dist = mkdtempSync(join(tmpdir(), "signature-zip-"));
  const tempRoot = mkdtempSync(join(tmpdir(), "signature-zip-temp-"));
  const zip = join(dist, "LumenBox-0.4.12-mac ; touch marker.zip");
  const calls = [];
  try {
    const found = signatureProblems([{ kind: "zip", path: zip }], dist, {
      mode: "adhoc",
      run: fakeTools({ [zip]: [verified, adhoc] }, calls),
      tempRoot,
    });
    assert.deepEqual(found.problems, []);
    assert.deepEqual(found.identities, [{
      artifact: "LumenBox-0.4.12-mac ; touch marker.zip (its LumenBox.app)",
      signature: "adhoc",
      teamIdentifier: "not set",
      authority: "none",
    }]);
    assert.ok(calls.some(call => call[0] === "unzip" && call[1] === "-Z1" && call[2] === zip));
    assert.ok(calls.some(call => call[0] === "unzip" && call[1] === "-q" && call[2] === zip));
    assert.ok(calls.some(call => call[0] === "codesign" && call[1] === "--verify" &&
      call[2] === "--deep" && call[3] === "--strict" && call.at(-1).endsWith("/LumenBox.app")));
    assert.deepEqual(readdirSync(tempRoot), []);
  } finally {
    rmSync(dist, { recursive: true, force: true });
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("ZIP signature verification cleans temporary extraction after extraction or signature failures and rejects traversal", () => {
  for (const failure of ["extract", "signature", "traversal"]) {
    const dist = mkdtempSync(join(tmpdir(), "signature-zip-fail-"));
    const tempRoot = mkdtempSync(join(tmpdir(), "signature-zip-fail-temp-"));
    const zip = join(dist, "LumenBox-0.4.12-mac.zip");
    const calls = [];
    let extraction;
    const run = (command, args) => {
      calls.push([command, ...args]);
      if (command === "unzip" && args[0] === "-Z1") {
        return { code: 0, output: failure === "traversal"
          ? "../outside\nLumenBox.app/Contents/Info.plist\n"
          : "LumenBox.app/Contents/Info.plist\n" };
      }
      if (command === "unzip") {
        extraction = args[args.indexOf("-d") + 1];
        if (failure === "extract") return { code: 1, output: "archive failed" };
        mkdirSync(join(extraction, "LumenBox.app", "Contents"), { recursive: true });
        return { code: 0, output: "" };
      }
      if (command === "codesign") return args[0] === "--verify" ? noResources : adhoc;
      throw new Error("unexpected command " + command);
    };
    try {
      const found = signatureProblems([{ kind: "zip", path: zip }], dist, { mode: "adhoc", run, tempRoot });
      assert.ok(found.problems.length > 0);
      if (failure === "traversal") {
        assert.match(found.problems[0], /non-relative member path/);
        assert.equal(calls.some(call => call[0] === "unzip" && call[1] === "-q"), false);
      } else {
        assert.ok(extraction);
        assert.deepEqual(readdirSync(tempRoot), []);
        if (failure === "extract") assert.equal(calls.some(call => call[0] === "codesign"), false);
        else assert.ok(calls.some(call => call[0] === "codesign" && call[1] === "--verify"));
      }
      assert.deepEqual(readdirSync(tempRoot), []);
    } finally {
      rmSync(dist, { recursive: true, force: true });
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }
});

test("dist fails a --mac build that is not Developer-ID signed, unless DIST_SKIP_SIGNING_CHECK=1 says it is never published", () => {
  const dist = mkdtempSync(join(tmpdir(), "dist-signing-"));
  writeFileSync(join(dist, "LumenBox-0.4.12-arm64.dmg"), "");
  const refuse = () => ({ problems: ["LumenBox-0.4.12-arm64.dmg (its LumenBox.app): ad-hoc signed"], causes: ["keychain"] });
  assert.match(signingFailure({}, dist, "0.4.12", refuse), /NOT SIGNED WITH THE DEVELOPER ID .*ad-hoc signed.*keychain/);
  assert.equal(signingFailure({}, dist, "0.4.12", () => ({ problems: [], causes: [] })), undefined);
  assert.equal(signingFailure({ DIST_SKIP_SIGNING_CHECK: "1" }, dist, "0.4.12", refuse), undefined);
  assert.match(signingFailure({ LUMENBOX_MAC_SIGNING: "adhoc", DIST_SKIP_SIGNING_CHECK: "1" }, dist, "0.4.12", refuse), /NOT SIGNED WITH AN AD-HOC SIGNATURE/);
  assert.match(signingFailure({}, join(dist, "absent"), "0.4.12", refuse), /no LumenBox 0\.4\.12 app or dmg/);
});

test("release workflow runs Mac artifact checks before every image push and release", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const workflow = readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8");
  assert.match(workflow, /^  mac:\n    needs: preflight\n    runs-on: macos-15$/m);
  assert.match(workflow, /^  image:\n    needs: \[preflight, mac\]$/m);
  assert.match(workflow, /^  image-manifest:\n    needs: \[preflight, image\]$/m);
  assert.match(workflow, /needs.preflight.outputs.reuse == 'false' && needs.image.result == 'success'/);
  assert.match(workflow, /^  mac-final:\n    needs: \[preflight, image-manifest\]$/m);
  assert.match(workflow, /^    steps: \*mac_steps$/m);
  assert.match(workflow, /^  release:\n    needs: \[preflight, mac-final, image-manifest\]$/m);
  assert.match(workflow, /needs.mac-final.result == 'success' && needs.image-manifest.result == 'success'/);
  const imageStart = workflow.indexOf("\n  image:\n");
  const imageEnd = workflow.indexOf("\n  image-manifest:\n", imageStart + 1);
  assert.doesNotMatch(workflow.slice(imageStart, imageEnd), /\n    if:\s*always\(\)/);
  const manifestStart = imageEnd;
  const macStart = workflow.indexOf("\n  mac:\n", manifestStart + 1);
  assert.doesNotMatch(workflow.slice(manifestStart, macStart), /\n    if:\s*always\(\)/);
  const releaseStart = workflow.indexOf("\n  release:\n");
  assert.doesNotMatch(workflow.slice(releaseStart), /\n    if:\s*always\(\)/);
});

test("release:check refuses an ad-hoc app with RELEASE_CHECK_SKIP_NOTARIZE=1 set", { timeout: 120_000 }, () => {
  // The script itself, with a codesign on PATH that answers as 0.4.12's app did: the skip that every
  // release on the publishing machine sets must not reach this gate.
  const root = fileURLToPath(new URL("..", import.meta.url));
  const workflow = readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8");
  const step = name => {
    const marker = `      - name: ${name}`;
    const start = workflow.indexOf(marker);
    assert.notEqual(start, -1, `missing release workflow step: ${name}`);
    const end = workflow.indexOf("\n      - ", start + marker.length);
    return workflow.slice(start, end === -1 ? undefined : end);
  };
  const buildStep = step("Build and sign the Apple Silicon Mac installers");
  const checkStep = step("Check the packaged apps");
  const collectStep = step("Collect the Apple Silicon installers, checksums and licenses");
  assert.match(buildStep, /LUMENBOX_MAC_SIGNING: adhoc/);
  assert.doesNotMatch(buildStep, /^\s+CSC_(?:LINK|KEY_PASSWORD|NAME):/m);
  assert.match(checkStep, /LUMENBOX_MAC_SIGNING: adhoc/);
  assert.match(checkStep, /node scripts\/release-check\.mjs/);
  assert.match(checkStep, /RELEASE_CHECK_SKIP_IMAGE: '1'/);
  assert.doesNotMatch(checkStep, /RELEASE_CHECK_SKIP_WALK/);
  assert.doesNotMatch(checkStep, /RELEASE_CHECK_SKIP_FRAGMENTS/);
  assert.doesNotMatch(checkStep, /RELEASE_CHECK_SKIP_NOTARIZE/);
  assert.doesNotMatch(workflow, /arch -x86_64|Intel app/);
  assert.match(collectStep, /LumenBox-\$VERSION-arm64\.dmg/);
  assert.match(collectStep, /LumenBox-\$VERSION-arm64-mac\.zip/);
  assert.match(collectStep, /for name in "LumenBox-\$VERSION-arm64\.dmg" "LumenBox-\$VERSION-arm64-mac\.zip"/);
  assert.match(collectStep, /test ! -e "dist-app\/LumenBox-\$VERSION\.dmg"/);
  assert.match(collectStep, /test ! -e "dist-app\/LumenBox-\$VERSION-mac\.zip"/);
  assert.match(workflow, /release-assets\/"LumenBox-\$VERSION-arm64\.dmg"/);
  assert.match(workflow, /release-assets\/"LumenBox-\$VERSION-arm64-mac\.zip"/);
  assert.doesNotMatch(workflow, /release-assets\/"LumenBox-\$VERSION(?:\.dmg|-mac\.zip)"/);
  const macTargets = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).build.mac.target;
  assert.deepEqual(macTargets.map(({ target, arch }) => [target, arch]), [["dmg", ["arm64"]], ["zip", ["arm64"]]]);
  const checkWorkflow = readFileSync(join(root, ".github", "workflows", "mac-package-check.yml"), "utf8");
  assert.match(checkWorkflow, /permissions:\n  contents: read/);
  assert.match(checkWorkflow, /runs-on: macos-15/);
  assert.equal((checkWorkflow.match(/^      - "scripts\/build-boxd\.mjs"$/gm) ?? []).length, 2);
  assert.match(checkWorkflow, /LUMENBOX_MAC_SIGNING: adhoc/);
  assert.match(checkWorkflow, /- name: Build and ad-hoc sign Apple Silicon installers\n        env:\n          LUMENBOX_MAC_SIGNING: adhoc\n          CSC_FOR_PULL_REQUEST: 'true'/);
  assert.match(checkWorkflow, /node scripts\/release-check\.mjs/);
  assert.match(checkWorkflow, /^  workflow_dispatch:$/m);
  assert.match(checkWorkflow, /- name: Check the packaged app and signatures\n        env:\n          LUMENBOX_MAC_SIGNING: adhoc\n          RELEASE_CHECK_SKIP_IMAGE: '1'/);
  assert.doesNotMatch(checkWorkflow, /RELEASE_CHECK_SKIP_WALK/);
  assert.match(checkWorkflow, /RELEASE_CHECK_SKIP_FRAGMENTS: \$\{\{ github\.event_name != 'workflow_dispatch' && '1' \|\| '0' \}\}/);
  assert.match(checkWorkflow, /shasum -a 256 -c SHA256SUMS/);
  assert.match(checkWorkflow, /test ! -e "dist-app\/LumenBox-\$version\.dmg"/);
  assert.match(checkWorkflow, /test ! -e "dist-app\/LumenBox-\$version-mac\.zip"/);
  assert.doesNotMatch(checkWorkflow, /secrets\.|docker\/login|docker push|gh release/);
  assert.doesNotMatch(workflow, /secrets\.(?:MACOS_CERTIFICATE_P12_BASE64|MACOS_CERTIFICATE_PASSWORD|APPLE_API_KEY_P8|APPLE_API_KEY_ID|APPLE_API_ISSUER)/);
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const dist = mkdtempSync(join(tmpdir(), "release-check-signing-"));
  const resources = join(dist, "mac-arm64", "LumenBox.app", "Contents", "Resources", "app");
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(resources, "package.json"), JSON.stringify({ version }));
  const bin = mkdtempSync(join(tmpdir(), "release-check-bin-"));
  const answers = join(bin, "answers");
  writeFileSync(`${answers}.verify`, noResources.output);
  writeFileSync(`${answers}.describe`, adhoc.output);
  writeFileSync(
    join(bin, "codesign"),
    `#!/bin/sh\nif [ "$1" = "--verify" ]; then cat '${answers}.verify' >&2; test ! -s '${answers}.verify'; exit $?; fi\ncat '${answers}.describe' >&2\n`,
  );
  chmodSync(join(bin, "codesign"), 0o755);
  const check = extra => spawnSync(process.execPath, [join(root, "scripts", "release-check.mjs")], {
    encoding: "utf8",
    timeout: 110_000,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HOME: process.env.HOME ?? "",
      AGENTBOX_TEST: "1",
      AGENTBOX_DIST_DIR: dist,
      RELEASE_CHECK_SKIP_NOTARIZE: "1",
      RELEASE_CHECK_SKIP_IMAGE: "1",
      RELEASE_CHECK_SKIP_WALK: "1",
      ...extra,
    },
  });
  const run = check();
  assert.equal(run.status, 1);
  assert.match(run.stdout, /FAIL every macOS app, dmg and zip of this version is signed with the Developer ID of team A69VRB2X6U/);
  assert.match(run.stdout, /mac-arm64\/LumenBox\.app: ad-hoc signed \(Signature=adhoc, TeamIdentifier=not set\)/);
  assert.match(run.stdout, /notarization gate skipped \(spctl and stapler only/);
  const brokenAdhoc = check({ LUMENBOX_MAC_SIGNING: "adhoc" });
  assert.match(brokenAdhoc.stdout, /FAIL every macOS app, dmg and zip of this version is signed with an ad-hoc signature/);
  writeFileSync(`${answers}.verify`, "");
  const validAdhoc = check({ LUMENBOX_MAC_SIGNING: "adhoc", RELEASE_CHECK_SKIP_NOTARIZE: "0" });
  assert.match(validAdhoc.stdout, /ok +every macOS app, dmg and zip of this version is signed with an ad-hoc signature/);
  assert.match(validAdhoc.stdout, /mac-arm64\/LumenBox\.app: Signature=adhoc, TeamIdentifier=not set, Authority=none, verifies deep and strict/);
  assert.match(validAdhoc.stdout, /Ad-hoc signing — notarization gate skipped/);
});
