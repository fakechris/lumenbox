/**
 * Which commands take the home (INV-2852): the ones that run a host on it — `web`, which is also what the desktop app
 * starts, and the terminal `chat`, which builds the same host over the same files. Everything else a person runs while
 * the app is up reads or writes single records and is not refused.
 *
 * Three processes and no more: each start of the command line is seconds on CI, and a file has the suite's 30-second
 * limit (INV-2932). The rule itself is read from the source; that a second server is refused is tested in-process
 * (web/exits.test.ts), and the lock's own cases in host/home-lock.test.ts.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HOME_LOCK_FILE } from "./host/home-lock.ts";
import { childHost } from "./testing/child-host.ts";
import { CLI, cli, scratch } from "./testing/home-format-kit.ts";
import { useTempDirCleanup } from "./testing/temp-dir.ts";

useTempDirCleanup();

test("the home is taken in two places only: where the server starts and where the terminal chat builds its host", () => {
  const source = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
  const takers = ["./cli.ts", "./web/server.ts"].flatMap(file => [...source(file).matchAll(/\b(holdHome|holdHomeToExit)\(/g)].map(match => `${file}: ${match[1]}`));
  assert.deepEqual(takers, ["./cli.ts: holdHomeToExit", "./web/server.ts: holdHome"]);
  const cliSource = readFileSync(CLI, "utf8"), chat = cliSource.slice(cliSource.indexOf("async function cmdChat("));
  assert.ok(chat.indexOf("holdHomeToExit(") > 0 && chat.indexOf("holdHomeToExit(") < chat.indexOf("\nasync function ", 10), "and the one in the command line is in `chat`");
});

test("beside a running host a command that is not one works, and a second host is told who holds the home and what to do", { timeout: 25_000 }, async t => {
  const home = join(scratch(t), "home");
  mkdirSync(home, { recursive: true });
  const host = childHost(t, fileURLToPath(new URL("./web/testing/exit-host.ts", import.meta.url)), ["wait", home]);
  await new Promise<void>((resolve, reject) => {
    host.stdout!.on("data", chunk => { if (String(chunk).includes("ready")) resolve(); });
    host.once("close", code => reject(new Error(`the host ended before it held the home (exit ${code})`)));
  });
  const holder = host.pid!;
  assert.equal((JSON.parse(readFileSync(join(home, HOME_LOCK_FILE), "utf8")) as { pid: number }).pid, holder);

  // One at a time: every start takes the format lock for a moment (home-format.ts), and two starting together meet there.
  const agents = await cli(t, home, ["agents"]);
  assert.equal(agents.status, 0, `agents runs beside the host\n${agents.stderr}`);
  assert.doesNotMatch(agents.stdout + agents.stderr, /Another LumenBox process/);
  assert.equal((JSON.parse(readFileSync(join(home, HOME_LOCK_FILE), "utf8")) as { pid: number }).pid, holder, "and did not take the home from it");

  const chat = await cli(t, home, ["chat", "--no-box", "Ada", "hello"]);
  assert.equal(chat.status, 1, `chat stops\n${chat.stdout}${chat.stderr}`);
  assert.match(chat.stdout + chat.stderr, new RegExp(`Another LumenBox process \\(pid ${holder}\\) is running on .*home\\. Stop it first, or use the app that is already open; nothing was changed by this one\\.`));
});
