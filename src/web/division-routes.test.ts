import { fixtureAdmission } from "../testing/admission.ts";
/**
 * The division of work through the real server (INV-1667): a thread's forks are folded under it on
 * `/api/conversations`, a task's forks ride on it on `/api/tasks`, and a fork's thread refuses a
 * message from the page — nobody but the turn that forked it talks to a fork.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
import { AgentRegistry } from "../agents/registry.ts";
import { AgentBus } from "../agents/bus.ts";
import { ForkEvents, forkEventsPath } from "../host/fork-events.ts";
import { PendingWork } from "../host/pending-work.ts";
import { JobWatch } from "../host/job-watch.ts";
import { cancelForkById } from "../host/fork-tool.ts";
import { TaskStore } from "../host/tasks.ts";
import { startWebServer } from "./server.ts";
import { handleForkCancelRoute } from "./fork-routes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

const PORT = await new Promise<number>((resolve, reject) => {
  const probe = createServer().listen(0, "127.0.0.1", () => { const address = probe.address(); probe.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port")))); });
});
const BASE = `http://127.0.0.1:${PORT}`;

test("forks are folded under the thread that started them, ride on their task, and their threads take no message from the page", async () => {
  const home = tempDir("agentbox-division-routes-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined;
  try {
    const registry = new AgentRegistry(join(home, "agents"));
    const ada = registry.create({ name: "Ada", boxId: registry.box.id }).id;
    const at = new Date().toISOString();
    registry.appendTranscript(ada, { role: "user", text: "hello", at } as never, "feishu-oc_1");
    const task = new TaskStore(join(home, "tasks.jsonl")).create({ title: "price check", requester: "operator", assigneeId: ada, conversation: "main" })!;
    const forks = new ForkEvents(forkEventsPath(join(home, "pending-work.jsonl")));
    forks.spawned({ id: "pw-1", agentId: ada, parent: "main", child: "fork/main-k-1", brief: "find pricing", taskId: task.id });
    forks.spawned({ id: "pw-2", agentId: ada, parent: "main", child: "fork/main-k-2", brief: "tell the team", taskId: task.id });
    const retainedWorktree = join(home, "pw-3-worktree");
    mkdirSync(retainedWorktree);
    writeFileSync(join(retainedWorktree, "untracked.txt"), "keep me\n");
    forks.spawned({ id: "pw-3", agentId: ada, parent: "feishu-oc_1", child: "fork/feishu-oc_1-k-1", brief: "read the doc", worktreePath: retainedWorktree });
    forks.reported("pw-1", "done");
    forks.fenced(ada, "fork/main-k-2", "SendToAgent");

    stop = await startWebServer({ port: PORT, host: "127.0.0.1", token: "t0k", useBox: false, onLog: () => {} });
    const headers = { "content-type": "application/json", authorization: "Bearer t0k" };
    const get = async (path: string) => (await fetch(`${BASE}${path}`, { headers })).json();

    const { conversations } = (await get(`/api/conversations?agent=${ada}`)) as { conversations: { id: string; forks?: { id: string; brief: string; status: string }[] }[] };
    const byId = Object.fromEntries(conversations.map(conversation => [conversation.id, conversation.forks?.map(fork => [fork.id, fork.status]) ?? []]));
    assert.deepEqual(byId, {
      main: [["fork/main-k-1", "done"], ["fork/main-k-2", "fenced"]],
      "feishu-oc_1": [["fork/feishu-oc_1-k-1", "running"]],
    }, "each thread carries its own children and no other's, and no child is a thread of its own");

    const { tasks } = (await get("/api/tasks")) as { tasks: { id: string; forks?: { brief: string; status: string }[] }[] };
    assert.deepEqual(tasks.find(entry => entry.id === task.id)?.forks?.map(fork => [fork.brief, fork.status]), [["find pricing", "done"], ["tell the team", "fenced"]]);

    const refused = await fetch(`${BASE}/api/prompt`, { method: "POST", headers, body: JSON.stringify({ agent: ada, conversation: "fork/main-k-1", text: "hi" }) });
    assert.equal(refused.status, 409);
    assert.equal(((await refused.json()) as { code: string }).code, "fork-read-only");

    // Sync snapshot carries rich fork contract summaries for next-ui (INV-2604).
    const snapshot = (await get(`/api/transcript?sync=1&agent=${ada}&conversation=main`)) as {
      entries: unknown[];
      cursor: string;
      forks: { id: string; child: string; title: string; status: string }[];
    };
    assert.equal(snapshot.forks.length, 2);
    assert.deepEqual(snapshot.forks.map(f => [f.id, f.child, f.status]), [
      ["pw-1", "fork/main-k-1", "done"],
      ["pw-2", "fork/main-k-2", "fenced"],
    ]);

    // With no connected Box or runtime ownership, cancellation must not claim the child stopped.
    const cancelRes = await fetch(`${BASE}/api/forks/cancel`, {
      method: "POST",
      headers,
      body: JSON.stringify({ agent: ada, forkId: "pw-3", reason: "no longer needed" }),
    });
    assert.equal(cancelRes.status, 409);
    const feishuSnap = (await get(`/api/transcript?sync=1&agent=${ada}&conversation=feishu-oc_1`)) as {
      forks: { id: string; status: string; reason?: string; worktreeStatus?: string }[];
    };
    assert.equal(feishuSnap.forks[0]?.status, "stuck");
    assert.match(feishuSnap.forks[0]?.reason ?? "", /stop unconfirmed/);
    assert.match(feishuSnap.forks[0]?.worktreeStatus ?? "", /worktree retained/);
    assert.equal(existsSync(join(retainedWorktree, "untracked.txt")), true);
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test("fork cancel route waits for its child turn to stop before recording cancellation", async () => {
  const root = tempDir("agentbox-fork-cancel-route-");
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const agent = registry.create({ name: "Ada" });
    const child = "fork/main-cancel-route";
    const ledger = new PendingWork(join(root, "pending-work.jsonl"));
    ledger.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    ledger.forks.spawned({ id: "pw-cancel-route", agentId: agent.id, parent: "main", child, brief: "safe stop" });
    const bus = new TestBus(registry, async (_record, _inbound, signal) => {
      await new Promise<void>(resolve => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    });
    bus.sendFromUser(agent.id, "work", fixtureAdmission({ conversation: child }));
    const turn = bus.runExclusive(agent.id, { conversation: child });
    const deadline = Date.now() + 5_000;
    while (!bus.isActive(agent.id, child) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(bus.isActive(agent.id, child), true);
    const box = {
      killJob: async () => {},
      waitForJob: async () => ({ running: false, log_path: "", tail: "", reason: "exited" }),
    };
    const jobWatch = new JobWatch({ box: () => box, wake: async () => {}, log: () => {} });
    const result = await handleForkCancelRoute({ agent: agent.id, forkId: "pw-cancel-route" }, {
      registry,
      bus,
      pendingWork: ledger,
      orchestrator: { boxClient: () => box as never, jobWatch },
      mayControl: () => true,
    });
    await turn;
    assert.equal(result.status, 200);
    assert.equal(ledger.forks.get("pw-cancel-route")?.status, "cancelled");
    assert.equal(bus.isActive(agent.id, child), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an empty JobWatch after restart is not proof of exit; durable worktree is retained", async () => {
  const root = tempDir("agentbox-fork-cancel-restart-");
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const agent = registry.create({ name: "Ada" });
    const child = "fork/main-cancel-restart";
    const worktreePath = join(root, "worktree");
    mkdirSync(worktreePath);
    const file = join(worktreePath, "untracked.txt");
    writeFileSync(file, "preserve after restart\n");
    const ledger = new PendingWork(join(root, "pending-work.jsonl"));
    ledger.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    ledger.forks.spawned({
      id: "pw-cancel-restart",
      agentId: agent.id,
      parent: "main",
      child,
      brief: "safe restart cancellation",
      worktreePath,
      worktreeBranch: "worker/pw-cancel-restart",
      worktreeRepoRoot: root,
      worktreeBaseRef: "main",
    });
    const bus = new TestBus(registry, async () => {});
    let boxCalls = 0;
    const box = {
      exec: async () => { boxCalls += 1; return { stdout: "", stderr: "", exit_code: 0 }; },
      killJob: async () => { boxCalls += 1; },
      waitForJob: async () => ({ running: false, log_path: "", tail: "", reason: "exited" }),
    };
    const jobWatch = new JobWatch({ box: () => box, wake: async () => {}, log: () => {} });
    const result = await handleForkCancelRoute({ agent: agent.id, forkId: "pw-cancel-restart" }, {
      registry,
      bus,
      pendingWork: ledger,
      orchestrator: { boxClient: () => box as never, jobWatch },
      mayControl: () => true,
    });
    assert.equal(result.status, 409);
    assert.equal(boxCalls, 0, "no target-specific durable job ID is available to stop or verify");
    assert.equal(ledger.forks.get("pw-cancel-restart")?.status, "stuck");
    assert.match(ledger.forks.get("pw-cancel-restart")?.reason ?? "", /stop unconfirmed/);
    assert.equal(existsSync(file), true);
    assert.equal(readFileSync(file, "utf8"), "preserve after restart\n");
    const retry = await handleForkCancelRoute({ agent: agent.id, forkId: "pw-cancel-restart" }, {
      registry,
      bus,
      pendingWork: ledger,
      orchestrator: { boxClient: () => box as never, jobWatch },
      mayControl: () => true,
    });
    assert.equal(retry.status, 409);
    assert.match(JSON.stringify(retry.body), /no active turn or durable child-job record/);
    assert.doesNotMatch(JSON.stringify(retry.body), /previous stop is unconfirmed/);
    assert.equal(boxCalls, 0, "a retry remains fail-closed without performing Box or worktree operations");
    assert.equal(readFileSync(file, "utf8"), "preserve after restart\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lost attached-Box job watch cannot authorize fork worktree cleanup", async () => {
  const root = tempDir("agentbox-fork-cancel-lost-watch-");
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const agent = registry.create({ name: "Ada" });
    const child = "fork/main-lost-watch";
    const worktreePath = join(root, "worktree");
    mkdirSync(worktreePath);
    const file = join(worktreePath, "untracked.txt");
    writeFileSync(file, "keep while process ownership is unknown\n");
    const ledger = new PendingWork(join(root, "pending-work.jsonl"));
    ledger.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    ledger.forks.spawned({ id: "pw-lost-watch", agentId: agent.id, parent: "main", child, brief: "retain on unknown job", worktreePath });
    const bus = new TestBus(registry, async (_record, _inbound, signal) => {
      await new Promise<void>(resolve => signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve(), { once: true }));
    });
    bus.sendFromUser(agent.id, "work", fixtureAdmission({ conversation: child }));
    const turn = bus.runExclusive(agent.id, { conversation: child });
    const deadline = Date.now() + 5_000;
    while (!bus.isActive(agent.id, child) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    let boxCalls = 0;
    const box = {
      exec: async () => { boxCalls += 1; return { stdout: "", stderr: "", exit_code: 0 }; },
      killJob: async () => { boxCalls += 1; },
      waitForJob: async () => { boxCalls += 1; throw new Error("No job job-lost"); },
    };
    const jobWatch = new JobWatch({
      box: agentId => { assert.equal(agentId, agent.id); return box; },
      wake: async () => {},
      log: () => {},
      lostAfterMs: 0, // the watch is given up at once: a box that fails is otherwise asked again for ten minutes first (INV-2851)
    });
    jobWatch.watch({ agentId: agent.id, conversation: child, jobId: "job-lost", command: "sleep 60" });
    const watchDeadline = Date.now() + 5_000;
    while (jobWatch.openJobs(agent.id, child).length > 0 && Date.now() < watchDeadline) await new Promise(resolve => setTimeout(resolve, 5));
    const result = await handleForkCancelRoute({ agent: agent.id, forkId: "pw-lost-watch" }, {
      registry,
      bus,
      pendingWork: ledger,
      orchestrator: { boxClient: () => box as never, jobWatch },
      mayControl: () => true,
    });
    await turn;
    assert.equal(result.status, 409);
    assert.match(JSON.stringify(result.body), /could not verify exit/);
    assert.equal(ledger.forks.get("pw-lost-watch")?.status, "stuck");
    assert.equal(readFileSync(file, "utf8"), "keep while process ownership is unknown\n");
    assert.equal(boxCalls, 1, "only the failed watcher poll ran; cancellation did not kill or clean without an ID");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unconfirmed initial job does not skip the post-idle late-adoption sweep", async () => {
  const root = tempDir("agentbox-fork-cancel-late-adoption-");
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const agent = registry.create({ name: "Ada" });
    const child = "fork/main-late-adoption";
    const worktreePath = join(root, "worktree");
    mkdirSync(worktreePath);
    const file = join(worktreePath, "untracked.txt");
    writeFileSync(file, "retain while the first stop is unconfirmed\n");
    const ledger = new PendingWork(join(root, "pending-work.jsonl"));
    ledger.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    ledger.forks.spawned({ id: "pw-late-adoption", agentId: agent.id, parent: "main", child, brief: "stop late adoption", worktreePath });
    let initialStopAttempted!: () => void;
    const initialStop = new Promise<void>(resolve => { initialStopAttempted = resolve; });
    let childActive = true;
    const bus = { isActive: () => childActive, cancelConversation: () => {} };
    const stopped = new Set<string>();
    const box = {
      async killJob(jobId: string) {
        if (jobId === "job-initial") {
          initialStopAttempted();
          throw new Error("initial stop could not be confirmed");
        }
        stopped.add(jobId);
      },
      async waitForJob({ job_id, timeout_ms }: { job_id: string; timeout_ms?: number }) {
        if (job_id === "job-initial" && (timeout_ms ?? 0) <= 250) throw new Error("No job job-initial");
        if (stopped.has(job_id)) return { running: false, exit_code: 137, log_path: "", tail: "", reason: "exited" };
        return { running: true, log_path: "", tail: "", reason: "timeout" };
      },
    };
    const watchedJobs = [{ agentId: agent.id, conversation: child, jobId: "job-initial", command: "sleep 60" }];
    const jobWatch = {
      openJobs: (agentId: string, conversation: string) => watchedJobs.filter(job => job.agentId === agentId && job.conversation === conversation),
      takeUnconfirmedStops: () => [],
      suppressConversationWakes: () => {},
    };
    const result = cancelForkById({ agent, bus: bus as never, pendingWork: ledger, box: box as never, jobWatch: jobWatch as never }, "pw-late-adoption");
    await initialStop;
    watchedJobs.push({ agentId: agent.id, conversation: child, jobId: "job-late", command: "sleep 60" });
    childActive = false;
    const cancelled = await result;
    assert.equal(cancelled.ok, false);
    assert.ok(stopped.has("job-late"), "the post-idle sweep stops a job adopted after the initial stop failed");
    assert.equal(ledger.forks.get("pw-late-adoption")?.status, "stuck");
    assert.equal(readFileSync(file, "utf8"), "retain while the first stop is unconfirmed\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
