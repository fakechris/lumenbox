/**
 * The model relay: an engine in the box talks to "its" model, and what actually happens is
 * a per-job route on the host that carries the provider's key. The claims: the box's
 * credential is the route token and nothing else; the provider sees the real key and the
 * request as sent; the stream comes back whole; the usage row exists; a wrong token, a
 * lapsed lease or a path off the allow-list is refused.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ModelRelay, RELAY_LEASE_MS, RELAY_PATH } from "./model-relay.ts";
import { toolsAnswered, toolsAsked } from "./relay-tools.ts";
import { UsageLog } from "./usage.ts";
import type { ProviderProfile } from "./provider.ts";

useTempDirCleanup();

const PROFILE: ProviderProfile = {
  label: "Fake Anthropic",
  model: "fake-3",
  maxTokens: 1000,
  vision: false,
  adaptiveThinking: false,
  effort: false,
  promptCaching: false,
  auth: "x-api-key",
  keyEnv: "FAKE_KEY",
};

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ url: string; close: () => void }> {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return { url: `http://127.0.0.1:${address.port}`, close: () => server.close() };
}

function call(url: string, options: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string; headers: IncomingMessage["headers"] }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: options.method ?? "POST", headers: options.headers ?? {} }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(chunk as Buffer));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
    });
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

test("the relay carries the provider's key, streams the answer back, and records the spend", async () => {
  const seenUpstream: { path: string; headers: IncomingMessage["headers"]; body: string }[] = [];
  const upstream = await listen((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk as Buffer));
    req.on("end", () => {
      seenUpstream.push({ path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":120,"cache_read_input_tokens":40}}}\n\n');
      setTimeout(() => {
        res.write('event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":17}}\n\n');
        res.end();
      }, 20);
    });
  });
  const recorded: Record<string, unknown>[] = [];
  let base = `${upstream.url}/anthropic`;
  const relay = new ModelRelay({
    provider: () => ({ ...PROFILE, baseUrl: base }),
    key: () => "sk-real-secret",
    usage: () => ({ record: (entry: Record<string, unknown>) => recorded.push(entry) }) as never,
  });
  const host = await listen((req, res) => {
    const match = RELAY_PATH.exec(req.url ?? "");
    if (match === null) {
      res.writeHead(404).end();
      return;
    }
    const route = relay.authenticate(match[1]!, req.headers);
    if (route === undefined) {
      res.writeHead(401).end();
      return;
    }
    void relay.proxy(req, res, route, match[2] ?? "/");
  });
  try {
    relay.baseUrl = host.url;
    const minted = relay.mint({ agentId: "a1", agentName: "Ada", conversation: "main", workId: "w1", preset: "claude" });
    assert.ok("route" in minted);
    const { route, url } = minted;
    assert.match(url, /\/relay\/[0-9a-f]{32}$/);

    // The engine, speaking Anthropic's wire with the route token where a key would go.
    const answer = await call(`${url}/v1/messages`, {
      headers: { "content-type": "application/json", "x-api-key": route.token, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: "fake-3-large", stream: true, messages: [] }),
    });
    assert.equal(answer.status, 200);
    assert.match(answer.body, /message_start/);
    assert.match(answer.body, /output_tokens":17/);
    assert.equal(answer.headers["content-type"], "text/event-stream");

    // The provider saw its own key, the path under its base URL, and the body as sent.
    assert.equal(seenUpstream.length, 1);
    assert.equal(seenUpstream[0]!.path, "/anthropic/v1/messages");
    assert.equal(seenUpstream[0]!.headers["x-api-key"], "sk-real-secret");
    assert.equal(seenUpstream[0]!.headers.authorization, undefined);
    assert.equal(seenUpstream[0]!.headers["anthropic-version"], "2023-06-01");
    assert.match(seenUpstream[0]!.body, /fake-3-large/);

    // The spend is a row with the agent, the work and the model on it.
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]!.kind, "delegate");
    assert.equal(recorded[0]!.agentId, "a1");
    assert.equal(recorded[0]!.workId, "w1");
    assert.equal(recorded[0]!.model, "fake-3-large");
    assert.equal(recorded[0]!.inputTokens, 120);
    assert.equal(recorded[0]!.outputTokens, 17);
    assert.equal(recorded[0]!.cacheReadTokens, 40);

    // Looking up the models, counting a prompt and reading an answer back are not model calls, whatever the provider answers.
    const auth = { authorization: `Bearer ${route.token}` };
    assert.equal((await call(`${url}/v1/models`, { method: "GET", headers: auth })).status, 200);
    assert.equal((await call(`${url}/v1/responses/r1`, { method: "GET", headers: auth })).status, 200);
    assert.equal((await call(`${url}/v1/messages/count_tokens`, { headers: auth, body: "{}" })).status, 200);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual([recorded.length, route.calls], [1, 1]);

    // Wrong token, and a path the engine has no business with.
    assert.equal((await call(`${url}/v1/messages`, { headers: { "x-api-key": "nope" }, body: "{}" })).status, 401);
    assert.equal((await call(`${url}/v1/admin/keys`, { headers: { authorization: `Bearer ${route.token}` }, body: "{}" })).status, 404);
    // A bearer works too, for engines that send one.
    assert.equal((await call(`${url}/v1/messages`, { headers: { authorization: `Bearer ${route.token}` }, body: "{}" })).status, 200);
    // An address that ends in /v1 (as an OpenAI-protocol one does) is not sent the engine's /v1 a second time (INV-2967).
    base = `${upstream.url}/anthropic/v1`;
    assert.equal((await call(`${url}/v1/messages`, { headers: { authorization: `Bearer ${route.token}` }, body: "{}" })).status, 200);
    assert.equal(seenUpstream.at(-1)!.path, "/anthropic/v1/messages");
  } finally {
    host.close();
    upstream.close();
  }
});

test("a route lapses without traffic and is kept alive by it; the ceiling is absolute", () => {
  let now = 1_000_000;
  const relay = new ModelRelay({ provider: () => PROFILE, key: () => "k", now: () => now });
  relay.baseUrl = "http://host";
  const minted = relay.mint({ agentId: "a", agentName: "A", conversation: "main", preset: "pi" });
  assert.ok("route" in minted);
  const { route } = minted;
  const headers = { authorization: `Bearer ${route.token}` };
  now += RELAY_LEASE_MS - 1;
  assert.ok(relay.authenticate(route.key, headers), "used just inside the lease");
  now += RELAY_LEASE_MS - 1;
  assert.ok(relay.authenticate(route.key, headers), "the use renewed it");
  now += RELAY_LEASE_MS + 1;
  assert.equal(relay.authenticate(route.key, headers), undefined, "idle past the lease");
  assert.equal(relay.active().length, 0, "and gone");

  const again = relay.mint({ agentId: "a", agentName: "A", conversation: "main", preset: "pi" });
  assert.ok("route" in again);
  assert.equal(relay.mint({ agentId: "a", agentName: "A", conversation: "main", preset: "pi" }) !== undefined, true);
  assert.equal(relay.sweep(), 0);
  now += 13 * 60 * 60_000;
  assert.equal(relay.sweep(), 2, "the ceiling ends a route however busy it was");
});

test("no key on the host means no route, said at mint rather than at the engine's first call", () => {
  const relay = new ModelRelay({ provider: () => PROFILE, key: () => undefined });
  relay.baseUrl = "http://host";
  const minted = relay.mint({ agentId: "a", agentName: "A", conversation: "main", preset: "claude" });
  assert.ok("error" in minted);
  assert.match(minted.error, /FAKE_KEY/);
});

test("revoking cancelled work aborts its in-flight model transport and refuses new calls without revoking another route", async()=>{
  const {Readable}=await import("node:stream");let fetches=0,aborted=false,started!:()=>void;
  const ready=new Promise<void>(resolve=>{started=resolve;});
  const relay=new ModelRelay({provider:()=>PROFILE,key:()=>"synthetic-test-key",fetch:(async(_url,init)=>{
    fetches++;started();return new Promise((_resolve,reject)=>{init!.signal!.addEventListener("abort",()=>{aborted=true;reject(new Error("cancelled"));},{once:true});});
  }) as typeof fetch});
  relay.baseUrl="http://127.0.0.1:1";
  const first=relay.mint({agentId:"a",agentName:"A",conversation:"main",workId:"cancel-me",preset:"test"}),second=relay.mint({agentId:"a",agentName:"A",conversation:"other",workId:"keep-me",preset:"test"});
  assert.ok("route" in first && "route" in second);
  const request=()=>Object.assign(Readable.from([Buffer.from('{"messages":[]}')]),{method:"POST",headers:{}}) as IncomingMessage;
  const response=()=>({writeHead:()=>{},end:()=>{}}) as unknown as ServerResponse;
  const running=relay.proxy(request(),response(),first.route,"/v1/messages");await ready;
  relay.revoke(first.route.key,"work cancelled");await running;
  assert.equal(aborted,true);await relay.proxy(request(),response(),first.route,"/v1/messages");assert.equal(fetches,1);
  assert.equal(relay.authenticate(first.route.key,{authorization:`Bearer ${first.route.token}`}),undefined);
  assert.ok(relay.authenticate(second.route.key,{authorization:`Bearer ${second.route.token}`}));
});

test("Pi and OpenCode delegate on the requesting runtime across a global switch and stop on rotation", async () => {
  const { dispatchTool } = await import("./tools.ts");
  const { AgentRegistry } = await import("../agents/registry.ts");
  const { tempDir } = await import("../testing/temp-dir.ts");
  const { rmSync } = await import("node:fs");
  const root = tempDir("relay-selection-");
  const registry = new AgentRegistry(root);
  const agent = registry.create({ name: "Ada" });
  const seen: string[] = [];
  const providers = await Promise.all(["A", "B", "C"].map(id => listen((req, res) => {
    seen.push(id + ":" + (req.headers.authorization ?? req.headers["x-api-key"]));
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"usage":{"prompt_tokens":1,"completion_tokens":2}}');
  })));
  const profiles = providers.map(({ url }, i) => ({ ...PROFILE, baseUrl: url, keyEnv: "test" + i, model: "model" + i }));
  let active = profiles[0]!;
  const { applyCustomModelSlots, customSlotCredential } = await import("../config-custom-models.ts");
  const { providerForCustomSlot } = await import("./provider.ts");
  const slot = { name: "team", model: "vendor/model1", baseUrl: providers[1]!.url, wire: "openai" as const, key: "test1" };
  applyCustomModelSlots({ activityLimit: 400, customModelSlots: [slot] });
  const selected = providerForCustomSlot(slot);
  const relay = new ModelRelay({ provider: () => active, key: p => customSlotCredential(p.keyEnv) ?? p.keyEnv });
  const host = await listen((req, res) => {
    const match = RELAY_PATH.exec(req.url ?? "");
    const route = match && relay.authenticate(match[1]!, req.headers);
    if (!match || !route) return void res.writeHead(401).end();
    void relay.proxy(req, res, route, match[2]!);
  });
  relay.baseUrl = host.url;
  const locations: string[] = [], files: string[] = [], commands: string[] = [];
  const box = {
    exec: async () => ({ stdout: "installed", exit_code: 0 }),
    writeFile: async (_path: string, text: string) => { locations.push(_path); files.push(text); },
    startJob: async (command: string, options: { jobId: string }) => {
      commands.push(command);
      return { job_id: options.jobId, log_path: "/tmp/log" };
    },
  };
  try {
    for (const preset of ["pi", "opencode"]) {
      const result = await dispatchTool("Delegate", { preset, prompt: "check" },
        { agent, registry, box, boxKind: "docker", modelRelay: relay, delegateProvider: selected } as never);
      assert.match(result.text, /Delegated to/);
    }
    assert.equal(commands.length, 2);
    for (const command of commands) assert.ok(command.includes("lumenbox/vendor/model1"));
    assert.equal(files.filter(text => /openai/.test(text) && /model1/.test(text)).length, 2);
    const send = (route: ReturnType<ModelRelay["active"]>[number], model = "vendor/model1") =>
      call(host.url + "/relay/" + route.key + "/v1/chat/completions", {
        headers: { authorization: "Bearer " + route.token }, body: JSON.stringify({ model, messages: [] }),
      });
    const routes = relay.active();
    assert.equal(routes.length, 2);
    for (const route of routes) assert.equal((await send(route)).status, 200);
    active = profiles[2]!;
    for (const route of routes) assert.equal((await send(route)).status, 200);
    assert.equal((await send(routes[0]!, "different")).status, 403);
    applyCustomModelSlots({ activityLimit: 400, customModelSlots: [{ ...slot, key: "rotated" }] });
    for (const route of routes) assert.equal((await send(route)).status, 403);
    assert.deepEqual(seen, Array(4).fill("B:Bearer test1"));
    applyCustomModelSlots({ activityLimit: 400, customModelSlots: [{ ...slot, allowWorkers: true }] });
    const start = (preset: string, workerModel?: string) => dispatchTool("Delegate", { preset, prompt:"check", workerModel },
      { agent, registry, box, boxKind:"docker", modelRelay:relay, delegateProvider: profiles[0], workId:"original" } as never);
    const calls = await Promise.all(["pi","opencode"].flatMap(p => [start(p), start(p,"team")]));
    assert.ok(calls.every(c=>!c.isError));
    assert.equal(new Set(locations).size, 6, "each concurrent job uses a different config");
    assert.equal(commands.filter(c=>c.includes("export XDG_DATA_HOME=") && c.includes("mktemp -d")).length, 3);
    assert.equal(commands.filter(c=>c.includes("export PI_CODING_AGENT_DIR=")).length, 3);
    const concurrent = relay.active();
    assert.equal(concurrent.length, 4);
    for (const route of concurrent) {
      assert.equal(route.workId,"original");
      const i = locations.findIndex(p => p.includes(route.key));
      assert.ok(i >= 0);
      const chosen = files[i]!.includes("vendor/model1");
      assert.equal((await send(route, chosen ? "vendor/model1" : "model0")).status,200);
    }
    assert.deepEqual(seen.slice(4).sort(),["A:test0","A:test0","B:Bearer test1","B:Bearer test1"]);
    applyCustomModelSlots({ activityLimit: 400, customModelSlots: [slot] });
    for (const route of concurrent) {
      const i = locations.findIndex(p => p.includes(route.key));
      if (files[i]!.includes("vendor/model1")) assert.equal((await send(route)).status,403);
      else relay.endJob(route.jobId!);
    }
    assert.equal(seen.length,8);
    assert.ok((await start("pi","team")).isError);
    assert.equal(commands.length,6);
    const proposal = (extra: Record<string, unknown>) => dispatchTool("Delegate",
      { preset: "pi", prompt: "@secret ' --help", mode: "proposal", ...extra },
      { agent, registry, box, boxKind: "attached", modelRelay: relay, delegateProvider: profiles[0] } as never);
    assert.ok((await proposal({})).isError);
    let attached = true;
    relay.managedConnection = (id, client) => attached && id === agent.id && Object.is(client, box);
    for (const option of [{ preset: "opencode" }, { install: true }, { tools: ["x"] }, { cwd: "/tmp" }, { session_id: "old" }])
      assert.ok((await proposal(option)).isError);
    assert.equal(commands.length, 6);
    assert.ok(!(await proposal({})).isError);
    const command = commands.at(-1)!;
    assert.match(command, /printf .*\| pi -p/);
    assert.doesNotMatch(command, /--approve|ln -s|delivery report/);
    for (const flag of ["tools", "skills", "extensions", "context-files", "prompt-templates", "themes", "session"])
      assert.ok(command.includes("--no-" + flag));
    const job = relay.active().at(-1)!;
    assert.ok(job.jobId);
    attached = false;
    assert.equal((await send(job, profiles[0]!.model)).status, 403);
    assert.ok((await proposal({})).isError);
    relay.endJob(job.jobId);
    assert.equal(relay.active().length, 0);
  } finally {
    host.close();
    applyCustomModelSlots();
    for (const endpoint of providers) endpoint.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("worker and reducer bind distinct approved slots, including after restart, without inheriting fallback authority", async () => {
  const { DEFAULT_CONFIG } = await import("../config.ts");
  const { applyCustomModelSlots } = await import("../config-custom-models.ts");
  const { providerForCustomSlot, createClient } = await import("./provider.ts");
  const { childRuntime, routedScope, itemScope, workerFields } = await import("./child-scope.ts");
  const seen: string[] = [];
  const servers = await Promise.all(["A", "B"].map(name => listen((req, res) => {
    seen.push(name + ":" + req.headers.authorization);
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"id":"x","type":"message","role":"assistant","content":[],"usage":{"input_tokens":1,"output_tokens":2}}');
  })));
  const a = { name: "A", baseUrl: servers[0]!.url, model: "lead", key: "keyA", allowWorkers: true };
  const b = { name: "B", baseUrl: servers[1]!.url, model: "worker", key: "keyB", allowWorkers: true };
  const apply = (slot: typeof b) => applyCustomModelSlots({ ...DEFAULT_CONFIG, customModelSlots: [a, slot] });
  try {
    apply(b);
    const provider = providerForCustomSlot(a);
    const primary = { provider, client: createClient(provider) };
    const ctx = { delegateProvider: provider } as import("./tools.ts").ToolContext;
    const scope = routedScope(ctx, {workerModel:"B", summaryModel:"A"}, true).scope!;
    const recovered = JSON.parse(JSON.stringify(scope));
    assert.doesNotMatch(JSON.stringify([scope,workerFields(true)]), /keyB|127\.0\.0\.1/);
    const ask = async (scope: typeof recovered) => {
      const { runtime } = childRuntime(scope, "team", primary, []);
      await runtime.client.messages.create({ model: runtime.provider.model, max_tokens: 4, messages: [{ role: "user", content: "hello" }] });
    };
    await ask(undefined);
    await ask(itemScope(recovered, 0));
    await ask(itemScope(recovered, -1));
    await ask(itemScope(routedScope(ctx, {workerModel:"B"}, true).scope, -1));
    assert.deepEqual(seen, ["A:Bearer keyA", "B:Bearer keyB", "A:Bearer keyA", "A:Bearer keyA"]);
    assert.ok(routedScope(ctx,{workerModel:servers[0]!.url}).isError);
    const active = childRuntime(scope, "team", primary, []).runtime;
    const params = {model:b.model,max_tokens:4,messages:[{role:"user" as const,content:"private"}]};
    apply({...b,key:"rotated"});
    await assert.rejects(async () => active.client.messages.create(params), /credential changed/);
    apply({...b, baseUrl:a.baseUrl});
    await assert.rejects(ask(scope), /destination changed/);
    apply({...b, allowWorkers:false});
    await assert.rejects(async () => active.client.messages.create(params), /not authorized/);
    await assert.rejects(async () => active.client.messages.stream(params), /not authorized/);
    assert.ok(routedScope(ctx,{workerModel:"B"}).isError);
    assert.throws(() => childRuntime(scope, "team", primary, [{ ...primary, provider: providerForCustomSlot(b) }]), /not authorized/);
    assert.equal(seen.length,4);
  } finally {
    applyCustomModelSlots();
    for (const server of servers) server.close();
  }
});

test("a job guard preserves the original managed connection but a reconnect does not", async () => {
  const { BoxClient } = await import("../box/client.ts");
  const { workBox } = await import("./work-executor.ts");
  const config = { baseUrl: "http://managed.example", token: "example" };
  const live = new BoxClient(config);
  const guarded = workBox(live, undefined, "id", "main", {} as never, undefined, (() => true) as never)!;
  assert.notEqual(guarded, live);
  assert.ok(live.connectsTo(config.baseUrl, new Proxy(guarded, {})));
  assert.equal(live.connectsTo("http://other.example", guarded), false);
  assert.equal(new BoxClient(config).connectsTo(config.baseUrl, guarded), false);
});

/** A relay in front of a scripted provider, with the real ledger behind it: what an engine's run leaves on record. */
async function relayed(profile: ProviderProfile, answers: ((body: string) => { status?: number; type?: string; body: string })[]) {
  const dir = tempDir("model-relay-"), usage = new UsageLog(join(dir, "usage.jsonl")), upstreamSaw: string[] = [];
  const upstream = await listen((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk as Buffer));
    req.on("end", () => {
      const sent = Buffer.concat(chunks).toString("utf8"), answer = answers[upstreamSaw.length]!(sent);
      upstreamSaw.push(sent);
      res.writeHead(answer.status ?? 200, { "content-type": answer.type ?? "application/json" });
      // In two writes, so a call takes time and a streamed answer arrives in parts.
      res.write(answer.body.slice(0, answer.body.length >> 1));
      setTimeout(() => res.end(answer.body.slice(answer.body.length >> 1)), 15);
    });
  });
  const relay = new ModelRelay({ provider: () => ({ ...profile, baseUrl: upstream.url }), key: () => "sk-real-secret", usage: () => usage });
  const host = await listen((req, res) => {
    const match = RELAY_PATH.exec(req.url ?? ""), route = match && relay.authenticate(match[1]!, req.headers);
    if (!match || !route) { res.writeHead(401).end(); return; }
    void relay.proxy(req, res, route, match[2] ?? "/");
  });
  relay.baseUrl = host.url;
  const minted = relay.mint({ agentId: "a1", agentName: "Ada", conversation: "main", workId: "w1", turnId: "t1", jobId: "job-1", step: "step-1", preset: "pi" });
  assert.ok("route" in minted);
  const ask = (path: string, body: string) => call(`${minted.url}${path}`, { headers: { "content-type": "application/json", authorization: `Bearer ${minted.route.token}` }, body });
  const settled = () => new Promise(resolve => setTimeout(resolve, 30));
  return { usage, upstreamSaw, ask, settled, close: () => { host.close(); upstream.close(); },
    calls: () => usage.calls.read("a1", "main", undefined, undefined, undefined, "job-1").calls,
    onDisk: () => readFileSync(join(dir, "usage.jsonl.calls.jsonl"), "utf8") };
}

test("an engine's run through the relay leaves each model call with its start, its length and how it ended, and the tools between them by id", async () => {
  // The wire is Anthropic's, streamed. The first answer asks for two tools; the engine comes back with both results, one an
  // error; the provider fails that call; the engine asks again and is answered.
  const asks = 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100}}}\n\n' +
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"read","input":{}}}\n\n' +
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"ARGUMENT-TEXT\\"}"}}\n\n' +
    'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_2","name":"bash","input":{}}}\n\n' +
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":20}}\n\n';
  const broke = '{"type":"error","error":{"type":"api_error","message":"overloaded"}}';
  const done = 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":150}}}\n\nevent: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":7}}\n\n';
  const run = await relayed(PROFILE, [() => ({ type: "text/event-stream", body: asks }), () => ({ status: 500, body: broke }), () => ({ type: "text/event-stream", body: done })]);
  try {
    const first = JSON.stringify({ model: "fake-3-large", stream: true, messages: [{ role: "user", content: "go" }] });
    const second = JSON.stringify({ model: "fake-3-large", stream: true, messages: [{ role: "user", content: "go" }, { role: "assistant", content: [] }, { role: "user", content: [
      { type: "tool_result", tool_use_id: "toolu_1", content: "RESULT-TEXT" }, { type: "tool_result", tool_use_id: "toolu_2", is_error: true, content: "RESULT-TEXT" }] }] });
    const answers = [await run.ask("/v1/messages", first)];
    await new Promise(resolve => setTimeout(resolve, 40)); // the tools run
    answers.push(await run.ask("/v1/messages", second), await run.ask("/v1/messages", second));
    await run.settled();

    // Nothing is changed on the way: the provider got the engine's bytes and the engine the provider's.
    assert.deepEqual(run.upstreamSaw, [first, second, second]);
    assert.deepEqual(answers.map(answer => [answer.status, answer.body]), [[200, asks], [500, broke], [200, done]]);

    const calls = run.calls();
    assert.deepEqual(calls.map(one => [one.engine, one.job, one.turnId, one.round, one.result?.status, one.result?.failure, one.result?.input, one.result?.output]),
      [["pi", "job-1", "t1", 1, "completed", undefined, 100, 20], ["pi", "job-1", "t1", 2, "failed", "transient", undefined, undefined], ["pi", "job-1", "t1", 3, "completed", undefined, 150, 7]]);
    assert.ok(calls.every(one => typeof one.at === "number" && one.result!.durationMs >= 10), "each has when it began and how long it took");
    // The tools are the first call's, by the provider's ids; how each went is what the engine's next request said, and the time is a ceiling.
    const tools = calls[0]!.tools!;
    assert.deepEqual(tools.map(tool => [tool.use, tool.name, tool.status, tool.ms]), [["toolu_1", "read", "ok", undefined], ["toolu_2", "bash", "failed", undefined]]);
    assert.ok(tools.every(tool => typeof tool.at === "number" && tool.atMostMs! >= 30 && tool.atMostMs! < 5_000), JSON.stringify(tools));
    assert.deepEqual([calls[1]!.tools, calls[2]!.tools], [undefined, undefined], "results sent again with the history are not results again");

    // Usage counts the two calls that were answered, each named by its call; the one that failed used nothing anybody reported.
    const rows = run.usage.everything().rows;
    assert.deepEqual(rows.map(row => [row.kind, row.inputTokens, row.outputTokens, row.call]), [["delegate", 100, 20, calls[0]!.id], ["delegate", 150, 7, calls[2]!.id]]);
    // No turn's own list has them, and the health sums keep them apart from the turns' calls.
    assert.deepEqual(run.usage.calls.read("a1", "main", "t1").calls, []);
    assert.deepEqual(run.usage.calls.sums().calls.map(sum => [sum.engine, sum.calls, sum.ended]), [["pi", 3, { completed: 2, failed: 1 }]]);
    assert.doesNotMatch(run.onDisk(), /ARGUMENT-TEXT|RESULT-TEXT|"go"/, "names, ids and times only");
  } finally { run.close(); }
});

test("on the Chat Completions wire a tool's call and result are matched by id too, and how it went is not said, so it is not recorded as either", async () => {
  const asks = JSON.stringify({ model: "m", choices: [{ message: { role: "assistant", tool_calls: [{ id: "call_a", type: "function", function: { name: "read", arguments: '{"path":"ARGUMENT-TEXT"}' } }] }, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 } });
  const done = JSON.stringify({ model: "m", choices: [{ message: { role: "assistant", content: "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 60, completion_tokens: 3, total_tokens: 63 } });
  const run = await relayed({ ...PROFILE, wire: "openai", auth: "bearer" }, [() => ({ body: asks }), () => ({ body: done })]);
  try {
    const first = JSON.stringify({ model: "m", messages: [{ role: "user", content: "go" }] });
    const second = JSON.stringify({ model: "m", messages: [{ role: "user", content: "go" }, { role: "assistant", tool_calls: [{ id: "call_a" }] }, { role: "tool", tool_call_id: "call_a", content: "RESULT-TEXT" },
      { role: "tool", tool_call_id: "call_never_asked", content: "RESULT-TEXT" }] });
    const answers = [await run.ask("/chat/completions", first), await run.ask("/chat/completions", second)];
    await run.settled();
    assert.deepEqual([run.upstreamSaw, answers.map(answer => answer.body)], [[first, second], [asks, done]]);
    const calls = run.calls();
    assert.deepEqual(calls.map(one => [one.result?.status, one.result?.input, one.tools?.map(tool => [tool.use, tool.name, tool.status])]),
      [["completed", 50, [["call_a", "read", "unknown"]]], ["completed", 60, undefined]]);
    assert.equal(typeof calls[0]!.tools![0]!.atMostMs, "number");
    assert.doesNotMatch(run.onDisk(), /ARGUMENT-TEXT|RESULT-TEXT|call_never_asked/);
  } finally { run.close(); }
});

test("tool calls are read from each wire's whole and streamed answers, and anything else is no tool call", () => {
  const stream = (...events: unknown[]) => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  assert.deepEqual(toolsAsked(JSON.stringify({ content: [{ type: "text", text: "x" }, { type: "tool_use", id: "u1", name: "read", input: {} }, { type: "server_tool_use", id: "s1", name: "web_search" }] })), [{ use: "u1", name: "read" }]);
  // Chat Completions streams the id and the name once, on the call's first delta; the arguments follow without either.
  assert.deepEqual(toolsAsked(stream({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "bash", arguments: "" } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "{}" } }] } }] })), [{ use: "c1", name: "bash" }]);
  // Responses: an item as it is added, and again whole in the last event.
  assert.deepEqual(toolsAsked(stream({ type: "response.output_item.added", item: { type: "function_call", call_id: "f1", name: "edit" } },
    { type: "response.completed", response: { output: [{ type: "function_call", call_id: "f1", name: "edit" }, { type: "message" }] } })), [{ use: "f1", name: "edit" }]);
  assert.deepEqual([toolsAsked("not an answer"), toolsAsked("{}"), toolsAsked('{"content":[{"type":"tool_use"}]}')], [[], [], []]);
  assert.deepEqual(toolsAnswered({ input: [{ type: "function_call_output", call_id: "f1", output: "x" }, { type: "message" }] }), [{ use: "f1" }]);
  assert.deepEqual([toolsAnswered(undefined), toolsAnswered("text"), toolsAnswered({ messages: "x" })], [[], [], []]);
});
