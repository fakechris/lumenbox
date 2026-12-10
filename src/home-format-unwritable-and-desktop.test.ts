/**
 * The home's format number where it cannot simply be opened (docs/05 §2.0, docs/106 §6): a home
 * that cannot be written, and the desktop app's server refusing a newer one. Apart from
 * home-format.test.ts because each test here starts the real command line, a few seconds each on
 * CI, and a file has the suite's 30-second limit (INV-2932).
 */
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { HOME_FORMAT_FILE, HOME_FORMAT_LEDGER, HOME_REFUSED_EXIT, type HomeMigration, HomeFormatError, openHome } from "./home-format.ts";
import { cli, FIXTURE, oldHome, scratch } from "./testing/home-format-kit.ts";
import { useTempDirCleanup } from "./testing/temp-dir.ts";

useTempDirCleanup();

test("a home that cannot be written still answers a command that only reads; what would need writing still stops", { skip: process.getuid?.() === 0 ? "root writes anywhere" : false }, async t => {
  const home = join(scratch(t), "home");
  cpSync(FIXTURE, home, { recursive: true });
  chmodSync(home, 0o500);
  try {
  const said: string[] = [];
  assert.deepEqual(openHome({ home, appVersion: "0.4.9", log: line => said.push(line) }), { format: 0, applied: [], created: false, unstamped: true });
  assert.equal(said.length, 1, "said once");
  assert.match(said[0]!, /cannot be written \(EACCES\), so its format number was not recorded; reading it as it is/);
  assert.equal(existsSync(join(home, HOME_FORMAT_FILE)), false);

  const listed = await cli(t, home, ["agents"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /Nova/, "the command ran, as it did before there was a number");
  assert.match(listed.stderr, /cannot be written/);

  // A migration that rewrites cannot be skipped: the layout would not be the one this version reads.
  const rewriting: HomeMigration[] = [{ to: 1, name: "stamp", rewrites: false, run: () => {} }, { to: 2, name: "split the ledger", rewrites: true, run: () => assert.fail("not run") }];
  assert.throws(() => openHome({ home, appVersion: "0.5.0", migrations: rewriting, backup: () => "/b" }), (error: unknown) => {
    assert.ok(error instanceof HomeFormatError);
    assert.match(error.message, /is format 0 and has to be upgraded to format 2 \(split the ledger\) before this version can use it, but it cannot be written \(EACCES\)\. Nothing was changed/);
    return true;
  });
  // And a newer home is refused whether or not it can be written.
  chmodSync(home, 0o700);
  writeFileSync(join(home, HOME_FORMAT_FILE), "99\n");
  chmodSync(home, 0o500);
  assert.throws(() => openHome({ home, appVersion: "0.4.9" }), /is format 99\. A newer LumenBox wrote this home/);
  } finally {
    chmodSync(home, 0o700); // so the scratch directory can be removed
  }
});

test("the desktop app shows a refused home instead of restarting the server: the status is its own, and the dialog is the server's sentence", async t => {
  const shell = createRequire(import.meta.url)("../electron/home-refused.cjs") as { HOME_REFUSED_EXIT: number; homeRefusal(recentLog: string[]): { title: string; message: string } };
  assert.equal(shell.HOME_REFUSED_EXIT, HOME_REFUSED_EXIT, "the shell and the server agree on the number");

  // What the shell does with the server it starts: `web --desktop`, its output kept line by line.
  const newer = oldHome(t);
  writeFileSync(join(newer, HOME_FORMAT_FILE), "99\n");
  writeFileSync(join(newer, HOME_FORMAT_LEDGER), `${JSON.stringify({ format: 99, from: 98, name: "later", at: "2027-06-01T00:00:00.000Z", appVersion: "0.6.3" })}\n`);
  const server = await cli(t, newer, ["web", "--port", "0", "--desktop"]);
  assert.equal(server.status, HOME_REFUSED_EXIT, server.stderr);
  const recentLog = `${server.stdout}${server.stderr}`.split("\n").filter(line => line.trim() !== "");
  const dialog = shell.homeRefusal(recentLog);
  assert.equal(dialog.title, "LumenBox cannot open its data");
  assert.match(dialog.message, /^The data in .* is format 99, written by LumenBox 0\.6\.3\. A newer LumenBox wrote this home: .*Install LumenBox 0\.6\.3 or later to use it\. Nothing was changed/);
  assert.match(shell.homeRefusal([]).message, /did not say why/, "and a server that said nothing is still not a blank dialog");

  // The shell's exit handler takes that path before its crash counter: no retry, the dialog, then quit.
  const main = readFileSync(fileURLToPath(new URL("../electron/main.cjs", import.meta.url)), "utf8");
  const handler = main.slice(main.indexOf('serverChild.on("exit"'), main.indexOf("crashRestarts += 1"));
  assert.match(handler, /if \(code === HOME_REFUSED_EXIT\) \{[\s\S]*homeRefusal\(recentLog\)[\s\S]*dialog\.showErrorBox\(refusal\.title, refusal\.message\)[\s\S]*app\.quit\(\)[\s\S]*return;/);
});
