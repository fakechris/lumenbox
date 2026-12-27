import { neutralBrief } from "../host/testing/brief.ts";
import { toDisplayEntries } from "./transcript.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { AgentRegistry } from "../agents/registry.ts";
import { TaskStore } from "../host/tasks.ts";
import { resolveProvider } from "../host/provider.ts";
import { resetConfigEnvForTests } from "../config.ts";
import { startWebServer } from "./server.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

for (const mode of ["personal", "unowned", "admin-owned"]) test("model readiness and one-message capture: " + mode, async () => {
  const personal = mode === "personal", owned = mode === "admin-owned", allowed = personal || owned;
  const home = tempDir("model-readiness-");
  const vars = ["AGENTBOX_TRUST_GATEWAY_IDENTITY", "HOME", "AGENTBOX_HOME", "ANTHROPIC_CONFIG_DIR", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE",
    "ANTHROPIC_ORGANIZATION_ID", "ANTHROPIC_FEDERATION_RULE_ID", "AGENTBOX_MODEL", "AGENTBOX_BASE_URL"];
  const saved = new Map(vars.map(key => [key, process.env[key]]));
  for (const key of vars) delete process.env[key];
  process.env.HOME = home; process.env.AGENTBOX_HOME = home; process.env.ANTHROPIC_CONFIG_DIR = join(home, "anthropic");
  resetConfigEnvForTests();
  let stop: (() => void) | undefined, base = "";
  const requests: string[] = [];
  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    if (request.stream) requests.push(request.model);
    const content = neutralBrief(request.messages[0]?.content)?.content[0]?.text ?? "Hello from Ada.";
    if (!request.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "fixture", model: "fixture", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ id: "fixture", model: "fixture", choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  try {
    if (personal) writeFileSync(join(home, "principals.json"), JSON.stringify({
      principals: [{ id: "local:owner", name: "Owner", role: "admin", identities: [] }],
      installation: { mode: "single-machine", ownerId: "local:owner" },
    }));
    const registry = new AgentRegistry(join(home, "agents")), agent = registry.create({ name: "Ada" });
    if (owned) {
      process.env.AGENTBOX_TRUST_GATEWAY_IDENTITY = "1";
      writeFileSync(join(home, "principals.json"), JSON.stringify({
        installation: { mode: "organisation" },
        principals: [{ id: "person-a", identities: ["ding:owner"], name: "Owner", role: "admin", homeAgentId: agent.id },
          { id: "person-b", identities: ["ding:other"], name: "Other", role: "admin" }],
      }));
    }
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "fixture", useBox: false,
      provider: resolveProvider("anthropic"), onLog: () => {}, onReady: url => { base = url; } });
    const headers = { authorization: "Bearer fixture", "content-type": "application/json", "accept-language": "en",
      ...(owned ? { "x-agentbox-user": "ding:owner", "x-agentbox-role": "owner" } : {}) };
    const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
    const ready = async () => (await (await fetch(base + "/api/model-readiness?agent=" + agent.id, { headers })).json()).configured;
    assert.equal(await ready(), false);
    assert.equal((await post("/api/prompt", { agent: agent.id, text: "" })).status, 400);
    const refused = await post("/api/prompt", { agent: agent.id, text: "Hello", messageId: "first" });
    assert.equal(refused.status, 409);
    const error = await refused.json();
    assert.equal(error.code, "model-not-configured"); assert.match(error.error, /Settings → Model/);
    const share = await post("/api/templates/share", { agent: agent.id });
    assert.equal(share.status, 409);
    assert.equal((await share.json()).code, "model-not-configured");
    assert.deepEqual(new TaskStore(join(home, "tasks.jsonl")).list(), []);
    assert.deepEqual(registry.readTranscript(agent.id), []);
    const turns = join(home, "turns.jsonl");
    assert.equal(existsSync(turns) ? readFileSync(turns, "utf8") : "", "");
    await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
    const address = model.address() as { port: number };
    const configured = await post("/api/config", { provider: "openai", key: "fixture-not-real", model: "fixture",
      baseUrl: `http://127.0.0.1:${address.port}` });
    assert.equal(configured.status, 200);
    assert.equal(await ready(), true);
    const endpoint = base + "/api/model-readiness?agent=" + agent.id;
    assert.equal((await (await fetch(endpoint, { headers })).json()).capture, allowed);
    if (owned) assert.equal((await (await fetch(endpoint, { headers: { ...headers, "x-agentbox-user": "ding:other" } })).json()).capture, false);
    if (!allowed) assert.equal((await post("/api/prompt", { agent: agent.id, text: "Hello", capture: true })).status, 403);
    assert.equal((await post("/api/prompt", { agent: agent.id, text: "Hello", messageId: "configured", capture: allowed })).status, 202);
    const deadline = Date.now() + 5000;
    while (!registry.readTranscript(agent.id).some(entry =>
      typeof entry === "object" && entry !== null && "text" in entry && entry.text === "Hello from Ada.")) {
      assert.ok(Date.now() < deadline, "configured model replied");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.match(readFileSync(turns, "utf8"), /executionId/);
    const listing = await (await fetch(base + "/api/model-readiness?agent=" + agent.id, { headers })).json();
    const pick = listing.choices.find((row: {model:string}) => row.model === "gpt-4o") ?? listing.choices.at(-1);
    assert.ok(pick);
    const submit = (conversation: string, chatModel?: string) => post("/api/prompt", { agent: agent.id, text: "Next", conversation, chatModel });
    assert.equal((await submit("main", "unlisted")).status, 409);
    assert.equal((await submit("topic", pick.id)).status, 202);
    assert.equal((await submit("main")).status, 202);
    const answers = (conversation: string) => toDisplayEntries(registry.readTranscript(agent.id, conversation), [])
      .flatMap(entry => entry.kind === "text" && entry.role === "assistant" ? [entry.answeredBy] : []);
    const until = Date.now() + 10000;
    while (!answers("topic").length || answers("main").length < 2) {
      assert.ok(Date.now() < until, JSON.stringify({ requests, topic: answers("topic"), main: answers("main") }));
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.deepEqual(answers("topic"), [pick.model]);
    assert.deepEqual(answers("main"), ["fixture", "fixture"]);
    assert.ok(requests.includes(pick.model));
    const calls = async (conversation: string) => {
      const turns = toDisplayEntries(registry.readTranscript(agent.id, conversation), [])
        .flatMap(entry => entry.kind === "text" && entry.role === "assistant" ? [entry.turnId!] : []);
      return Promise.all(turns.map(async (turn, index) => {
        const response = await fetch(base + "/api/transcript?" + new URLSearchParams({ agent: agent.id, conversation, calls: turn }), { headers });
        assert.equal(response.headers.get("Cache-Control"), "no-store");
        const attempts = (await response.json()).calls;
        const brief = attempts.find((row: { purpose?: string }) => row.purpose === "brief");
        if (personal && conversation === "main" && index === 0) assert.equal(brief?.result.status, "completed");
        assert.equal(brief?.capture, undefined);
        return attempts.find((row: { purpose?: string }) => !row.purpose);
      }));
    };
    const seen = await fetch(base + "/api/transcript?" + new URLSearchParams({ agent: agent.id, conversation: "main", context: "1" }), { headers });
    assert.equal(seen.headers.get("Cache-Control"), "no-store");
    const view = await seen.json();
    assert.ok(view.requests.length >= 2 && view.requests.every((row: { total?: number }) => row.total! > 0));
    assert.doesNotMatch(JSON.stringify(view), /Hello|fixture-not-real/);
    const [recorded, ordinary] = await calls("main");
    if (allowed) {
      assert.equal(recorded.capture?.response.text, "Hello from Ada.");
      assert.ok(recorded.capture.assembled && recorded.capture.wire);
    } else assert.equal(recorded.capture, undefined);
    assert.doesNotMatch(JSON.stringify(recorded), /fixture-not-real/);
    assert.equal(ordinary.capture, undefined);
    assert.equal((await calls("topic"))[0].capture, undefined);
    assert.equal((await post("/api/templates/share", { agent: agent.id })).status, 202);
  } finally {
    stop?.(); model.closeAllConnections(); model.close();
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    resetConfigEnvForTests(); rmSync(home, { recursive: true, force: true });
  }
});
