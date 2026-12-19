/**
 * A delivery and a restart, on a real host process killed mid-way (INV-3284). The child delivers a task and dies after the
 * submission while its turn still runs, or after the turn's end is on the ledger but before the settle rule heard it. The
 * restarted host may finish the turn or leave the task to its agent (docs/131 §3); either way the records agree, nobody
 * gets two replies, and the task ends as delivered with no person in between.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { executionDisagreement } from "./work-execution.ts";
import { TaskStore } from "./tasks.ts";
import { fixture } from "./testing/admission-handoff-kit.ts";

const CHILD = fileURLToPath(new URL("./testing/delivery-crash.ts", import.meta.url));

function killAt(root: string, point: string): Promise<{ signal: NodeJS.Signals | null; stderr: string }> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", CHILD, root, point], {
      env: { ...process.env, AGENTBOX_HOME: root }, stdio: ["ignore", "ignore", "pipe"], timeout: 10_000,
    });
    let stderr = "";
    child.stderr.setEncoding("utf8"); child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", error => resolve({ signal: null, stderr: `${stderr}${error.message}\n` }));
    child.on("close", (_code, signal) => resolve({ signal, stderr }));
  });
}

// Both children start as the file loads: nearly all of each one's time is importing the host.
const POINTS = ["after-submit", "end-before-settle", "withdrawn-before-cancel", "done-then-withdrawn-before-cancel"] as const;
const runs = POINTS.map(point => { const root = mkdtempSync(join(tmpdir(), `delivery-restart-${point}-`)); return { point, root, killed: killAt(root, point) }; });

for (const { point, root, killed } of runs) test(`killed ${point}: the restarted host puts the records right, and nothing runs twice`, async () => {
  try {
    const { signal, stderr } = await killed;
    assert.equal(signal, "SIGKILL", stderr);
    const before = new TaskStore(join(root, "tasks.jsonl")).get("t1")!;
    if (point.endsWith("withdrawn-before-cancel")) assert.ok(before.mandate?.withdrawn && before.workRoot?.state.status !== "cancelled", "withdrawn on disk, the request not yet cancelled");
    else {
      assert.ok(before.delivery?.submitted, "the submission was on disk before the process died");
      assert.notEqual(before.status, "done", "and had not ended the task");
    }
    const tasks = new TaskStore(join(root, "tasks.jsonl"));
    const f = fixture(root, tasks);
    try {
      f.orch.bus.recover();
      f.orch.resumeInterrupted();
      await f.orch.settle();
      await new Promise<void>(resolve => setImmediate(resolve));
      const task = tasks.get("t1")!;
      assert.equal(executionDisagreement(task), undefined, "the task, its request and its pursuit agree");
      if (point.endsWith("withdrawn-before-cancel")) {
        // The person's stop was saved and its cancellation was not: nothing goes on after the restart, and the request is
        // stopped. A task already done stays done, its delivery still on it (INV-3294).
        const done = point.startsWith("done");
        assert.deepEqual([task.status, task.mandate?.withdrawn?.by, task.workRoot?.state.status], [done ? "done" : "dropped", "alice", "cancelled"]);
        if (done) assert.ok(task.delivery?.submitted && task.history.some(line => line.delivery?.action === "submit" && line.note === "Written."), "what was delivered is still on it, readable");
        const calls = (f.registry.readTranscript(f.agent.id) as { role?: string; tool?: string }[]).filter(entry => entry.role === "tool" || entry.tool !== undefined);
        assert.equal(calls.length, 0, "no call after the restart");
        return;
      }
      assert.deepEqual([task.status, task.history.at(-1)?.closed], ["done", "delivery"], "ended as delivered, by nobody's acceptance");
      const replies = (f.registry.readTranscript(f.agent.id) as { role?: string; text?: string }[]).filter(entry => entry.role === "assistant" && entry.text);
      assert.ok(replies.length <= 1, `at most one closing reply: ${replies.map(entry => entry.text).join(" | ")}`);
    } finally { f.cleanup(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
