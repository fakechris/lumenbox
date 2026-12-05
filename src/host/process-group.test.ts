/**
 * Stopping a program with everything it started (INV-2626), on real processes: a tree that ignores
 * SIGTERM is gone within the bound, and a group still there when its owner exits goes with it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stopProcessGroup, STOP_GRACE_MS } from "./process-group.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const skip = process.platform === "win32" ? "no process groups on Windows" : false;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const read = (file: string): string => (existsSync(file) ? readFileSync(file, "utf8") : "");
/** Writes a rising number to the file named by its argument while it lives (a minute at most); `stubborn` ignores SIGTERM. */
const beating = (stubborn: boolean): string =>
  `${stubborn ? `process.on("SIGTERM",()=>{});` : ""}const fs=require("fs");let n=0;setInterval(()=>{try{fs.writeFileSync(process.argv[1],String(++n))}catch{}},25);setTimeout(()=>process.exit(0),60000)`;
/** A program that starts `beating` below it and stays. */
const parentOf = (stubborn: boolean): string =>
  `${stubborn ? `process.on("SIGTERM",()=>{});` : ""}require("child_process").spawn(process.execPath,["-e",${JSON.stringify(beating(stubborn))},process.argv[1]],{stdio:"inherit"});setInterval(()=>{},1000)`;

async function started(file: string): Promise<void> {
  for (let waited = 0; read(file) === "" && waited < 10_000; waited += 25) await pause(25);
  assert.notEqual(read(file), "", "the program below the child started");
}
async function quiet(file: string): Promise<boolean> {
  const before = read(file);
  await pause(250);
  return read(file) === before;
}

test("a child and the program it started, both ignoring SIGTERM, are gone when the stop resolves, soon after the grace period", { skip }, async () => {
  const beat = join(tempDir("process-group-"), "beat");
  const child = spawn(process.execPath, ["-e", parentOf(true), beat], { stdio: "ignore", detached: true });
  await started(beat);
  const before = Date.now();
  assert.equal(await stopProcessGroup(child), true, "the whole group is gone");
  assert.ok(Date.now() - before < STOP_GRACE_MS + 2_000, `bounded: took ${Date.now() - before} ms`);
  assert.equal(await quiet(beat), true, "the program below the child no longer runs");
});

test("a group its owner never stopped is ended when the owner exits", { skip }, async () => {
  const beat = join(tempDir("process-group-"), "beat");
  const module = fileURLToPath(new URL("./process-group.ts", import.meta.url));
  // The owner: starts the tree, takes ownership of its group, waits until it runs, and leaves without stopping it.
  const owner = `
    import { spawn } from "node:child_process";
    import { existsSync } from "node:fs";
    import { ownGroup } from ${JSON.stringify(module)};
    const child = spawn(process.execPath, ["-e", ${JSON.stringify(parentOf(false))}, process.argv[1]], { stdio: "ignore", detached: true });
    ownGroup(child);
    const wait = setInterval(() => { if (existsSync(process.argv[1])) { clearInterval(wait); process.exit(0); } }, 25);
  `;
  const ran = spawnSync(process.execPath, ["--experimental-transform-types", "--input-type=module", "-e", owner, beat], { encoding: "utf8", timeout: 20_000 });
  assert.equal(ran.status, 0, ran.stderr);
  assert.notEqual(read(beat), "", "the tree ran");
  assert.equal(await quiet(beat), true, "nothing of the tree outlived its owner");
});
