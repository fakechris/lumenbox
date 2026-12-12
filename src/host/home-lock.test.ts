/** One host on a home at a time, and the next reads how the last one stopped (INV-2852). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HEARTBEAT_STALE_MS, HOME_LOCK_FILE, HomeHeldError, holdHome, processStart } from "./home-lock.ts";
import { childHost } from "../testing/child-host.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** A second process on `home`: resolves with the first line it printed. */
function other(t: { after(fn: () => void | Promise<void>): void }, home: string) {
  const child = childHost(t, fileURLToPath(new URL("./testing/home-holder.ts", import.meta.url)), [home]);
  let out = "";
  const first = new Promise<string>(resolve => {
    child.stdout!.on("data", chunk => { out += String(chunk); if (out.includes("\n")) resolve(out.trim()); });
    child.on("close", () => resolve(out.trim()));
  });
  const closed = new Promise<void>(resolve => child.on("close", () => resolve()));
  return { first, closed, tell: (word: string) => child.stdin!.write(`${word}\n`) };
}

{
  const lock = (home: string) => JSON.parse(readFileSync(join(home, HOME_LOCK_FILE), "utf8")) as { pid: number; started?: string; beat?: string };

  test("a second process is refused while the first holds the home, and takes it once the first has stopped", { timeout: 25_000 }, async t => {
    const home = tempDir("agentbox-home-lock-");
    const first = other(t, home);
    assert.equal(await first.first, "held none");

    assert.throws(() => holdHome(home), (error: unknown) => error instanceof HomeHeldError && /Another LumenBox process \(pid \d+\) is running on/.test(error.message), "this process, while the other holds it");
    const second = other(t, home);
    assert.match(await second.first, /^refused HomeHeldError: Another LumenBox process/, "and a third process the same");
    await second.closed;

    first.tell("stop");
    await first.closed;
    const next = holdHome(home);
    assert.equal(next.last, "stopped", "the next run reads that the last one left on purpose");
    next.stopped("test over");
  });

  test("a holder that died is taken over, and the next run reads that it died", { timeout: 25_000 }, async t => {
    const home = tempDir("agentbox-home-lock-died-");
    const first = other(t, home);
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
    const startOf = (pid: number) => processStart(pid) ?? (pid === process.ppid ? "a different start" : undefined);
    writeFileSync(join(home, HOME_LOCK_FILE), `${JSON.stringify({ pid: process.ppid, at: "2026-12-01T00:00:00.000Z", started: "Thu Jan  1 00:00:00 1970", boot: "an-earlier-run" })}\n`);

    const next = holdHome(home, { startOf });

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
    assert.throws(() => holdHome(home, { pid: 202, ...unknown }), HomeHeldError, "a paused process still owns its reservation");
    first.stopped("over");
    writeFileSync(join(home, HOME_LOCK_FILE), JSON.stringify({ pid: 101, beat: new Date(0).toISOString() }));
    const next = holdHome(home, { pid: 202, alive: () => true, ...unknown });
    assert.equal(next.last, "died", "legacy abandoned heartbeat");
    next.stopped("over");
  });

  test("two processes racing for a torn record cannot both enter", async t => {
    const home = tempDir("agentbox-race-");
    writeFileSync(join(home, HOME_LOCK_FILE), "{");
    const children = [other(t, home), other(t, home)];
    const lines = await Promise.all(children.map(child => child.first));
    assert.equal(lines.filter(line => line.startsWith("held")).length, 1);
    assert.equal(lines.filter(line => line.startsWith("refused")).length, 1);
    children[lines.findIndex(line => line.startsWith("held"))]!.tell("stop");
    await Promise.all(children.map(child => child.closed));
  });

  test("an old handle cannot stop or rename a restarted host even with the same PID", () => {
    const home = tempDir("agentbox-home-lock-again-");
    const first = holdHome(home);
    assert.throws(() => holdHome(home), HomeHeldError);
    first.stopped("restart");
    const next = holdHome(home);
    assert.equal(next.last, "stopped");
    next.name("new");
    first.name("old");
    first.stopped("late");
    assert.equal((lock(home) as { boot?: string }).boot, "new");
    assert.throws(() => holdHome(home), HomeHeldError);
    next.stopped("over");
  });
}
