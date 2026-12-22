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
import { countUsage, ModelRelay, RELAY_LEASE_MS, RELAY_PATH } from "./model-relay.ts";
import type { ProviderProfile } from "./provider.ts";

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

test("usage is read off either wire, streamed or not", () => {
  const openai = countUsage(JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 3 } } }));
  assert.deepEqual(openai, { inputTokens: 10, outputTokens: 4, cacheReadTokens: 3, cacheWriteTokens: 0 });
  const stream = countUsage('data: {"choices":[]}\n\ndata: {"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\ndata: [DONE]\n');
  assert.equal(stream.inputTokens, 5);
  assert.equal(stream.outputTokens, 2);
  // A body that named no cache field has unverified cache zeros; one with no usage at all is missing (INV-1260).
  assert.equal(stream.metering, "cache_unknown");
  assert.deepEqual(countUsage("not json"), { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, metering: "missing" });
  const anthropic = countUsage(JSON.stringify({ usage: { input_tokens: 7, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }));
  assert.deepEqual(anthropic, { inputTokens: 7, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 });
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
