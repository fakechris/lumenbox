/** One actor on a container at a time, from the image pull to the last step, and the keeper leaves it alone meanwhile (INV-2852). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ContainerBusyError, containerIntent, withContainerIntent } from "./container-intent.ts";
import { BoxKeeper } from "../web/box-keeper.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const BOX = "agentbox-box";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

/** `agentbox box up --recreate` in a terminal: another process asking for the same container. */
function terminal(dir: string): Promise<string> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", fileURLToPath(new URL("./testing/intent-actor.ts", import.meta.url)), BOX, dir], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", chunk => { out += String(chunk); });
    child.on("close", () => resolve(out.trim()));
  });
}

{
  test("while one actor pulls the image for a re-create, a second process does not act and the keeper does not start the box; afterwards both may", async () => {
    const dir = tempDir("agentbox-container-intent-");
    const pulling = signal(), pulled = signal();
    const steps: string[] = [];
    // The server's side: a re-create whose first step is the slow one.
    const recreate = withContainerIntent(BOX, "re-create", { dir }, async () => {
      steps.push("pull");
      pulling.resolve();
      await pulled.promise;
      // The old container is stopped inside the same intent: not a second actor.
      await withContainerIntent(BOX, "stop", { dir }, async () => { steps.push("stop"); });
      steps.push("run");
    });
    await pulling.promise;
    assert.deepEqual({ action: containerIntent(BOX, { dir })?.action, pid: containerIntent(BOX, { dir })?.pid }, { action: "re-create", pid: process.pid }, "what is being done, and by whom, can be read");

    // The terminal, during the pull.
    assert.match(await terminal(dir), new RegExp(`^busy: Container ${BOX} is being changed by another LumenBox process \\(pid ${process.pid}: re-create, since .*\\)\\. Wait for it to finish, then try again; nothing was changed by this one\\.$`));
    // A second actor in this process (the Settings page's start), during the pull.
    await assert.rejects(withContainerIntent(BOX, "start", { dir }, async () => { steps.push("a second start"); }), ContainerBusyError);

    // The keeper, during the pull: the box does not answer and its container reads as stopped — which is what a re-create looks like half way.
    let starts = 0;
    const keeper = new BoxKeeper({
      client: () => undefined, connect: async () => ({ connected: false, detail: "no route" }), log: () => {},
      recreating: () => containerIntent(BOX, { dir }) !== undefined, heldDown: () => undefined,
      container: { name: BOX, status: async () => ({ state: "exited" }), start: async () => { starts += 1; } },
      agentsOnBox: () => [], interrupt: () => [], wake: () => {}, notify: () => {},
    } as never);
    await keeper.tick();
    assert.equal(starts, 0, "the keeper leaves a container somebody is changing alone");

    pulled.resolve();
    await recreate;
    assert.deepEqual(steps, ["pull", "stop", "run"], "one actor did every step, and nobody else did any");
    assert.equal(containerIntent(BOX, { dir }), undefined);
    assert.deepEqual(readdirSync(dir).filter(name => !name.endsWith(".lock.sqlite")), [], "the record is gone when the work is");
    assert.equal(await terminal(dir), "acted", "and the terminal's turn comes after");
    await keeper.tick();
    assert.equal(starts, 1, "as does the keeper's");
  });

  test("an intent whose holder died is not obeyed, and one that failed leaves no record", async () => {
    const dir = tempDir("agentbox-container-intent-dead-");
    // A terminal killed half way through a re-create: its record names a pid that is this test runner's now.
    writeFileSync(join(dir, `container-intent-${BOX}.json`), `${JSON.stringify({ action: "re-create", pid: process.ppid, started: "Thu Jan  1 00:00:00 1970", at: "2026-12-01T00:00:00.000Z" })}\n`);
    assert.equal(containerIntent(BOX, { dir, startOf: () => "later" }), undefined);
    let acted = false;
    await withContainerIntent(BOX, "start", { dir, startOf: () => "later" }, async () => { acted = true; });
    assert.equal(acted, true);

    await assert.rejects(withContainerIntent(BOX, "start", { dir }, async () => { throw new Error("docker run failed"); }), /docker run failed/);
    assert.equal(existsSync(join(dir, `container-intent-${BOX}.json`)), false);
  });
}
