/**
 * The box daemon inside the packaged app (INV-2390), for release:check.
 *
 * This computer's native environment — `agentbox host up`, an organisation node — is the box
 * daemon started headless from `docker/box/boxd.cjs` under the package root (`BOXD_BUNDLE` in
 * src/box/headless-boxd.ts, read from there so there is one path). The bundle is built, not
 * committed, and 0.4.15 packed none: every organisation node lost its native environment, and only
 * a log line said so. These are the pieces release:check uses to refuse that: the packing rule
 * (electron-builder's `build.files` names the bundle, and dist builds it first), where the bundle
 * sits in each built app, and a headless start answered by `/health`.
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { macArtifacts } from "./notarization.mjs";

/** The bundle's path under the package root, as the code that starts it has it. */
export function boxdBundleRelative(root) {
  const source = readFileSync(join(root, "src/box/headless-boxd.ts"), "utf8");
  const found = /export const BOXD_BUNDLE = "([^"]+)"/.exec(source)?.[1];
  if (found === undefined) throw new Error("src/box/headless-boxd.ts no longer says BOXD_BUNDLE: update scripts/packaged-boxd.mjs with it");
  return found;
}

/** Why the packaging would leave the bundle out, or undefined: `build.files` names it, nothing excludes it, dist builds it. */
export function packingProblem(manifest, distScript, relative) {
  const files = manifest.build?.files ?? [];
  if (manifest.build?.asar !== false) return "build.asar is not false: a daemon spawned by its own node process cannot be read out of an asar; unpack it, or keep asar off";
  if (!files.includes(relative)) return `build.files does not name ${relative}, so the app is packed without the daemon its native environment starts`;
  const excluded = files.find(pattern => pattern.startsWith("!") && relative.startsWith(pattern.slice(1).replace(/\*.*$/, "")));
  if (excluded !== undefined) return `build.files excludes it again (${excluded})`;
  if (!/execFileSync\("npm", \["run", "build:boxd"\]/.test(distScript)) return "scripts/dist.mjs does not build the daemon before packing, so a clean checkout packs none";
  return undefined;
}

/**
 * Every built app of this version and where its bundle is: a staged app on disk (`path`, started
 * with the app's own runtime, as the app starts it), or a zip (`zip` and the entry, if any).
 */
export function packagedBundles(distDir, version, relative, list = zip => execFileSync("unzip", ["-Z1", zip], { encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })) {
  const found = [];
  for (const artifact of macArtifacts(distDir, version).filter(entry => entry.kind === "app")) {
    const app = join(artifact.path, "Contents", "Resources", "app");
    found.push({ name: artifact.path.slice(distDir.length + 1), path: join(app, relative), runtime: join(artifact.path, "Contents", "MacOS", "LumenBox") });
  }
  const zips = existsSync(distDir) ? readdirSync(distDir).filter(name => name.startsWith(`LumenBox-${version}`) && name.endsWith(".zip")) : [];
  for (const name of zips) {
    const entry = list(join(distDir, name)).split("\n").map(line => line.trim()).find(line => line.endsWith(`.app/Contents/Resources/app/${relative}`));
    found.push({ name, zip: join(distDir, name), ...(entry !== undefined ? { entry } : {}) });
  }
  return found;
}

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

/**
 * Starts the bundle as the native environment is started — headless, loopback, a token, one
 * granted directory — and answers its `/health`, or throws with what it printed.
 * `runtime` is the app's own Electron (run as node, as the app runs it); node when absent.
 */
export async function startsHeadless(bundle, { runtime, timeoutMs = 20_000 } = {}) {
  const work = mkdtempSync(join(tmpdir(), "lumenbox-boxd-check-"));
  const port = await freePort();
  const electron = runtime !== undefined && existsSync(runtime);
  const child = spawn(electron ? runtime : process.execPath, [bundle], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...(electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      BOXD_HEADLESS: "1", BOXD_BIND: "127.0.0.1", BOXD_PORT: String(port), BOXD_TOKEN: "release-check-0123456789",
      AGENTBOX_WORK_DIR: work, BOXD_JOBS_DIR: join(work, ".jobs"), BOXD_TEACH_DIR: join(work, "teach-sessions"),
      BOXD_REPOSITORIES: JSON.stringify([{ path: work, mode: "rw" }]), DISPLAY: "",
    },
  });
  let said = "";
  child.stdout.on("data", chunk => { said += chunk; });
  child.stderr.on("data", chunk => { said += chunk; });
  let exited;
  child.on("exit", code => { exited = code; });
  try {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until && exited === undefined) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
        const health = await response.json();
        if (response.ok && health.headless === true) return health;
      } catch {
        // not listening yet
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error(`${bundle} did not answer /health headless${exited !== undefined ? ` (it exited ${exited})` : ""}: ${said.trim().split("\n").slice(-3).join(" | ") || "it printed nothing"}`);
  } finally {
    child.kill("SIGTERM");
    rmSync(work, { recursive: true, force: true });
  }
}

/** A zip's bundle, copied out to a scratch file to be started; the caller removes the directory. */
export function extracted(zip, entry) {
  const dir = mkdtempSync(join(tmpdir(), "lumenbox-boxd-zip-"));
  const path = join(dir, "boxd.cjs");
  writeFileSync(path, execFileSync("unzip", ["-p", zip, entry], { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 }));
  return { dir, path };
}
