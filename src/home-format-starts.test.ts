/**
 * The home's format number as a start meets it (docs/05 §2.0, docs/106 §6): the command line on a
 * home it cannot read and on one 0.4.9 wrote, and two starts at once. Apart from
 * home-format.test.ts because each test here starts another process, a few seconds each on CI,
 * and a file has the suite's 30-second limit (INV-2932).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HOME_FORMAT_FILE, HOME_MIGRATIONS, HOME_REFUSED_EXIT, type HomeMigration, HomeFormatError, openHome, readFormatLedger } from "./home-format.ts";
import { cli, FIXTURE, formatOf, oldHome, scratch } from "./testing/home-format-kit.ts";
import { useTempDirCleanup } from "./testing/temp-dir.ts";

useTempDirCleanup();

const CURRENT = HOME_MIGRATIONS.length;

test("the command line passes through it: a home it cannot read stops the command with its own exit status, a 0.4.9 home is stamped and answered from", async t => {
  const newer = oldHome(t);
  writeFileSync(join(newer, HOME_FORMAT_FILE), "99\n");
  const home = join(scratch(t), "home");
  cpSync(FIXTURE, home, { recursive: true });
  const [refused, help, listed] = await Promise.all([cli(t, newer, ["agents"]), cli(t, newer, ["help"]), cli(t, home, ["agents"])]);

  assert.equal(refused.status, HOME_REFUSED_EXIT, "not the status of a crash");
  assert.match(refused.stderr, /error: The data in .* is format 99\. A newer LumenBox wrote this home/);
  assert.equal(refused.stdout, "", "the command did not run");
  assert.equal(help.status, 0, "help is not held hostage by a home");
  assert.equal(formatOf(newer), "99\n");

  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /Nova/);
  assert.equal(formatOf(home), `${CURRENT}\n`);
});

test("two starts at once: the second is told another process is upgrading while the first lives, reads plainly once it is done, and takes over if it was killed", async t => {
  // A process that takes the lock and stays in its migration until told to go on (or killed).
  const holder = (home: string) => {
    const script = `
      import { openHome } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL("./home-format.ts", import.meta.url))).href)};
      import { existsSync } from "node:fs";
      const wait = () => { while (!existsSync(${JSON.stringify(join(home, "go"))})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); };
      const opened = openHome({ home: ${JSON.stringify(home)}, appVersion: "0.4.9", migrations: [{ to: 1, name: "slow stamp", rewrites: false, run: () => { console.log("holding"); wait(); } }] });
      console.log(JSON.stringify(opened));`;
    const child = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", "--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    const holding = new Promise<void>(resolve => child.stdout.on("data", chunk => { out += String(chunk); if (out.includes("holding")) resolve(); }));
    const done = new Promise<number | null>(resolve => child.on("close", status => resolve(status)));
    t.after(() => child.kill("SIGKILL"));
    return { child, holding, done, said: () => out };
  };
  const slow: HomeMigration[] = [{ to: 1, name: "slow stamp", rewrites: false, run: () => {} }];

  // Both holders start together: each has its own home and neither opens a port, and every start is
  // seconds on CI (INV-2932).
  const home = oldHome(t);
  const first = holder(home);
  const abandoned = oldHome(t);
  const killed = holder(abandoned);
  await first.holding;
  assert.throws(() => openHome({ home, appVersion: "0.4.9", migrations: slow }), (error: unknown) => {
    assert.ok(error instanceof HomeFormatError);
    assert.equal(error.transient, true, "starting again a moment later is the answer, so this is not the refused-home status");
    assert.match(error.message, new RegExp(`Another LumenBox process \\(pid ${first.child.pid}\\) is upgrading the data`));
    return true;
  });
  assert.equal(existsSync(join(home, HOME_FORMAT_FILE)), false, "the second start changed nothing");
  writeFileSync(join(home, "go"), "");
  assert.equal(await first.done, 0);
  assert.match(first.said(), /"applied":\[1\]/);
  assert.deepEqual(openHome({ home, appVersion: "0.4.9", migrations: slow }), { format: 1, applied: [], created: false }, "a third start is a plain read");
  assert.equal(readFormatLedger(home).length, 1, "brought forward once");
  assert.equal(existsSync(join(home, "FORMAT.lock")), false);

  // Killed while it held the lock: the lock names a process that is gone, and the next start takes it over.
  await killed.holding;
  killed.child.kill("SIGKILL");
  await killed.done;
  assert.equal(readFileSync(join(abandoned, "FORMAT.lock"), "utf8").trim(), String(killed.child.pid), "the lock was left behind");
  assert.deepEqual(openHome({ home: abandoned, appVersion: "0.4.9", migrations: slow }).applied, [1]);
  assert.equal(existsSync(join(abandoned, "FORMAT.lock")), false);
});
