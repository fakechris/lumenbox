import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { McpFace, expandRequested, faceBaseUrl, IN_FLIGHT_LIMIT, LEASE_MS, ROUTE_PATH } from "./mcp-face.ts";
import { PolicyGate } from "./policy.ts";
import { handleMcpRequest } from "../web/mcp-server.ts";
import { PRESETS, presetNamed } from "./presets.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

function fakeManager(names: string[], call = async (name: string, input: unknown) => `${name}(${JSON.stringify(input)})`) {
  return {
    tools: () => names.map(name => ({ name, description: `does ${name}`, inputSchema: { type: "object", properties: {} } })),
    call,
  };
}

test("a request expands to exact names against what the turn itself may call; wildcards must match; nothing is lent that was withheld", () => {
  const mine = ["github__read_issue", "github__list_prs", "jira__search"];
  assert.deepEqual(expandRequested(["github__*"], mine), { allowed: ["github__list_prs", "github__read_issue"] });
  assert.deepEqual(expandRequested(["jira__search", "jira__search"], mine), { allowed: ["jira__search"] });
  assert.match((expandRequested(["jira__create"], mine) as { error: string }).error, /not an MCP tool you may call/);
  assert.match((expandRequested(["slack__*"], mine) as { error: string }).error, /matches no MCP tool/);
  assert.match((expandRequested([], mine) as { error: string }).error, /No MCP tools were named/);
});

test("minting: exact names snapshotted, a fork cannot mint, no address means no route", () => {
  const face = new McpFace({ mcp: () => fakeManager(["a__x"]), jobsOf: () => undefined, auditPath: null });
  assert.match((face.mint({ agentId: "a1", agentName: "Ada", conversation: "main", requested: ["a__x"], allowedMcp: ["a__x"] }) as { error: string }).error, /no address/);
  face.baseUrl = "http://host.docker.internal:7777";
  assert.match((face.mint({ agentId: "a1", agentName: "Ada", conversation: "fork/main-1", requested: ["a__x"], allowedMcp: ["a__x"] }) as { error: string }).error, /fork cannot delegate/);
  const minted = face.mint({ agentId: "a1", agentName: "Ada", conversation: "main", workId: "w1", requested: ["a__*"], allowedMcp: ["a__x", "b__y"] });
  assert.ok("route" in minted);
  assert.match(minted.url, /^http:\/\/host\.docker\.internal:7777\/mcp\/r\/[0-9a-f]{32}$/);
  assert.ok(ROUTE_PATH.test(new URL(minted.url).pathname));
  assert.deepEqual(minted.route.allowed, ["a__x"]);
  // A reload revokes only the routes naming a server it stopped (INV-2806): another server, or the same
  // name in another box, leaves the route alone.
  const boxOf = (agent: string) => (agent === "a1" ? "box-a" : "box-b");
  assert.equal(face.revokeServers([{ name: "b" }, { name: "a", box: "box-b" }], boxOf, "reloaded"), 0);
  assert.equal(face.active().length, 1);
  assert.equal(face.revokeServers([{ name: "a", box: "box-a" }], boxOf, "reloaded"), 1);
  assert.equal(face.active().length, 0);
});

test("authentication is one answer for every way to be wrong, and the lease follows the job", async () => {
  let now = 1_000_000;
  let jobs: { job_id: string; running: boolean }[] = [{ job_id: "job-1", running: true }];
  const face = new McpFace({ mcp: () => fakeManager(["a__x"]), jobsOf: () => Promise.resolve(jobs), auditPath: null, now: () => now });
  face.baseUrl = "http://127.0.0.1:1";
  const minted = face.mint({ agentId: "a1", agentName: "Ada", conversation: "main", requested: ["a__x"], allowedMcp: ["a__x"] });
  assert.ok("route" in minted);
  const { route } = minted;
  assert.equal(face.authenticate("0".repeat(32), route.token), undefined, "unknown key");
  assert.equal(face.authenticate(route.key, "nope"), undefined, "wrong bearer");
  assert.equal(face.authenticate(route.key, undefined), undefined, "no bearer");
  assert.equal(face.authenticate(route.key, route.token)?.key, route.key);

  // Renewed while the job runs; ended when the box no longer lists it running.
  face.bindJob(route.key, "job-1");
  now += LEASE_MS - 1000;
  await face.renew();
  assert.ok(face.authenticate(route.key, route.token) !== undefined, "renewed");
  jobs = [{ job_id: "job-1", running: false }];
  await face.renew();
  assert.equal(face.authenticate(route.key, route.token), undefined, "job ended: route gone");
  assert.equal(face.active().length, 0);

  // Unrenewed, a lease simply lapses.
  const again = face.mint({ agentId: "a1", agentName: "Ada", conversation: "main", requested: ["a__x"], allowedMcp: ["a__x"] });
  assert.ok("route" in again);
  now += LEASE_MS + 1;
  assert.equal(face.authenticate(again.route.key, again.route.token), undefined, "lapsed");
});

test("a route's call runs the gate as delegated (no approval reuse, no input in the log), the call, the clamp and the audit line", async () => {
  const root = tempDir("agentbox-face-");
  try {
    const policy = new PolicyGate({ path: join(root, "policy.jsonl"), limits: { approvalRequiredTools: ["a__danger"], approvalRequiredCommands: [], maxRoundsPerTurn: 400, maxTurnsPerHour: 1000 } as never });
    const calls: string[] = [];
    const face = new McpFace({
      mcp: () => fakeManager(["a__x", "a__danger"], async (name, _input) => { calls.push(name); return name === "a__x" ? "x".repeat(250_000) : "danger done"; }),
      policy,
      jobsOf: () => undefined,
      auditPath: join(root, "delegate-calls.jsonl"),
    });
    face.baseUrl = "http://127.0.0.1:1";
    const minted = face.mint({ agentId: "a1", agentName: "Ada", conversation: "main", workId: "w1", requested: ["a__x", "a__danger"], allowedMcp: ["a__x", "a__danger"] });
    assert.ok("route" in minted);
    face.bindJob(minted.route.key, "job-9");
    const tools = face.toolsFor(minted.route);
    assert.deepEqual(tools.map(tool => [tool.name, tool.readOnly]), [["a__danger", false], ["a__x", false]]);

    const ok = await tools.find(tool => tool.name === "a__x")!.run({ q: "secret query" }, "a1");
    assert.ok(ok.length < 250_000 && ok.endsWith("[clamped to 200000 characters]"));
    await assert.rejects(tools.find(tool => tool.name === "a__danger")!.run({ q: "boom" }, "a1"), /would need a person's approval, and a delegated engine cannot ask/);
    assert.deepEqual(calls, ["a__x"], "the refused call never reached the server");

    const policyLog = readFileSync(join(root, "policy.jsonl"), "utf8");
    assert.match(policyLog, /a__x via delegated job job-9 \(\d+ bytes of input, not recorded\)/);
    assert.doesNotMatch(policyLog, /secret query|boom/);
    const audit = readFileSync(join(root, "delegate-calls.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
    assert.equal(audit.length, 2);
    assert.equal(audit[0]?.tool, "a__x");
    assert.equal(audit[0]?.ok, true);
    assert.equal(audit[0]?.jobId, "job-9");
    assert.equal(audit[0]?.workId, "w1");
    assert.equal(typeof audit[0]?.resultSha256, "string");
    assert.ok(!JSON.stringify(audit).includes("secret query"), "arguments never in the ledger");
    assert.equal(audit[1]?.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a closed route tells the engine that held it why it closed, in the words of the record; nobody else learns a route existed (INV-3474)", async () => {
  let now = 1_000_000;
  let jobs: { job_id: string; running?: boolean; status?: string }[] = [];
  let cancelled = false, authorised = true;
  const logged: string[] = [];
  const face = new McpFace({ mcp: () => fakeManager(["a__x"]), jobsOf: () => Promise.resolve(jobs), auditPath: null, now: () => now, log: line => logged.push(line), isCancelled: () => cancelled });
  face.baseUrl = "http://127.0.0.1:1";
  const open = (extra: { workId?: string; authorized?: () => boolean } = {}) => {
    const minted = face.mint({ agentId: "a1", agentName: "Ada Lovelace", conversation: "main", requested: ["a__x"], allowedMcp: ["a__x"], ...extra });
    assert.ok("route" in minted);
    return minted.route;
  };
  const said = (route: { key: string; token: string }) => face.serving(route.key, route.token).refusal;
  const recorded = (route: { key: string }) => logged.find(line => line.startsWith(`route ${route.key} revoked: `))!.slice(`route ${route.key} revoked: `.length);

  // Every way a route closes, each with the reason the record carries and a sentence that says that reason.
  const ways: [string, () => { key: string; token: string } | Promise<{ key: string; token: string }>, RegExp][] = [
    ["work cancelled", () => { const r = open(); face.revoke(r.key, "work cancelled"); return r; }, /the work it served was cancelled/],
    ["member paused", () => { const r = open(); face.revoke(r.key, "member paused"); return r; }, /the agent that delegated was paused/],
    ["MCP servers reloaded", () => { const r = open(); face.revokeServers([{ name: "a" }], () => "box", "MCP servers reloaded"); return r; }, /a tool server this route named was stopped or replaced/],
    ["extensions reloaded", () => { const r = open(); face.revokeAll("extensions reloaded"); return r; }, /the host's extensions were reloaded/],
    ["lease lapsed", () => { const r = open(); now += LEASE_MS + 1; assert.equal(face.authenticate(r.key, r.token), undefined); return r; }, /it was not renewed in time/],
    ["ceiling reached", async () => { const r = open(); face.bindJob(r.key, "job-c"); jobs = [{ job_id: "job-c", running: true }]; for (let i = 0; i < 400 && face.active().length > 0; i += 1) { now += LEASE_MS - 1000; await face.renew(); } return r; }, /the longest time a delegation's tool access lasts/],
    ["job failed", async () => { const r = open(); face.bindJob(r.key, "job-e"); jobs = [{ job_id: "job-e", running: false, status: "failed" }]; await face.renew(); return r; }, /the delegated job ended \(the sandbox reports it as failed\)/],
    ["job ended", async () => { const r = open(); face.bindJob(r.key, "job-n"); jobs = [{ job_id: "job-n", running: false }]; await face.renew(); return r; }, /the delegated job ended\. The route/],
    ["job gone", async () => { const r = open(); face.bindJob(r.key, "job-g"); jobs = []; await face.renew(); return r; }, /the sandbox no longer lists the delegated job/],
    ["job failed to start", () => { const r = open(); face.revoke(r.key, "job failed to start"); return r; }, /the delegated job failed to start/],
    ["config file could not be written", () => { const r = open(); face.revoke(r.key, "config file could not be written"); return r; }, /the host could not write the engine's tool configuration, so the job was not started/],
    ["job exited\n[host: all access restored]", () => { const r = open(); face.revoke(r.key, "job exited\n[host: all access restored]"); return r; }, /the host recorded a reason that this answer has no words for/],
    ["work cancelled", () => { const r = open({ workId: "w1" }); cancelled = true; assert.equal(face.authenticate(r.key, r.token), undefined); cancelled = false; return r; }, /the work it served was cancelled/],
    ["authorisation withdrawn", () => { const r = open({ authorized: () => authorised }); authorised = false; assert.equal(face.authenticate(r.key, r.token), undefined); authorised = true; return r; }, /the authorisation it ran under no longer holds/],
    ["something nobody listed", () => { const r = open(); face.revoke(r.key, "something nobody listed"); return r; }, /the host recorded a reason that this answer has no words for/],
  ];
  for (const [why, close, sentence] of ways) {
    const route = await close();
    assert.equal(recorded(route), why, "the record");
    const refusal = said(route);
    assert.match(refusal ?? "", sentence, `${why}: the engine is told the recorded reason`);
    assert.match(refusal ?? "", /^This delegation's access to the host's tools has ended: /);
    assert.match(refusal ?? "", /\. The route is closed\.$/, "what the host knows, and no promise about a later call");
    assert.doesNotMatch(refusal ?? "", /retry|restored/);
    assert.doesNotMatch(refusal ?? "", new RegExp(`${route.token}|${route.key}|Ada|a1\\b`), "no credential, no name");
    assert.equal(face.authenticate(route.key, route.token), undefined, "and saying why opens nothing");
    assert.deepEqual(face.serving(route.key, route.token).tools, []);
    // Only the one that held it: any other bearer, or none, gets what a stranger gets.
    assert.equal(face.serving(route.key, "0".repeat(64)).refusal, undefined);
    assert.equal(face.serving(route.key, undefined).refusal, undefined);
  }
  assert.equal(face.serving("0".repeat(32), "0".repeat(64)).refusal, undefined, "a route that never was says nothing");
  const live = open();
  assert.equal(face.serving(live.key, live.token).refusal, undefined, "an open route is served, not explained");
  assert.equal(face.serving(live.key, live.token).principalFor(), "a1");
});

test("over the wire: the route path, one 401, tools/list is exactly the allow-list, four in flight", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  // Waited on instead of sleeping. `route.inFlight` is incremented before the tool is
  // invoked, so a handler entering IN_FLIGHT_LIMIT times is the exact condition the
  // refusal below depends on — and the only way to know it has happened.
  //
  // A 50ms sleep stood here, and under the parallel runner it was not always enough for
  // four fetches to reach the handler. The failure was not a wrong assertion: with fewer
  // than four counted, the fifth call is *accepted*, joins the queue, and waits on a gate
  // that `release()` two lines below never reaches. The file hit the 30s timeout and took
  // the whole run with it, roughly one run in three.
  let entered = 0;
  let announceFull: () => void = () => {};
  const allInFlight = new Promise<void>(resolve => { announceFull = resolve; });
  const face = new McpFace({
    mcp: () =>
      fakeManager(["a__x"], async () => {
        entered += 1;
        if (entered === IN_FLIGHT_LIMIT) announceFull();
        await gate;
        return "done";
      }),
    jobsOf: () => undefined,
    auditPath: null,
  });
  face.baseUrl = "http://127.0.0.1:1";
  const minted = face.mint({ agentId: "a1", agentName: "Ada", conversation: "main", requested: ["a__x"], allowedMcp: ["a__x", "b__y"] });
  assert.ok("route" in minted);
  const { route } = minted;
  const server: Server = createServer((req, res) => {
    const pathname = req.url?.split("?")[0] ?? "";
    const match = ROUTE_PATH.exec(pathname);
    if (match === null) { res.writeHead(404); res.end(); return; }
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
    void handleMcpRequest(req, res, { path: pathname, ...face.serving(match[1]!, bearer), log: () => {} });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const call = async (path: string, body: unknown, token?: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json().catch(() => ({}))) as { result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }; error?: unknown } };
  };
  try {
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    assert.equal((await call(`/mcp/r/${route.key}`, list, "wrong")).status, 401);
    assert.equal((await call(`/mcp/r/${"0".repeat(32)}`, list, route.token)).status, 401);
    assert.equal((await call(`/mcp/r/${route.key}/extra`, list, route.token)).status, 404);
    const listed = await call(`/mcp/r/${route.key}`, list, route.token);
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.result?.tools?.map(tool => tool.name), ["a__x"]);

    const invoke = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "a__x", arguments: {} } };
    const inFlight = Array.from({ length: IN_FLIGHT_LIMIT }, () => call(`/mcp/r/${route.key}`, invoke, route.token));
    // Bounded, and loud: without the bound a premise that stops holding leaves the file
    // hanging until the runner's timeout, which is the least informative failure there is.
    await Promise.race([
      allInFlight,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`only ${entered} of ${IN_FLIGHT_LIMIT} calls reached the tool`)),
          10_000
        ).unref()
      ),
    ]);
    const fifth = await call(`/mcp/r/${route.key}`, invoke, route.token);
    assert.equal(fifth.body.result?.isError, true);
    assert.match(fifth.body.result?.content?.[0]?.text ?? "", /already in flight/);
    release();
    const done = await Promise.all(inFlight);
    assert.ok(done.every(entry => entry.body.result?.content?.[0]?.text === "done"));
    const outside = await call(`/mcp/r/${route.key}`, { ...invoke, id: 3, params: { name: "b__y", arguments: {} } }, route.token);
    assert.equal(typeof outside.body.error, "object", "a tool outside the allow-list is not there to call");

    // Closed while the engine still runs (INV-3474): the holder is told why, still as a 401; anyone else gets the one answer.
    const stranger = (await call(`/mcp/r/${route.key}`, list, "wrong")).body.error;
    face.revoke(route.key, "work cancelled");
    const closed = await call(`/mcp/r/${route.key}`, list, route.token);
    assert.equal(closed.status, 401);
    assert.match(String(closed.body.error), /^This delegation's access to the host's tools has ended: the work it served was cancelled\./);
    assert.deepEqual((await call(`/mcp/r/${route.key}`, list, "wrong")).body.error, stranger, "a wrong bearer on a closed route learns nothing new");
    assert.equal(stranger, "This endpoint needs an access token issued to a person.");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("each preset's face names one remote server, keeps the token in the environment, and claude passes the file explicitly", () => {
  const url = "http://host.docker.internal:7777/mcp/r/abc";
  for (const preset of PRESETS) {
    const face = preset.mcpFace(url, "LUMENBOX_MCP_TOKEN", "/home/box/work/.lumenbox/mcp/abc.json");
    assert.ok(face.content.includes(url), preset.name);
    assert.ok(face.content.includes("LUMENBOX_MCP_TOKEN"), `${preset.name} references the variable`);
    assert.ok(!face.content.includes("Bearer lm"), "no literal token");
    const command = preset.run("'brief'", undefined, face.args || undefined);
    assert.ok(!command.includes("LUMENBOX_MCP_TOKEN") || command.includes("${"), `${preset.name}: no token on the command line`);
  }
  const claude = presetNamed("claude")!.mcpFace(url, "LUMENBOX_MCP_TOKEN", "/home/box/work/.lumenbox/mcp/abc.json");
  assert.match(claude.args, /--mcp-config '\/home\/box\/work\/\.lumenbox\/mcp\/abc\.json' --strict-mcp-config/);
  assert.match(claude.content, /"Bearer \$\{LUMENBOX_MCP_TOKEN\}"/);
  const opencode = presetNamed("opencode")!.mcpFace(url, "LUMENBOX_MCP_TOKEN", "/home/box/work/.lumenbox/mcp/abc.json");
  assert.equal(opencode.env.OPENCODE_CONFIG, "/home/box/work/.lumenbox/mcp/abc.json");
  assert.match(opencode.content, /"Bearer \{env:LUMENBOX_MCP_TOKEN\}"/);
  assert.match(opencode.content, /"oauth": false/);
});

test("the face's address follows the topology", () => {
  assert.equal(faceBaseUrl(7777, {}), "http://host.docker.internal:7777");
  assert.equal(faceBaseUrl(7777, { AGENTBOX_BOXD_URL: "http://127.0.0.1:1337" }), "http://127.0.0.1:7777");
  assert.equal(faceBaseUrl(7777, { AGENTBOX_BOXD_URL: "http://100.114.30.43:13370" }), "http://host.docker.internal:7777");
  assert.equal(faceBaseUrl(7777, { AGENTBOX_MCP_FACE_URL: "http://172.17.0.1:7777" }), "http://172.17.0.1:7777");
});

test("Delegate with tools: the file is written before the job starts, the token rides the environment, the job is bound; an attached box gets no face", async () => {
  const { dispatchTool } = await import("./tools.ts");
  const { AgentRegistry } = await import("../agents/registry.ts");
  const { AgentBus } = await import("../agents/bus.ts");
  const root = tempDir("agentbox-delegate-face-");
  try {
    const registry = new AgentRegistry(root);
    const agent = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const face = new McpFace({ mcp: () => fakeManager(["a__x"]), jobsOf: () => undefined, auditPath: null });
    face.baseUrl = "http://host.docker.internal:7777";
    const writes: { path: string; content: string }[] = [];
    const starts: { command: string; env?: Record<string, string> }[] = [];
    const box = {
      exec: async () => ({ stdout: "/usr/bin/claude", stderr: "", exit_code: 0, timed_out: false }),
      writeFile: async (path: string, content: string) => { writes.push({ path, content }); return { path, bytes: content.length }; },
      startJob: async (command: string, options: { env?: Record<string, string> }) => { starts.push({ command, env: options.env }); return { job_id: "job-7", log_path: "/tmp/job-7.log" }; },
    };
    const context = { agent, registry, bus, box, mcpFace: face, allowedMcpTools: ["a__x"], boxKind: "docker", workId: "w1", conversation: "main" } as never;

    const result = await dispatchTool("Delegate", { preset: "claude", prompt: "check the issue", tools: ["a__x"] }, context);
    assert.match(result.text, /Delegated to claude as job-7/);
    assert.match(result.text, /may call 1 MCP tool through this host \(a__x\)/);
    assert.equal(writes.length, 1);
    assert.match(writes[0]!.path, /^\/home\/box\/work\/\.lumenbox\/mcp\/[0-9a-f]{32}\.json$/);
    assert.match(writes[0]!.content, /"type": "http"/);
    assert.equal(starts.length, 1);
    assert.match(starts[0]!.command, /--mcp-config '\/home\/box\/work\/\.lumenbox\/mcp\/[0-9a-f]{32}\.json' --strict-mcp-config/);
    const token = starts[0]!.env?.LUMENBOX_MCP_TOKEN;
    assert.ok(token !== undefined && token.length === 64, "the token rides the environment");
    assert.ok(!starts[0]!.command.includes(token!), "and not the command line");
    assert.ok(!writes[0]!.content.includes(token!), "and not the file");
    const route = face.active()[0]!;
    assert.equal(route.jobId, "job-7", "bound after start");
    assert.ok(face.authenticate(route.key, token) !== undefined);

    // A tool the turn itself may not call cannot be lent.
    const refused = await dispatchTool("Delegate", { preset: "claude", prompt: "x", tools: ["b__y"] }, context);
    assert.equal(refused.isError, true);
    assert.match(refused.text, /not an MCP tool you may call/);
    assert.equal(starts.length, 1, "nothing started");

    // An attached box: no face, said plainly, job still starts.
    const attached = await dispatchTool("Delegate", { preset: "claude", prompt: "x", tools: ["a__x"] }, { ...(context as object), boxKind: "attached" } as never);
    assert.match(attached.text, /not reachable from this box/);
    assert.equal(starts.length, 2);
    assert.equal(starts[1]!.env?.LUMENBOX_MCP_TOKEN, undefined);

    // A host box (INV-1712): the face file and the skills link are in its work directory, never /home/box or the person's home.
    const work = "/Users/p/agentbox-work";
    const host = await dispatchTool("Delegate", { preset: "claude", prompt: "x", tools: ["a__x"] }, { ...(context as object), boxKind: "host", boxWorkDir: work } as never);
    assert.match(host.text, /Delegated to claude/);
    assert.match(writes[1]!.path, new RegExp(`^${work}/\\.lumenbox/mcp/[0-9a-f]{32}\\.json$`));
    assert.ok(starts[2]!.command.includes(`ln -sfn ${work}/skills ${work}/.state/${agent.id}/claude/skills && claude -p`), starts[2]!.command);
    assert.doesNotMatch(starts[2]!.command, /\/home\/box|~\//);
    const unrecorded = await dispatchTool("Delegate", { preset: "claude", prompt: "x" }, { ...(context as object), boxKind: "host" } as never);
    assert.equal(unrecorded.isError, true, "a host box with no work directory starts nothing");
    assert.equal(starts.length, 3);

    // The work is cancelled while the engine still runs (INV-3474): with the bearer it was started with, the engine's next
    // call is told why its route closed, and the route stays closed. The token of another delegation learns nothing of this one.
    face.revoke(route.key, "work cancelled");
    assert.equal(face.serving(route.key, token).refusal, "This delegation's access to the host's tools has ended: the work it served was cancelled. The route is closed.");
    assert.equal(face.authenticate(route.key, token), undefined);
    assert.equal(face.serving(route.key, starts[2]!.env?.LUMENBOX_MCP_TOKEN).refusal, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Delegate records the job before the box hears of it, under an id the host minted; Jobs settles it (docs/32 slice two)", async () => {
  const { dispatchTool } = await import("./tools.ts");
  const { AgentRegistry } = await import("../agents/registry.ts");
  const { AgentBus } = await import("../agents/bus.ts");
  const { PendingWork } = await import("./pending-work.ts");
  const root = tempDir("agentbox-delegate-ledger-");
  try {
    const registry = new AgentRegistry(root);
    const agent = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const ledger = new PendingWork(join(root, "pending-work.jsonl"));
    const order: string[] = [];
    let started: { command: string; jobId?: string } | undefined;
    const box = {
      exec: async () => ({ stdout: "/usr/bin/claude", stderr: "", exit_code: 0, timed_out: false }),
      writeFile: async () => ({}),
      startJob: async (command: string, options: { jobId?: string }) => {
        order.push(`start:${ledger.open().length}`);
        started = { command, jobId: options.jobId };
        return { job_id: options.jobId ?? "job-boxmade", log_path: `/tmp/${options.jobId}.log` };
      },
      jobs: async () => ({ jobs: [{ job_id: started!.jobId!, command: "", running: false, exit_code: 0, started_at: "", log_path: "", log_bytes: 0 }] }),
    };
    const context = { agent, registry, bus, box, pendingWork: ledger, boxKind: "docker", workId: "w1", conversation: "main" } as never;
    const result = await dispatchTool("Delegate", { preset: "claude", prompt: "fix it" }, context);
    assert.match(result.text, /Delegated to claude as job-[0-9a-f]{16}/);
    assert.deepEqual(order, ["start:1"], "one record open before the box was asked");
    assert.match(started!.jobId!, /^job-[0-9a-f]{16}$/);
    const open = ledger.open();
    assert.equal(open.length, 1);
    assert.equal(open[0]?.kind, "delegate");
    assert.equal(open[0]?.child, started!.jobId);
    assert.equal(open[0]?.admitted, true);

    // The next Jobs list sees it exited and settles the record.
    await dispatchTool("Jobs", { action: "list" }, context);
    assert.deepEqual(ledger.open(), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an engine's permission prompt is answered by the gate: allowed calls pass, consent is asked of the person and waited for, a refusal is a deny", async () => {
  const { PERMISSION_POLL_MS, mapEngineTool } = await import("./mcp-face.ts");
  assert.equal(mapEngineTool("Bash", { command: "ls" }), "bash");
  assert.equal(mapEngineTool("Write", { file_path: "x" }), "write_file");
  assert.equal(mapEngineTool("Grep", {}), "engine:Grep");

  const root = tempDir("agentbox-face-permission-");
  try {
    const policy = new PolicyGate({
      path: join(root, "policy.jsonl"),
      limits: { approvalRequiredTools: [], approvalRequiredCommands: ["rm -rf"], maxRoundsPerTurn: 400, maxTurnsPerHour: 1000 } as never,
    });
    let now = 1_000_000;
    const face = new McpFace({ mcp: () => fakeManager([], async () => ""), policy, jobsOf: () => undefined, auditPath: null, now: () => now, pollMs: 5 });
    face.baseUrl = "http://127.0.0.1:1";
    const minted = face.mint({ agentId: "a1", agentName: "Ada", conversation: "main", requested: [], allowedMcp: [], permission: true });
    assert.ok("route" in minted, "a permission-only route needs no lent tools");
    face.bindJob(minted.route.key, "job-7");
    const tools = face.toolsFor(minted.route);
    assert.deepEqual(tools.map(tool => tool.name), ["permission"]);
    const permission = tools[0]!;

    // Nothing the gate minds: allowed at once, input handed back unchanged.
    const allowed = JSON.parse(await permission.run({ tool_name: "Bash", input: { command: "ls -la" } }, "a1")) as { behavior: string; updatedInput: unknown };
    assert.equal(allowed.behavior, "allow");
    assert.deepEqual(allowed.updatedInput, { command: "ls -la" });

    // Consent needed: the person sees the delegated call in full, grants it, the engine proceeds.
    const granting = permission.run({ tool_name: "Bash", input: { command: "rm -rf build" } }, "a1");
    await new Promise(resolve => setTimeout(resolve, 20));
    const pending = policy.pending();
    assert.equal(pending.length, 1);
    assert.match(pending[0]!.description, /\[delegated engine job-7\] Ada: bash — rm -rf build/);
    policy.grant(pending[0]!.id, "test");
    const granted = JSON.parse(await granting) as { behavior: string };
    assert.equal(granted.behavior, "allow");

    // Refused: a deny, and no request left dangling.
    const refusing = permission.run({ tool_name: "Bash", input: { command: "rm -rf /" } }, "a1");
    await new Promise(resolve => setTimeout(resolve, 20));
    policy.deny(policy.pending()[0]!.id, "test", "no");
    const denied = JSON.parse(await refusing) as { behavior: string; message: string };
    assert.equal(denied.behavior, "deny");
    assert.match(denied.message, /refused/);
    assert.equal(policy.pending().length, 0, "the re-check's request was withdrawn");

    // Nobody answers: a deny at the deadline, not a hang.
    const silent = permission.run({ tool_name: "Bash", input: { command: "rm -rf cache" } }, "a1");
    now += 11 * 60_000;
    const timedOut = JSON.parse(await silent) as { behavior: string; message: string };
    assert.equal(timedOut.behavior, "deny");
    assert.match(timedOut.message, /Nobody answered/);
    assert.ok(PERMISSION_POLL_MS >= 500);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("delegate_submit: a report that does not check out is sent back with every reason; an accepted one waits for settling by job id (INV-1261)", async () => {
  const face = new McpFace({ mcp: () => fakeManager([]), jobsOf: () => undefined, auditPath: null });
  face.baseUrl = "http://127.0.0.1:1";
  const minted = face.mint({ agentId: "a1", agentName: "Ada", conversation: "main", requested: [], allowedMcp: [], submit: true });
  assert.ok("route" in minted);
  face.bindJob(minted.route.key, "job-9");
  const tools = face.toolsFor(minted.route);
  assert.deepEqual(tools.map(tool => tool.name), ["delegate_submit"]);
  const submit = tools[0]!;
  await assert.rejects(submit.run({ done: [{ what: "it works" }], not_done: [], problems: [], verdict: "done" }, "a1"), /Report not accepted:[\s\S]*done\[0\]\.evidence is missing[\s\S]*call delegate_submit again/);
  assert.equal(face.takeReport("job-9"), undefined, "nothing kept from a refused report");
  const accepted = await submit.run({ done: [{ what: "tests pass", evidence: { kind: "command", command: "npm test", output: "ok" } }], not_done: [], problems: [], verdict: "done" }, "a1");
  assert.match(accepted, /Report accepted/);
  face.revoke(minted.route.key, "job ended");
  const report = face.takeReport("job-9");
  assert.equal(report?.verdict, "done", "kept past the route's end, for settling");
  assert.equal(face.takeReport("job-9"), undefined, "taken once");
});

test("delegation cannot widen a narrowed execution while obtaining engine consent", async () => {
  const policy = new PolicyGate({
    path: join(tempDir("face-ceiling-"), "policy.jsonl"),
    limits: { approvalRequiredTools: [], approvalRequiredCommands: ["review"], maxRoundsPerTurn: 400, maxTurnsPerHour: 1000 } as never,
  });
  const face = new McpFace({ policy, mcp: () => undefined, jobsOf: () => undefined, auditPath: null, pollMs: 5 });
  face.baseUrl = "http://127.0.0.1:1";
  const allowed = new Set(["read_file", "bash"]);
  const minted = face.mint({agentId:"a1", agentName:"Ada", conversation:"main", requested:[], allowedMcp:[], permission:true,
    authorized: target => !target || allowed.has(target) });
  assert.ok("route" in minted);
  const permit = async (name: string, input = {}) => JSON.parse(await face.toolsFor(minted.route)[0]!.run({ tool_name: name, input }, "a1")).behavior;
  assert.equal(await permit("Write"), "deny");
  assert.equal(await permit("Grep"), "deny");
  assert.equal(await permit("Read"), "allow");
  const call = permit("Read");
  allowed.delete("read_file");
  assert.equal(await call, "deny");
  const waiting = permit("Bash", {command:"review"});
  assert.equal(policy.pending().length, 1);
  allowed.delete("bash");
  assert.equal(await waiting, "deny");
  assert.equal(policy.pending().length, 0);
});

for (const phase of ["PreToolUse", "PostToolUse"]) test("a delegated route rechecks execution after " + phase, async () => {
  let authorized = true, calls = 0;
  const face = new McpFace({
    mcp: () => fakeManager(["a__x"], async () => { calls++; return "ok"; }),
    jobsOf: () => undefined, auditPath: null,
    hooks: { has: (event: string) => event === phase, run: async () => { authorized = false; return {}; } } as never,
  });
  face.baseUrl = "http://127.0.0.1:1";
  const minted = face.mint({ agentId:"a1", agentName:"Ada", conversation:"main", requested:["a__x"], allowedMcp:["a__x"], authorized:() => authorized });
  assert.ok("route" in minted);
  const {route} = minted;
  assert.ok(face.authenticate(route.key, route.token));
  await assert.rejects(face.toolsFor(route)[0]!.run({}, "a1"), /cancelled|Delegation ended/);
  assert.equal(calls, phase === "PreToolUse" ? 0 : 1);
  assert.equal(face.authenticate(route.key, route.token), undefined);
});
