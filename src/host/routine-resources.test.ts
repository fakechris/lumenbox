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
    health: async () => {
      stopped = true;
      return { protocol: BOXD_PROTOCOL, desktop_contract: { version: 1, snapshot_refs: true, final_observation: true, batch_progress: true } };
    },
    post: async () => { posts++; },
  });
  const resources = new RoutineResources({}, () => true);
  const scoped = resources.bind({ agent: { id: "ada" }, box } as unknown as ToolContext, () => stopped);
  await assert.rejects(scoped.box!.computer([{ action: "click", coordinate: [1, 2] }]), /stopped/);
  assert.equal(posts, 0);
});
