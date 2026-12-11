/** One host on a home at a time, and the next reads how the last one stopped (INV-2852). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOME_LOCK_FILE, HomeHeldError, holdHome } from "./home-lock.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

// ── the other process: takes the home, says so, and holds it until it is told how to leave ──
const childArg = process.argv.indexOf("--hold");
if (childArg >= 0) {
  const hold = holdHome(process.argv[childArg + 1]!);
  process.stdout.write(`held ${hold.last}\n`);
  process.stdin.on("data", chunk => {
    if (String(chunk).includes("stop")) { hold.stopped("asked"); process.exit(0); }
    if (String(chunk).includes("die")) process.kill(process.pid, "SIGKILL");
  });
}

/** A second process on `home`: resolves with what it printed first, or with the error it ended on. */
function other(home: string) {
  const child = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", fileURLToPath(import.meta.url), "--hold", home], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "", err = "";
  const first = new Promise<string>(resolve => {
    child.stdout.on("data", chunk => { out += String(chunk); if (out.includes("\n")) resolve(out.trim()); });
    child.stderr.on("data", chunk => { err += String(chunk); });
    child.on("close", () => resolve(out.trim() || err));
  });
  const closed = new Promise<void>(resolve => child.on("close", () => resolve()));
  return { first, closed, tell: (word: string) => child.stdin.write(`${word}\n`) };
}

if (childArg < 0) {
  test("a second process is refused while the first holds the home, and takes it once the first has stopped", async () => {
    const home = tempDir("agentbox-home-lock-");
    const first = other(home);
    assert.equal(await first.first, "held none");

    assert.throws(() => holdHome(home), (error: unknown) => error instanceof HomeHeldError && /Another LumenBox process \(pid \d+\) is running on/.test(error.message), "this process, while the other holds it");
    const second = other(home);
    assert.match(await second.first, /HomeHeldError|Another LumenBox process/, "and a third process the same");
    await second.closed;

    first.tell("stop");
    await first.closed;
    const next = holdHome(home);
    assert.equal(next.last, "stopped", "the next run reads that the last one left on purpose");
    next.stopped("test over");
  });

  test("a holder that died is taken over, and the next run reads that it died", async () => {
    const home = tempDir("agentbox-home-lock-died-");
    const first = other(home);
    assert.equal(await first.first, "held none");
    first.tell("die");
    await first.closed;

    const next = holdHome(home);
    assert.equal(next.last, "died");
    next.name("boot-1");
    assert.equal((JSON.parse(readFileSync(join(home, HOME_LOCK_FILE), "utf8")) as { boot?: string }).boot, "boot-1");
    next.stopped("SIGTERM");
    next.stopped("again");
    assert.equal((JSON.parse(readFileSync(join(home, HOME_LOCK_FILE), "utf8")) as { stopped?: { how: string } }).stopped?.how, "SIGTERM", "the first reason stands");
  });

  test("the same process starting a host again is a stop, not a death, and a holder that lost the home does not mark the new one", () => {
    const home = tempDir("agentbox-home-lock-again-");
    const first = holdHome(home, { pid: 101, alive: () => true });
    assert.equal(holdHome(home, { pid: 101, alive: () => true }).last, "stopped");
    // Another process takes over a holder whose process is gone; the old handle is then nobody's.
    const taker = holdHome(home, { pid: 202, alive: pid => pid === 202 });
    assert.equal(taker.last, "died");
    first.stopped("late");
    assert.equal((JSON.parse(readFileSync(join(home, HOME_LOCK_FILE), "utf8")) as { pid: number; stopped?: unknown }).stopped, undefined);
    assert.throws(() => holdHome(home, { pid: 303, alive: pid => pid === 202 }), HomeHeldError);
  });
}
