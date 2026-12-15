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
