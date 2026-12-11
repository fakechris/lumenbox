/** One host on a home at a time, and the next reads how the last one stopped (INV-2852). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HEARTBEAT_STALE_MS, HOME_LOCK_FILE, HomeHeldError, holdHome, processStart } from "./home-lock.ts";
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
  const lock = (home: string) => JSON.parse(readFileSync(join(home, HOME_LOCK_FILE), "utf8")) as { pid: number; started?: string; beat?: string };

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

  test("a lock left by a run that died, whose pid now belongs to another live program, is taken over without anyone removing a file", () => {
    const home = tempDir("agentbox-home-lock-reused-");
    // After a crash or a power loss: the file names a pid, and that pid is alive — it is the test runner, not a host.
    // What the file says about when its holder started is not when that process started.
    assert.notEqual(processStart(process.ppid), undefined, "the system says when the other process started");
    writeFileSync(join(home, HOME_LOCK_FILE), `${JSON.stringify({ pid: process.ppid, at: "2026-12-01T00:00:00.000Z", started: "Thu Jan  1 00:00:00 1970", boot: "an-earlier-run" })}\n`);

    const next = holdHome(home);

    assert.equal(next.last, "died", "the earlier run is read as having died");
    assert.equal(lock(home).pid, process.pid);
    assert.equal(lock(home).started, processStart(process.pid), "and this run writes down when its own process started");
    next.stopped("test over");

    // The same file with the start time that process really has is a live holder, and is obeyed.
    const held = tempDir("agentbox-home-lock-live-");
    writeFileSync(join(held, HOME_LOCK_FILE), `${JSON.stringify({ pid: process.ppid, at: "2026-12-01T00:00:00.000Z", started: processStart(process.ppid) })}\n`);
    assert.throws(() => holdHome(held), HomeHeldError);
  });

  test("where the system cannot say when a process started, a heartbeat in the file stands in: quiet for long enough, the holder is gone", () => {
    const home = tempDir("agentbox-home-lock-beat-");
    let clock = Date.parse("2026-12-11T09:00:00Z");
    const unknown = { startOf: () => undefined, now: () => new Date(clock) };
    const first = holdHome(home, { pid: 101, alive: () => true, ...unknown });
    assert.equal(typeof lock(home).beat, "string");
    assert.equal(lock(home).started, undefined);
    clock += HEARTBEAT_STALE_MS - 1_000;
    assert.throws(() => holdHome(home, { pid: 202, alive: () => true, ...unknown }), HomeHeldError, "a holder heard from recently is obeyed");
    clock += 2_000;
    assert.equal(holdHome(home, { pid: 202, alive: () => true, ...unknown }).last, "died", "one not heard from since is not, though its pid is some live process");
    first.stopped("over"); // takes its heartbeat timer off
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
