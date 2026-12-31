/**
 * Starting and stopping what the release walk drives (INV-2388): the fixture server on a fresh temporary home, with an
 * environment built from nothing rather than filtered from the shell's, so no credential the operator has exported can
 * reach it, and headless Chromium the way `npm run test:layout` launches it (UI_LAYOUT_BROWSER names another binary).
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The whole environment the fixture sees. HOME is the temporary home too: nothing under the person's own is read.
 * Docker is not the person's either (INV-2882): PATH reaches `docker`, and the host asks it whether the installation's box
 * runs the image this app expects. On a machine with a real box of an older release that listed "The box can be updated"
 * in the walk's ledger, so the walk said 4 to read where CI says 3. The box it asks about is one that exists nowhere.
 */
export const WALK_BOX = "lumen-walk-no-such-box";
export function walkEnv(home, lang, root) {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: tmpdir(), TZ: "UTC", LANG: "C.UTF-8", LC_ALL: "C.UTF-8",
    AGENTBOX_HOME: join(home, "installation"), AGENTBOX_CONTAINER: WALK_BOX, AGENTBOX_TEST: "1", AGENTBOX_TRUST_GATEWAY_IDENTITY: "1", WALK_LANG: lang, WALK_ROOT: root,
  };
}

/** Starts the fixture for one language; resolves with its address and a stop() that ends it and removes the home. */
export async function startFixture({ root, lang, fixture, env }) {
  const home = mkdtempSync(join(tmpdir(), `lumen-walk-${lang}-`));
  const child = spawn(process.execPath, ["--experimental-transform-types", fixture], { env: { ...walkEnv(home, lang, root), ...env }, stdio: ["ignore", "pipe", "pipe"] });
  // However the walk ends — a thrown error, Ctrl-C — the server does not outlive it.
  const orphan = () => { if (child.exitCode === null) child.kill("SIGKILL"); rmSync(home, { recursive: true, force: true }); };
  process.once("exit", orphan);
  let log = "";
  // Kept whole, whatever the rest of the log grows to: each event type the server sent without the id of what it is about (page-protocol.ts, INV-2853).
  const unnamed = [];
  child.stderr.on("data", data => { log = (log + data).slice(-20000); unnamed.push(...String(data).split("\n").filter(line => line.includes("event went out naming no"))); });
  const stop = async () => {
    if (child.exitCode === null) {
      const gone = new Promise(resolve => child.once("exit", resolve));
      child.kill("SIGTERM");
      await Promise.race([gone, new Promise(resolve => setTimeout(resolve, 3000))]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    rmSync(home, { recursive: true, force: true });
    process.off("exit", orphan);
  };
  try {
    const meta = await new Promise((resolve, reject) => {
      let text = "";
      const timer = setTimeout(() => reject(new Error("the walk's server did not start in 60 s:\n" + log.slice(-3000))), 60000);
      child.once("exit", code => { clearTimeout(timer); reject(new Error(`the walk's server exited ${code}:\n` + log.slice(-3000))); });
      child.stdout.on("data", data => {
        text += data;
        const line = text.split("\n").find(row => row.startsWith('{"base"'));
        if (line) { clearTimeout(timer); resolve(JSON.parse(line)); }
      });
    });
    return { meta, stop, log: () => log, unnamed: () => unnamed, home };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function launchBrowser() {
  const { chromium } = await import("playwright-core");
  return chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
}
