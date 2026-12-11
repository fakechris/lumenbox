/**
 * Which commands take the home (INV-2852): the ones that run a host on it — `web`, which is also what the desktop app
 * starts, and the terminal `chat`, which builds the same host over the same files. Everything else a person runs while
 * the app is up — `doctor`, `where`, `agents`, `usage` and the rest — reads or writes single records and is not refused.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HOME_LOCK_FILE } from "./host/home-lock.ts";
import { cli, scratch } from "./testing/home-format-kit.ts";
import { useTempDirCleanup } from "./testing/temp-dir.ts";

useTempDirCleanup();

/** A host holding `home` in another process, until the test ends. Resolves once it holds it. */
function runningHost(t: { after(fn: () => void | Promise<void>): void }, home: string): Promise<number> {
  const child = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", fileURLToPath(new URL("./web/testing/exit-host.ts", import.meta.url)), "wait", home], { stdio: ["ignore", "pipe", "inherit"] });
  const closed = new Promise<void>(resolve => child.on("close", () => resolve()));
  t.after(async () => { child.kill(); await closed; });
  return new Promise(resolve => child.stdout.on("data", chunk => { if (String(chunk).includes("ready")) resolve(child.pid!); }));
}

test("while a host holds the home, the commands a person runs beside it work as they do without one, and a second host is told who holds it and what to do", { timeout: 120_000 }, async t => {
  const beside = [["doctor"], ["where"], ["agents"], ["usage"]];
  // The same commands on a home nobody holds: what each prints and how it exits is the comparison.
  const free = join(scratch(t), "home"), held = join(scratch(t), "home");
  mkdirSync(free, { recursive: true }); mkdirSync(held, { recursive: true });
  const holder = await runningHost(t, held);
  assert.equal((JSON.parse(readFileSync(join(held, HOME_LOCK_FILE), "utf8")) as { pid: number }).pid, holder);

  // Each home is brought to the current format once, by one command, before several start on it together: that step has
  // a lock of its own (home-format.ts) and two first starts at once would meet there, host or no host.
  await Promise.all([cli(t, free, ["where"]), cli(t, held, ["where"])]);
  const [alone, withHost, second, chat] = await Promise.all([
    Promise.all(beside.map(args => cli(t, free, args))),
    Promise.all(beside.map(args => cli(t, held, args))),
    cli(t, held, ["web", "--port", "0", "--no-box"]),
    cli(t, held, ["chat", "--no-box", "Ada", "hello"]),
  ]);
  beside.forEach((args, index) => {
    const run = withHost[index]!;
    assert.equal(run.status, alone[index]!.status, `${args.join(" ")} exits as it does with no host running\n${run.stderr}`);
    assert.doesNotMatch(run.stdout + run.stderr, /Another LumenBox process/, `${args.join(" ")} is not refused`);
  });
  assert.equal((JSON.parse(readFileSync(join(held, HOME_LOCK_FILE), "utf8")) as { pid: number }).pid, holder, "and none of them took the home from the host");

  for (const [name, run] of [["web", second], ["chat", chat]] as const) {
    assert.equal(run.status, 1, `${name} stops\n${run.stdout}${run.stderr}`);
    assert.match(run.stdout + run.stderr, new RegExp(`Another LumenBox process \\(pid ${holder}\\) is running on .*home\\. Stop it first, or use the app that is already open; nothing was changed by this one\\.`), `${name} says who holds the home and what to do`);
  }
});
