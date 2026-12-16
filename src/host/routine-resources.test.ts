import { test } from "node:test";
import assert from "node:assert/strict";
import { RoutineResources } from "./routine-resources.ts";
import type { ToolContext } from "./tools.ts";
import type { Activity } from "./routine-execution.ts";

test("a lease is journaled before launch and closing the execution fences late writes and commands", async () => {
  const events: string[] = [];
  const owner = { activity: (row: Activity) => { events.push(row.kind); } };
  const resources = new RoutineResources(owner, () => true);
  let resolve!: () => void;
  const released = new Promise<void>(done => { resolve = done; });
  const box = {
    executionScope: async (action: string) => {
      events.push(action);
      if (action === "close") await released;
      return { id: "boot/id", confirmed: true };
    },
    exec: async (_: string, options: { scope: string }) => { events.push(options.scope); },
    writeFile: () => assert.fail("late write"),
  };
  const bound = resources.bind({ agent: { id: "ada" }, box } as unknown as ToolContext, () => false).box!;
  await bound.exec("task");
  const closed = resources.close();
  assert.throws(() => bound.writeFile("file", "late"), /stopped/);
  await assert.rejects(bound.exec("late"), /stopped/);
  resolve();
  assert.ok(await closed);
  assert.deepEqual(events, ["open", "scope", "boot/id", "close"]);
});

test("the real sandbox client binds a foreground process before it becomes a job", async t => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { BoxClient } = await import("../box/client.ts");
  const { ExecutionScopes } = await import("../boxd/execution-scopes.ts");
  const { runShell } = await import("../boxd/shell-service.ts");
  const scopes = new ExecutionScopes("daemon");
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const routes = scopes.routes(async body => {
    const input = body as Parameters<typeof runShell>[0] & { scope: string };
    const track = scopes.tracker(input.scope);
    return runShell(input, {}, undefined, undefined, child => { track(child); started(); });
  });
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const handle = routes[("POST " + req.url) as keyof typeof routes];
    try { res.end(JSON.stringify(await handle(JSON.parse(raw)))); }
    catch { res.writeHead(409); res.end("{}"); }
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const box = new BoxClient({ baseUrl: "http://127.0.0.1:" + address.port, token: "fixture" });
  const rows: Activity[] = [];
  const resources = new RoutineResources({ activity: row => rows.push(row) }, () => true);
  const bound = resources.bind({ agent: { id: "ada" }, box } as unknown as ToolContext, () => false).box!;
  const result = bound.exec("exec sleep 10", { timeoutMs: 5000 });
  await Promise.race([running, result.then(() => assert.fail("command ended before registration"))]);
  assert.equal(rows[0]?.kind, "scope");
  assert.ok(await resources.close());
  const end = await result;
  assert.equal(end.timed_out, false);
  assert.notEqual(end.exit_code, 0);
});

test("stop during a sandbox capability check prevents the internal desktop POST", async () => {
  const { BoxClient } = await import("../box/client.ts");
  const { BOXD_PROTOCOL } = await import("../protocol/index.ts");
  const box = new BoxClient({ baseUrl: "http://127.0.0.1:1", token: "fixture" });
  let posts = 0, stopped = false;
  Object.assign(box, {
    executionScope: async () => ({ id: "boot/desktop", confirmed: true }),
    health: async () => {
      stopped = true;
      return { protocol: BOXD_PROTOCOL, desktop_contract: { version: 1, snapshot_refs: true, final_observation: true, batch_progress: true } };
    },
    post: async () => { posts++; },
  });
  const resources = new RoutineResources({ activity: () => {} }, () => true);
  const scoped = resources.bind({ agent: { id: "ada" }, box } as unknown as ToolContext, () => stopped);
  await assert.rejects(scoped.box!.computer([{ action: "click", coordinate: [1, 2] }]), /stopped/);
  assert.equal(posts, 0);
  await resources.close();
});

test("revocation after enqueue fences desktop and browser work without stopping a sibling", async () => {
  const { DesktopOperations } = await import("../boxd/desktop-operations.ts");
  const { ExecutionScopes } = await import("../boxd/execution-scopes.ts");
  const { BoxClient } = await import("../box/client.ts");
  const queue = new DesktopOperations(), scopes = new ExecutionScopes("daemon");
  const box = new BoxClient({ baseUrl: "http://127.0.0.1:1", token: "fixture" });
  const resources = new RoutineResources({ activity: () => {} }, () => true);
  const sent: string[] = [], ran: string[] = [];
  let release!: () => void, ready!: () => void;
  const queued = new Promise<void>(resolve => { ready = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const held = queue.run(1, () => gate);
  Object.assign(box, {
    executionScope: async (action: string, id: string) => action === "open" ? { id: scopes.open() } : { confirmed: await scopes.close(id) },
    post: async (route: string, body: { executionScope: string }) => {
      assert.ok(body.executionScope);
      const classified = queue.classify("POST", route);
      assert.ok(classified.scopedDesktop && classified.resourceRoute);
      assert.equal(classified.route, "POST " + route.split("/scoped")[0]);
      sent.push(route);
      if (sent.length === 3) ready();
      return queue.run(1, async () => { scopes.assertActive(body.executionScope); ran.push(route); });
    },
  });
  const branch = (signal: AbortSignal) => resources.bind({ box, signal, agent: { id: "ada" } } as unknown as ToolContext, () => false).box!;
  const stop = new AbortController(), child = branch(stop.signal);
  const results = Promise.allSettled([child.computer([{ action: "screenshot" }]), child.browser({ op: "act" }),
    branch(new AbortController().signal).browser({ op: "open" })]);
  await queued;
  stop.abort();
  release();
  await held;
  assert.deepEqual((await results).map(result => result.status), ["rejected", "rejected", "fulfilled"]);
  assert.deepEqual(sent.sort(), ["/browser/scoped", "/browser/scoped", "/computer/scoped"]);
  assert.deepEqual(ran, ["/browser/scoped"]);
  assert.ok(await resources.close());
});

import { routineAction, shellDisposition } from "./routine-retry-policy.ts";
import type { RoutineRunMarks } from "./routine-outcome.ts";

test("routine jobs settle only from the same launch's exit receipt before cleanup", async () => {
  for (const mode of ["finished", "failed", "stopped", "running", "interrupted", "different", "lost"]) {
    const rows: Activity[] = [];
    const run: RoutineRunMarks = { state: "taken", activity: row => rows.push(row) };
    const resources = new RoutineResources(run, () => true); run.resources = resources;
    let closed = false;
    const job = { job_id: "job", pid: 24, log_path: "/log" };
    const promoted = { ...job, job_id: "later", log_path: "/later" };
    const box = {
      executionScope: async (action: string) => { closed ||= action === "close"; return { id: "boot/id", confirmed: true }; },
      exec: async () => ({ still_running: promoted, exit_code: -1, timed_out: false }),
      startJob: async () => job,
      jobs: async () => {
        if (mode === "lost") throw Error("unreachable");
        return { jobs: [job, promoted].map(entry => ({ ...entry, pid: mode === "different" ? 25 : 24, running: mode === "running" && !closed,
          exitUnknown: mode === "stopped", interrupted: mode === "interrupted", exit_code: mode === "failed" ? 2 : 0 })) };
      },
    };
    const bound = resources.bind({ agent: { id: "ada" }, box } as unknown as ToolContext, () => false).box!;
    for (const background of [true, false]) {
      await routineAction(run, "bash", {}, async () => background
        ? { text: "started", pendingJob: await bound.startJob("build", {}), outcome: "unknown" }
        : { text: "adopted", ...shellDisposition(await bound.exec("build", {})) });
    }
    // A replacement client can show the same job id, pid and path. Its exit is not
    // evidence about the original launch. Close must still consult the original Box.
    const reconnected = { ...box, jobs: async () => ({ jobs: [job, promoted].map(j => ({ ...j, running: false, exit_code: 0 })) }) };
    const afterReconnect = resources.bind({ agent: { id: "ada" }, box: reconnected } as unknown as ToolContext, () => false).box!;
    await afterReconnect.jobs();
    assert.equal(rows.filter(r => r.kind === "result").length, 0);
    assert.ok(await resources.close());
    const results = rows.filter(r => r.kind === "result");
    assert.deepEqual(results.map(r => r.outcome), mode === "finished" ? ["ok", "ok"] : mode === "failed" ? ["failed", "failed"] : [], mode);
  }
  for (const [exit_code, timed_out, expected] of [[0, false, "ok"], [2, false, "failed"], [124, true, "unknown"], [-1, false, "unknown"]] as const) {
    assert.equal(shellDisposition({ exit_code, timed_out, stdout: "", stderr: "" }).outcome, expected);
  }
});

test("native shell dispatch cannot clear a routine lease while an off-group process holds the observation pipe", {
  skip: process.platform !== "darwin", timeout: 8000,
}, async t => {
  const { ExecutionScopes } = await import("../boxd/execution-scopes.ts");
  const { runShell } = await import("../boxd/shell-service.ts");
  const { retireProcesses } = await import("./routine-resources.ts");
  const scopes = new ExecutionScopes("daemon");
  const routes = scopes.routes(async () => {});
  const box = {
    executionScope: async (action: string, id = "") => routes["POST /jobs/scope"]({ action, id }),
    exec: async (command: string, { scope }: { scope: string }) => runShell({ command }, {}, undefined, undefined, scopes.tracker(scope)),
  };
  const rows: Activity[] = [];
  const resources = new RoutineResources({ activity: row => rows.push(row) }, () => true);
  const bound = resources.bind({ agent: { id: "ada" }, box } as unknown as ToolContext, () => false).box!;
  const command = await bound.exec("set -m; sleep 10 </dev/null >/dev/null 2>&1 & echo $!");
  const pid = Number(command.stdout.trim());
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  t.after(() => { try { process.kill(pid, "SIGKILL"); } catch {} });
  assert.ok(process.kill(pid, 0));
  assert.equal(await resources.close(), false);
  assert.equal(await retireProcesses({
    slug: "watch", at: new Date().toISOString(), event: "started", agent: "ada", run: "r",
    scopes: rows.flatMap(row => row.kind === "scope" ? [row.scope] : []),
  }, () => box), false);
});

test("limited cleanup evidence identifies its basis without claiming detached processes stopped", async t => {
  const { revoke } = await import("./routine-resources.ts");
  const log = t.mock.method(console, "warn", () => {});
  for (const confirmationBasis of ["linux-subreaper", "group-and-pipe", "process-group"] as const) {
    const box = { executionScope: async () => ({ confirmed: true, confirmationBasis }) };
    assert.equal(await revoke([{ agent: "a", id: "scope" }], () => box), true);
  }
  assert.equal(log.mock.callCount(), 2);
  assert.match(String(log.mock.calls[0]?.arguments[0]), /group-and-pipe/);
  assert.match(String(log.mock.calls[1]?.arguments[0]), /process-group/);
});

test("process observation persists before teardown, only for the exact launch, once even if observed again", async () => {
  for (const code of [0, 9]) {
    const events: Activity[] = [];
    const resources = new RoutineResources({ activity: r => events.push(r) }, () => true);
    const launch = { job_id: "job", pid: 42, log_path: "/log" };
    const receipt = { ...launch, running: false, reason: "exited", exit_code: code };
    let lists = 0;
    const box = {
      executionScope: async () => ({ id: "scope", confirmed: true }),
      startJob: async () => launch, waitForJob: async () => receipt,
      jobs: async () => { lists++; throw Error("endpoint unavailable"); },
    };
    const bound = resources.bind({ agent: { id: "ada" }, box } as unknown as ToolContext, () => false).box!;
    const job = await bound.startJob("build", {});
    if (code === 0) resources.awaitExit("effect", job);
    const results = () => events.filter(r => r.kind === "result");
    resources.observeExits({ ...box }, [receipt]);
    resources.observeExits(box, [receipt, receipt]);
    for (const diff of [{ pid: 43 }, { log_path: "/other" }, { running: true }, { exitUnknown: true as const }, { interrupted: true }, { exit_code: -1 }]) {
      resources.observeExits(box, [{ ...receipt, ...diff }]);
    }
    assert.equal(results().length, 0);
    await bound.waitForJob({ job_id: "job" });
    if (code !== 0) resources.awaitExit("effect", job);
    assert.deepEqual(results(), [{ kind: "result", id: "effect", outcome: code === 0 ? "ok" : "failed" }]);
    resources.observeExits(box, [receipt]);
    assert.ok(await resources.close());
    assert.equal(lists, 0);
    assert.equal(results().length, 1);
  }
});

test("a failed receipt write leaves the watch its exit and the routine its pending attempt", async t => {
  const log = t.mock.method(console, "warn", () => {});
  const results: Activity[] = [];
  const resources = new RoutineResources({ activity: event => {
    if (event.kind === "result" && results.push(event) === 1) throw Error("disk unavailable");
  } }, () => true);
  const launch = { job_id: "j", pid: 42, log_path: "/log" };
  const receipt = { ...launch, running: false, reason: "exited", exit_code: 0 };
  const box = {
    executionScope: async () => ({ id: "scope", confirmed: true }),
    startJob: async () => launch, jobs: async () => ({ jobs: [receipt] }),
  };
  const bound = resources.bind({ agent: { id: "ada" }, box } as unknown as ToolContext, () => false).box!;
  resources.awaitExit("effect", await bound.startJob("build", {}));
  assert.doesNotThrow(() => resources.observeExits(box, [receipt]));
  assert.equal(log.mock.callCount(), 1);
  assert.equal(results.length, 1);
  assert.ok(await resources.close());
  assert.deepEqual(results, Array(2).fill({ kind: "result", id: "effect", outcome: "ok" }));
});
