/**
 * Whether a macOS app is signed as intended and verifies deep and strict (INV-2309).
 *
 * 0.4.12 shipped four installers that were ad-hoc signed (`Signature=adhoc`,
 * `TeamIdentifier=not set`) with no sealed resources, and every download opened as "LumenBox is
 * damaged and can't be opened". Nothing refused them: the only signature reading in
 * release:check was inside the notarization gate, which the publishing machine always skips
 * (`RELEASE_CHECK_SKIP_NOTARIZE=1`, it has no notary credentials), and electron-builder falls back
 * to ad-hoc signing with one warning line when the shell that runs it cannot reach the Developer
 * ID certificate in the keychain.
 *
 * So this check stands on its own and nothing skips it: for every staged app, app inside each dmg,
 * and app extracted from each release zip, `codesign --verify --deep --strict` must pass, and
 * `codesign -dv` must match the selected ad-hoc signature or Developer ID team. release:check
 * checks all three; dist.mjs checks staged apps and dmgs while building. The verdict is pure, so
 * it is tested on what codesign prints, captured from the 0.4.12 build and a correctly signed app.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { LOCAL_IDENTITY } from "./mac-local-signing.mjs";

/** The internal Developer ID team, retained for the local default only. */
export const DEVELOPER_ID_TEAM = "A69VRB2X6U";

export function macSigningPolicy(env) {
  const mode = env.LUMENBOX_MAC_SIGNING;
  if (mode === undefined) return { mode: "developer-id", team: DEVELOPER_ID_TEAM };
  if (mode === "adhoc") return { mode };
  if (mode === "self-signed") return { mode, localIdentity: LOCAL_IDENTITY };
  if (mode !== "developer-id") throw new Error("LUMENBOX_MAC_SIGNING must be adhoc, self-signed or developer-id");
  const team = env.MAC_SIGNING_TEAM_ID;
  if (!/^[A-Z0-9]{10}$/.test(team ?? "")) throw new Error("Set MAC_SIGNING_TEAM_ID to your 10-character Apple Developer team ID");
  if (team === DEVELOPER_ID_TEAM) throw new Error("The company Developer ID is for internal builds only; use your own Apple Developer team");
  return { mode, team };
}

export function signingIdentity({ mode, team, localIdentity }) {
  if (mode === "adhoc") return "an ad-hoc signature";
  if (mode === "self-signed") return `the local certificate "${localIdentity}"`;
  return `the Developer ID of team ${team}`;
}

/** Why a build ends up signed the way it was refused for, one sentence per kind of finding. */
export const CAUSES = {
  keychain:
    "the build could not reach the Developer ID Application certificate in the keychain, so electron-builder signed ad-hoc " +
    "(or not at all) with one warning line — run `security find-identity -v -p codesigning` in the shell that builds, unlock the login keychain, rebuild",
  identity: "electron-builder picked another identity from the keychain or from CSC_NAME / CSC_LINK — point it at the project's Developer ID and rebuild",
  adhoc: "the app was not signed with the ad-hoc identity (-) — rebuild in ad-hoc mode",
  invalid: "the bundle was signed incompletely or changed after signing — rebuild it; never edit a signed app",
};

/**
 * The verdict on one app from codesign's two answers, each { code, output } (exit code and
 * stdout+stderr together): `verify` from `codesign --verify --deep --strict`, `describe` from
 * `codesign -dv --verbose=2`. `problems` says what was found; `causes` are keys of CAUSES.
 */
export function signatureVerdict(verify, describe, { mode = "developer-id", team = DEVELOPER_ID_TEAM, localIdentity = LOCAL_IDENTITY } = {}) {
  const problems = [];
  const causes = new Set();
  const text = describe.output;
  const teamId = /^TeamIdentifier=(.+)$/m.exec(text)?.[1]?.trim();
  const authority = /^Authority=(.+)$/m.exec(text)?.[1]?.trim();
  const adhoc = /^Signature=adhoc$/m.test(text);
  const identity = {
    signature: adhoc ? "adhoc" : authority === undefined ? "unknown" : "Developer ID",
    teamIdentifier: teamId || "not set",
    authority: /^Authority=/m.test(text) ? "present" : "none",
  };
  if (describe.code !== 0) {
    problems.push(`not signed (codesign -dv: "${firstLine(text)}")`);
    causes.add(mode === "adhoc" ? "adhoc" : "keychain");
  } else {
    if (mode === "adhoc") {
      if (!adhoc || identity.authority !== "none") {
        problems.push(`expected an ad-hoc signature without a signing authority${authority ? `, found "${authority}"` : ""}`);
        causes.add("adhoc");
      }
      if (teamId !== undefined && teamId !== "" && teamId !== "not set") {
        problems.push('expected TeamIdentifier=not set for an ad-hoc signature, found "' + teamId + '"');
        causes.add("adhoc");
      }
    } else if (mode === "self-signed") {
      if (adhoc || authority === undefined) {
        problems.push(`ad-hoc signed (Signature=adhoc, TeamIdentifier=${teamId ?? "not set"}), not the local certificate`);
        causes.add("adhoc");
      } else if (authority !== localIdentity) {
        problems.push(`signed by "${authority}", not the local certificate "${localIdentity}"`);
        causes.add("identity");
      }
    } else if (adhoc || authority === undefined) {
      problems.push(`ad-hoc signed (Signature=adhoc, TeamIdentifier=${teamId ?? "not set"}), not Developer ID`);
      causes.add("keychain");
    } else if (!/^Developer ID Application: /.test(authority)) {
      problems.push(`signed by "${authority}", which is not a Developer ID Application certificate`);
      causes.add("identity");
    } else if (teamId !== team) {
      problems.push(`signed by team ${teamId ?? "not set"} ("${authority}"), not ${team}`);
      causes.add("identity");
    }
    if (verify.code !== 0) {
      problems.push(`invalid (codesign --verify --deep --strict: "${firstLine(verify.output)}")`);
      causes.add("invalid");
    }
  }
  return { ok: problems.length === 0, problems, causes: [...causes], identity };
}

/** The first line a tool printed, without the path it prefixes its complaint with. */
function firstLine(text) {
  const line = text.split("\n").map(each => each.trim()).filter(each => each !== "")[0] ?? "no output";
  return line.replace(/^\/\S*: /, "");
}

/** Runs a tool and returns { code, output } with stdout and stderr together; codesign answers on stderr. */
export function runTool(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) return { code: 1, output: `${command} could not run: ${result.error.message} (macOS signatures can only be read on macOS)` };
  return { code: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function readApp(app, run, policy) {
  const verify = run("codesign", ["--verify", "--deep", "--strict", app]);
  const describe = run("codesign", ["-dv", "--verbose=2", app]);
  return signatureVerdict(verify, describe, policy);
}

/**
 * What was found, one string each and named by artifact, and the likely causes (keys of CAUSES), of
 * every staged app, dmg and release zip: a dmg is mounted read-only and detached; a zip app is
 * extracted into a temporary directory and removed. `run` is the seam the tests fake.
 */
export function signatureProblems(artifacts, distDir, { run = runTool, mountRoot = tmpdir(), tempRoot = tmpdir(), ...policy } = {}) {
  const problems = [];
  const causes = new Set();
  const identities = [];
  const read = (app, label) => {
    const verdict = readApp(app, run, policy);
    identities.push({ artifact: label, ...verdict.identity });
    for (const problem of verdict.problems) problems.push(`${label}: ${problem}`);
    for (const cause of verdict.causes) causes.add(cause);
  };
  const readZip = (zip, label) => {
    let extraction;
    try {
      extraction = mkdtempSync(join(tempRoot, "lumenbox-zip-"));
      const listing = run("unzip", ["-Z1", zip]);
      if (listing.code !== 0) throw new Error("could not list archive members");
      const entries = listing.output.split(/\r?\n/).filter(Boolean);
      const unsafeEntry = entries.find(entry =>
        entry.startsWith("/") || entry.includes("\\") || /^[A-Za-z]:/.test(entry) ||
        entry.split("/").some(part => part === "." || part === "..")
      );
      if (unsafeEntry !== undefined) throw new Error("archive contains a non-relative member path");
      const apps = entries.filter(entry => /(?:^|\/)LumenBox\.app\/Contents\/Info\.plist$/.test(entry));
      if (apps.length !== 1) throw new Error("archive must contain exactly one LumenBox.app");
      const marker = "LumenBox.app/Contents/Info.plist";
      const appRoot = apps[0].slice(0, apps[0].lastIndexOf(marker) + "LumenBox.app".length);
      const extracted = run("unzip", ["-q", zip, "-d", extraction]);
      if (extracted.code !== 0) throw new Error("could not extract archive");
      const app = join(extraction, ...appRoot.split("/"));
      if (!existsSync(app)) throw new Error("extracted archive contains no LumenBox.app");
      const resolvedRoot = realpathSync(extraction);
      const resolvedApp = realpathSync(app);
      const relativeApp = relative(resolvedRoot, resolvedApp);
      if (relativeApp === ".." || relativeApp.startsWith(".." + sep) || isAbsolute(relativeApp)) {
        throw new Error("extracted LumenBox.app resolves outside its temporary directory");
      }
      read(resolvedApp, label + " (its LumenBox.app)");
    } catch (error) {
      problems.push(label + ": could not verify ZIP-contained LumenBox.app (" +
        (error instanceof Error ? error.message : String(error)) + ")");
      causes.add("invalid");
    } finally {
      if (extraction !== undefined) {
        try {
          rmSync(extraction, { recursive: true, force: true });
        } catch (error) {
          problems.push(label + ": could not remove temporary ZIP extraction (" +
            (error instanceof Error ? error.message : String(error)) + ")");
          causes.add("invalid");
        }
      }
    }
  };
  for (const artifact of artifacts) {
    const name = artifact.path.startsWith(`${distDir}/`) ? artifact.path.slice(distDir.length + 1) : artifact.path;
    if (artifact.kind === "app") {
      read(artifact.path, name);
      continue;
    }
    if (artifact.kind === "zip") {
      readZip(artifact.path, name);
      continue;
    }
    if (artifact.kind !== "dmg") {
      problems.push(name + ": unsupported macOS artifact kind " + artifact.kind);
      causes.add("invalid");
      continue;
    }
    const mount = mkdtempSync(join(mountRoot, "lumenbox-dmg-"));
    const attached = run("hdiutil", ["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount, artifact.path]);
    if (attached.code !== 0) {
      // hdiutil prints progress first and its complaint last.
      const complaint = attached.output.split("\n").map(line => line.trim()).filter(line => line !== "").at(-1) ?? "no output";
      problems.push(`${name}: could not be mounted read-only to read its app (${complaint}); a dmg still being written or stapled fails this too`);
      removeMountPoint(mount);
      continue;
    }
    try {
      const app = join(mount, "LumenBox.app");
      if (!existsSync(app)) problems.push(`${name}: holds no LumenBox.app`);
      else read(app, `${name} (its LumenBox.app)`);
    } finally {
      const detached = run("hdiutil", ["detach", mount]);
      if (detached.code !== 0) run("hdiutil", ["detach", "-force", mount]);
      removeMountPoint(mount);
    }
  }
  return { problems, causes: [...causes], identities };
}

/** Only the empty directory this made to mount on: rmdir refuses one that is not empty, so a stuck mount is left alone. */
function removeMountPoint(mount) {
  try {
    rmdirSync(mount);
  } catch {
    // Still mounted after a forced detach; an empty temp directory is all that is left behind.
  }
}

/** The refusal both release:check and dist.mjs print: what was found, then the likely cause of each kind once. */
export function signingRefusal({ problems, causes }) {
  const why = causes.length > 0 ? ` Likely cause: ${causes.map(cause => CAUSES[cause]).join(". Also: ")}.` : "";
  return `${problems.join("; ")}.${why}`;
}
