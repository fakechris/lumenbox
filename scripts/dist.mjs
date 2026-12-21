/**
 * electron-builder, plus what the artifact cannot do by itself: say which commit it was built
 * from, and get its dmgs notarized.
 *
 * The packaged app carries no .git, so build-info.ts's rev-parse answers "unknown" on every
 * user machine — the page's own version line went blind the moment an app left the machine
 * that built it (seen on 0.3.1's first run, INV-876). The wrapper stamps the short SHA into
 * the packaged package.json as buildCommit, which build-info reads before it ever reaches
 * for git. No git here (a CI tarball, an exported tree): the stamp is skipped and the app
 * falls back to "unknown", which is what it said before this wrapper existed.
 *
 * Notarization (INV-1450): electron-builder notarizes and staples each .app when Apple
 * credentials are in the environment, and skips with one warning line when they are not —
 * every release through 0.3.8 went out that way and was blocked on first open. It does not
 * notarize the dmg. So on --mac this wrapper says plainly, first and last, whether the build
 * is notarized, and with credentials submits each new dmg to the notary service and staples
 * the ticket. Explicit ad-hoc builds do not notarize. SHA256SUMS is made after any stapling,
 * since it changes the dmg.
 *
 * Signing identity (INV-2309): when the shell running electron-builder cannot reach the Developer
 * ID certificate in the keychain, it signs ad-hoc with one warning line and the build succeeds —
 * 0.4.12 was published that way and every download opened as "damaged". So after a --mac build
 * this wrapper reads every built app with codesign (scripts/signature.mjs) and fails unless all are
 * signed for the selected mode. DIST_SKIP_SIGNING_CHECK=1 lets a local build with no explicit
 * mode through, and says so first and last; release:check still applies the signing gate.
 *
 * The box daemon (INV-2390): the app starts this computer's native environment (`host up`, an
 * organisation node) from docker/box/boxd.cjs, which is built, not committed. 0.4.15 packed none,
 * so every organisation node lost its native environment with only a log line. So the wrapper
 * builds it before electron-builder packs it (`build.files`), and release:check reads it back out
 * of the packaged app.
 *
 * Usage: node scripts/dist.mjs --mac | --win | --linux | --dir   (args pass through)
 */
import { writeThirdPartyLicenses } from "./third-party-licenses.mjs";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { macArtifacts } from "./notarization.mjs";
import { ensureLocalCertificate } from "./mac-local-signing.mjs";
import { macSigningPolicy, signatureProblems, signingIdentity, signingRefusal } from "./signature.mjs";

/**
 * notarytool's credential arguments from the same variables electron-builder reads, or
 * undefined. A keychain profile is preferred: the secret stays in the keychain.
 */
export function notaryCredentials(env) {
  if (env.APPLE_KEYCHAIN_PROFILE) {
    return ["--keychain-profile", env.APPLE_KEYCHAIN_PROFILE, ...(env.APPLE_KEYCHAIN ? ["--keychain", env.APPLE_KEYCHAIN] : [])];
  }
  if (env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER) {
    return ["--key", env.APPLE_API_KEY, "--key-id", env.APPLE_API_KEY_ID, "--issuer", env.APPLE_API_ISSUER];
  }
  if (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID) {
    return ["--apple-id", env.APPLE_ID, "--password", env.APPLE_APP_SPECIFIC_PASSWORD, "--team-id", env.APPLE_TEAM_ID];
  }
  return undefined;
}

/** The status notarytool reported for a finished submission ("Accepted", "Invalid", …). */
export function submissionStatus(output) {
  return /^\s*status:\s*(.+)$/im.exec(output)?.[1]?.trim();
}

const UNNOTARIZED =
  "[dist] NOT NOTARIZED: no Apple credentials (APPLE_KEYCHAIN_PROFILE, see docs/27). This build is " +
  "fine on this machine, but a browser download of it is blocked on first open, and release:check refuses it.";

const UNCHECKED_SIGNATURE =
  `[dist] SIGNING NOT CHECKED: DIST_SKIP_SIGNING_CHECK=1. This build may be ad-hoc signed; it is for this machine only. ` +
  "The default release signing check will still refuse it.";

/**
 * Whether the --mac build just made may stand: undefined when every app matches the signing policy.
 * Only a local build without an explicit signing mode can use DIST_SKIP_SIGNING_CHECK=1.
 */
export function signingFailure(env, distDir, version, read = signatureProblems) {
  const policy = macSigningPolicy(env);
  if (env.LUMENBOX_MAC_SIGNING === undefined && env.DIST_SKIP_SIGNING_CHECK === "1") return undefined;
  const artifacts = macArtifacts(distDir, version);
  if (artifacts.length === 0) return `[dist] NOT SIGNED AS A RELEASE: no LumenBox ${version} app or dmg in ${distDir} to read the signature of.`;
  const found = read(artifacts, distDir, policy);
  if (found.problems.length === 0) return undefined;
  const expected = policy.mode === "adhoc"
    ? "AN AD-HOC SIGNATURE"
    : policy.mode === "self-signed"
      ? `THE LOCAL CERTIFICATE "${policy.localIdentity}"`
      : `THE DEVELOPER ID of team ${policy.team}`;
  return `[dist] NOT SIGNED WITH ${expected}: ${signingRefusal(found)} ` +
    "This build is not a release. Fix the signing and rebuild, or set DIST_SKIP_SIGNING_CHECK=1 for a build that will never be published.";
}

export function buildAdhoc(args, env, run = execFileSync) {
  const dir = mkdtempSync(join(tmpdir(), "lumenbox-adhoc-"));
  const keychain = join(dir, "empty.keychain-db");
  const { CSC_LINK, CSC_KEY_PASSWORD, CSC_NAME, ...builderEnv } = env;
  let created = false;
  try {
    run("security", ["create-keychain", "-p", "", keychain], { stdio: "inherit" });
    created = true;
    // electron-builder can search for a matching certificate even with an explicit "-" identity.
    run("electron-builder", [...args, "-c.mac.identity=-", "-c.mac.notarize=false", "-c.mac.hardenedRuntime=false"], {
      stdio: "inherit", env: { ...builderEnv, CSC_IDENTITY_AUTO_DISCOVERY: "false", CSC_KEYCHAIN: keychain },
    });
  } finally {
    try {
      if (created) run("security", ["delete-keychain", keychain], { stdio: "inherit" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/**
 * A local build signed with the machine's own certificate, so the app's code identity is the
 * same in every build and macOS keeps one Login Items row for it. electron-builder's identity
 * lookup knows only Apple's certificate names, so the identity it is given is the ad-hoc one
 * and the sign hook (electron/mac-local-sign.mjs) applies the local certificate instead.
 */
export function buildSelfSigned(args, env, run = execFileSync, ensure = ensureLocalCertificate) {
  const { keychain } = ensure({ env });
  // codesign finds a signing identity by name among the keychains the user searches, so the
  // local one joins that list for the build and the list is put back as it was afterwards.
  const before = String(run("security", ["list-keychains", "-d", "user"], { encoding: "utf8" }) ?? "")
    .split("\n").map(line => line.trim().replace(/^"|"$/g, "")).filter(line => line !== "");
  const others = before.filter(each => each !== keychain);
  const { CSC_LINK, CSC_KEY_PASSWORD, CSC_NAME, ...builderEnv } = env;
  try {
    run("security", ["list-keychains", "-d", "user", "-s", keychain, ...others], { stdio: "inherit" });
    run("electron-builder", [
      ...args,
      "-c.mac.identity=-",
      "-c.mac.sign=electron/mac-local-sign.mjs",
      "-c.mac.notarize=false",
      "-c.mac.hardenedRuntime=false",
    ], {
      stdio: "inherit",
      env: { ...builderEnv, CSC_IDENTITY_AUTO_DISCOVERY: "false", CSC_KEYCHAIN: keychain },
    });
  } finally {
    run("security", ["list-keychains", "-d", "user", "-s", ...before], { stdio: "inherit" });
  }
}

function notarizeDmgs(distDir, version, credentials) {
  const dmgs = readdirSync(distDir).filter(name => name.startsWith(`LumenBox-${version}`) && name.endsWith(".dmg"));
  for (const name of dmgs) {
    const path = join(distDir, name);
    console.log(`[dist] notarizing ${name} (this waits for Apple, usually minutes)`);
    let output;
    try {
      output = execFileSync("xcrun", ["notarytool", "submit", path, ...credentials, "--wait"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 3_600_000 });
    } catch (error) {
      // The credentials are arguments; the error message would repeat them, the output does not.
      output = `${error.stdout ?? ""}${error.stderr ?? ""}`;
    }
    const status = submissionStatus(output);
    if (status !== "Accepted") {
      const id = /^\s*id:\s*(\S+)/im.exec(output)?.[1];
      throw new Error(`${name}: the notary service answered ${status ?? "nothing usable"}${id ? `; see xcrun notarytool log ${id} with the same credentials` : ""}`);
    }
    execFileSync("xcrun", ["stapler", "staple", path], { stdio: "inherit" });
    console.log(`[dist] ${name} notarized and stapled`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let commit = "";
  try {
    commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    // Stamp skipped; see above.
  }

  const args = process.argv.slice(2);
  const mac = args.includes("--mac");
  const policy = mac ? macSigningPolicy(process.env) : undefined;
  const adhoc = policy?.mode === "adhoc";
  const selfSigned = policy?.mode === "self-signed";
  const credentials = adhoc || selfSigned ? undefined : notaryCredentials(process.env);
  const skipSigning = process.env.LUMENBOX_MAC_SIGNING === undefined && process.env.DIST_SKIP_SIGNING_CHECK === "1";
  if (mac && skipSigning) console.warn(UNCHECKED_SIGNATURE);
  if (mac && !adhoc && !selfSigned && credentials === undefined) console.warn(UNNOTARIZED);
  if (commit !== "") args.push(`-c.extraMetadata.buildCommit=${commit}`);
  // The list of what the app carries goes in it, made from the tree being packed (docs/106 §5 R10).
  const listed = writeThirdPartyLicenses(fileURLToPath(new URL("..", import.meta.url)));
  console.log(`[dist] ${listed.count} third-party components listed in dist/third-party-licenses.txt`);
  execFileSync("npm", ["run", "build:boxd"], { stdio: "inherit" });
  if (adhoc) buildAdhoc(args, process.env);
  else if (selfSigned) buildSelfSigned(args, process.env);
  else execFileSync("electron-builder", args, { stdio: "inherit" });

  if (mac) {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    // Where electron-builder just wrote — its -c override if given — not AGENTBOX_DIST_DIR (that points release:check at a candidate).
    const override = args.find(arg => arg.startsWith("-c.directories.output="))?.split("=")[1];
    const distDir = resolve(root, override ?? manifest.build?.directories?.output ?? "dist");
    // Before notarizing: Apple refuses an ad-hoc app anyway, after a wait, with a less useful answer.
    const failure = signingFailure(process.env, distDir, manifest.version);
    if (failure !== undefined) {
      console.error(failure);
      process.exit(1);
    }
    if (adhoc) console.warn("[dist] NOT NOTARIZED: ad-hoc signatures cannot be notarized.");
    else if (selfSigned) console.warn(`[dist] NOT NOTARIZED: a self-signed build cannot be notarized. It runs on this machine, and nobody else's.`);
    else if (credentials === undefined) console.warn(UNNOTARIZED);
    else notarizeDmgs(distDir, manifest.version, credentials);
    if (skipSigning) console.warn(UNCHECKED_SIGNATURE);
    else console.log(`[dist] every app is signed with ${signingIdentity(policy)}`);
  }
}
