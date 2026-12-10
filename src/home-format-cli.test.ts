/**
 * Which commands make a home (docs/05 §2.0, docs/106 §6). Apart from home-format.test.ts and
 * home-format-processes.test.ts because its test starts the real command line seven times, a few
 * seconds each on CI, and a file has the suite's 30-second limit (INV-2932).
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HOME_COMMANDS, HOME_MIGRATIONS, HOMELESS_COMMANDS, opensHome } from "./home-format.ts";
import { CLI, cli, formatOf } from "./testing/home-format-kit.ts";
import { useTempDirCleanup } from "./testing/temp-dir.ts";

useTempDirCleanup();

const CURRENT = HOME_MIGRATIONS.length;

test("a command that has no installation behind it makes no home: a word that is no command, a node, a box given away, the door's clients", async t => {
  // Every command the dispatch knows is on one list or the other, so a new one is a decision rather than a default.
  const source = readFileSync(CLI, "utf8");
  const dispatched = [...source.slice(source.indexOf("async function main()")).matchAll(/^ {4}case "([^"]+)":|; case "([^"]+)":/gm)].map(match => match[1] ?? match[2]!);
  assert.ok(dispatched.includes("web") && dispatched.includes("routines") && dispatched.length > 30, "the dispatch was read");
  for (const command of dispatched) assert.equal(Number(HOME_COMMANDS.has(command)) + Number(HOMELESS_COMMANDS.has(command)), 1, `${command} is on exactly one of HOME_COMMANDS and HOMELESS_COMMANDS`);
  assert.deepEqual([opensHome("box", "up"), opensHome("box", "connect"), opensHome("box", "build"), opensHome("frobnicate"), opensHome(undefined)], [true, false, false, false, false]);

  // On a machine with nothing in it: each of these stops at its own usage line, as before, and leaves no ~/.agentbox behind.
  // Every run has its own scratch HOME and none opens a port, so the one that does make a home starts
  // with the others rather than after them: each start is seconds on CI (INV-2932).
  const [made, runs] = await Promise.all([cli(t, undefined, ["agents"]), Promise.all([["frobnicate"], ["node", "run"], ["box", "connect"], ["watchdog"], ["supervise"], ["mcp"]].map(args => cli(t, undefined, args)))]);
  for (const run of runs) {
    assert.equal(run.status, 1, run.stderr);
    assert.equal(existsSync(join(run.userHome, ".agentbox")), false, `a home was made: ${readdirSync(run.userHome).join(", ")}`);
  }
  assert.match(runs[0]!.stderr, /Unknown command: frobnicate/);
  // And a command that does use one makes it, stamped.
  assert.equal(made.status, 0, made.stderr);
  assert.equal(formatOf(join(made.userHome, ".agentbox")), `${CURRENT}\n`);
});
