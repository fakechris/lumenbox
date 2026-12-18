import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import { ExecutionScopes } from "./execution-scopes.ts";

for (const action of ["close", "lost host"]) test("execution scope reaps a real detached child on " + action, async t => {
  const scopes = new ExecutionScopes("boot", action === "close" ? 60_000 : 100);
  const id = scopes.open();
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });
  t.after(() => { if (!child.signalCode && child.exitCode === null) child.kill(); });
  scopes.tracker(id)(child);
  const exit = once(child, "exit", { signal: AbortSignal.timeout(5000) });
  assert.equal(await scopes.close("different/" + id), false);
  if (action === "close") assert.ok(await scopes.close(id));
  await exit;
  assert.ok(await scopes.close(id));
  assert.throws(() => scopes.tracker(id));
  assert.throws(() => scopes.renew(id));
  assert.equal(child.signalCode, "SIGKILL");
});

test("a failed group stop still requires an independent exit check", async t => {
  const scopes = new ExecutionScopes("boot");
  const id = scopes.open();
  const child = Object.assign(new EventEmitter(), { pid: 987654 });
  const signals: unknown[] = [];
  t.mock.method(process, "kill", (pid: number, signal: unknown) => {
    assert.equal(pid, -child.pid);
    signals.push(signal);
    throw Object.assign(new Error(), { code: signal === 0 ? "ESRCH" : "EPERM" });
  });
  scopes.tracker(id)(child as import("node:child_process").ChildProcess);
  child.emit("exit");
  assert.ok(await scopes.close(id));
  assert.deepEqual(signals, ["SIGKILL", 0]);
});

import { scopedSpawn } from "./scope-supervisor.ts";

test("only previously confirmed ids have idempotent close receipts", async () => {
  const scopes = new ExecutionScopes("boot");
  const id = scopes.open();
  assert.equal(await scopes.close("boot/missing"), false);
  assert.ok(await scopes.close(id));
  assert.ok(await scopes.close(id));
});

for (const end of ["normal", "cancel", "lost receipt"]) test("Linux scope subreaper: " + end, {
  skip: process.platform !== "linux", timeout: 8000,
}, async t => {
  const scopes = new ExecutionScopes("boot"), id = scopes.open();
  const command = end === "lost receipt" ? "echo $$; exec sleep 30" :
    'setsid sleep 30 </dev/null >/dev/null 2>&1 & echo $!; ' + (end === "normal" ? "exit 7" : "wait");
  const child = scopedSpawn(true, "/bin/sh", ["-c", command], {
    detached: true, env: { PATH: "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "pipe"],
  });
  scopes.tracker(id)(child);
  child.stderr.on("data", data => t.diagnostic(String(data)));
  const exited = once(child, "exit");
  const pid = Number(String((await Promise.race([once(child.stdout, "data"), exited.then(() => [])]))[0]).trim());
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  t.after(() => { try { process.kill(pid, "SIGKILL"); } catch {} });
  if (end === "normal") assert.equal((await exited)[0], 7);
  if (end === "lost receipt") child.kill("SIGKILL");
  assert.equal(await scopes.close(id), end !== "lost receipt");
  if (end !== "lost receipt") assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("cancelling immediately after spawn still produces a Linux cleanup receipt", {
  skip: process.platform !== "linux", timeout: 8000,
}, async () => {
  const scopes = new ExecutionScopes("boot"), id = scopes.open();
  const child = scopedSpawn(true, "/bin/sleep", ["10"], {
    detached: true, env: {}, stdio: ["ignore", "pipe", "pipe"],
  });
  scopes.tracker(id)(child);
  assert.ok(await scopes.close(id));
});

for (const escaped of [true, false]) test("Darwin scope reports " + (escaped ? "a surviving off-group child" : "ordinary exit"), {
  skip: process.platform !== "darwin", timeout: 8000,
}, async t => {
  const scopes = new ExecutionScopes("boot"), id = scopes.open();
  const close = scopes.routes(async () => {})["POST /jobs/scope"];
  const child = scopedSpawn(true, "/bin/bash", ["-c", escaped
    ? "set -m; sleep 10 </dev/null >/dev/null 2>&1 & echo $!"
    : "sleep 0.02 & wait; echo 0"], {
    detached: true, env: { PATH: "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "pipe"],
  });
  scopes.tracker(id)(child);
  let output = "";
  child.stdout.on("data", data => { output += data; });
  await Promise.all([once(child, "exit"), once(child.stdout, "end")]);
  const pid = Number(output.trim());
  if (escaped) {
    assert.ok(Number.isSafeInteger(pid) && pid > 1);
    t.after(() => { try { process.kill(pid, "SIGKILL"); } catch {} });
    assert.ok(process.kill(pid, 0));
  }
  const result = await close({ action: "close", id });
  assert.equal(result.confirmed, !escaped);
  assert.equal(await scopes.close(id), !escaped, "an unconfirmed scope is never promoted by closing it twice");
  assert.equal(result.confirmationBasis, "group-and-pipe");
});
