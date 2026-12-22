/**
 * Tests for provider resolution and capability gating.
 *
 * The failure these guard against is the one MiniMax demonstrated: a compatible
 * endpoint accepts a request containing a capability it does not implement and
 * returns 200. Nothing surfaces at the HTTP layer, so the guard has to be in how
 * we build the request, and that is worth pinning down.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { describeProvider, effectiveProviderFor, effortConfig, effortForKind, providerNames, resolveProvider, resolveProviderPreset, type ProviderProfile } from "./provider.ts";
import { modelConfigured } from "./model-readiness.ts";
import { buildTools } from "./tools.ts";
import { buildSystemPrompt } from "./prompt.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** Runs `fn` with the given env, restoring whatever was there before. */
function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const CLEAN = {
  AGENTBOX_PROVIDER: undefined,
  AGENTBOX_BASE_URL: undefined,
  AGENTBOX_MODEL: undefined,
  AGENTBOX_MAX_TOKENS: undefined,
  AGENTBOX_VISION: undefined,
  AGENTBOX_CACHING: undefined,
  AGENTBOX_THINKING: undefined,
};

test("model readiness refuses only absent selected auth, preserving profiles and local endpoints", async () => {
  const anthropic = resolveProvider("anthropic"), other = resolveProvider("minimax");
  const absent = async () => null;
  assert.equal(await modelConfigured(anthropic, false, absent), false);
  assert.equal(await modelConfigured(other, false, async () => ({ authentication: {} })), false);
  assert.equal(await modelConfigured(anthropic, false, async () => ({ authentication: { type: "user_oauth" } })), true);
  assert.equal(await modelConfigured(anthropic, false, async () => { throw new Error("unreadable config"); }), true);
  assert.equal(await modelConfigured({ ...other, baseUrl: "http://localhost:1234" }, false, absent), true);
  for (const vars of [
    { ANTHROPIC_API_KEY: "fixture", ANTHROPIC_AUTH_TOKEN: undefined },
    { ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "fixture" },
    { ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "" },
  ]) {
    let ready: Promise<boolean> | undefined;
    withEnv(vars, () => { ready = modelConfigured(anthropic, undefined, absent); });
    assert.equal(await ready, Boolean(vars.ANTHROPIC_API_KEY || vars.ANTHROPIC_AUTH_TOKEN));
  }
});

test("anthropic is the default and has every capability", () => {
  withEnv(CLEAN, () => {
    const profile = resolveProvider();
    assert.equal(profile.label, "Anthropic");
    assert.equal(profile.model, "claude-opus-5");
    assert.equal(profile.vision, true);
    assert.equal(profile.promptCaching, true);
    assert.equal(profile.adaptiveThinking, true);
    assert.equal(profile.auth, "x-api-key");
  });
});

test("minimax defaults to M3, which can see", () => {
  withEnv(CLEAN, () => {
    const profile = resolveProvider("minimax");
    assert.equal(profile.model, "MiniMax-M3");
    assert.match(profile.baseUrl ?? "", /minimaxi\.com\/anthropic$/);
    assert.equal(profile.auth, "bearer", "third-party endpoints want Bearer");
    // Verified live: M3 read a real 1280x800 WebP screenshot back correctly.
    assert.equal(profile.vision, true);
    // Caching markers and adaptive thinking are still not sent. Effort is: omitting it leaves max.
    assert.equal(profile.promptCaching, false);
    assert.equal(profile.adaptiveThinking, false);
    assert.equal(profile.effort, true);
  });
});

test("effort follows the call, and a caller's value replaces the turn default", () => {
  const sending = { effort: true } as ProviderProfile;
  const silent = { effort: false } as ProviderProfile;
  assert.equal(effortForKind("turn"), "medium");
  assert.equal(effortForKind("delegate"), "medium");
  // A profile that names its own turn effort keeps it (INV-1613): Claude's turns were high before the split by kind.
  assert.equal(effortForKind("turn", { turnEffort: "high" }), "high");
  assert.equal(effortForKind("summarize", { turnEffort: "high" }), "low");
  assert.deepEqual(effortConfig({ ...sending, turnEffort: "high" }, "turn"), { output_config: { effort: "high" } });
  for (const kind of ["summarize", "memory", "review", "select", "steward", "handoff", "anomaly", "switch"] as const) {
    assert.equal(effortForKind(kind), "low", kind);
  }
  assert.deepEqual(effortConfig(sending, "turn"), { output_config: { effort: "medium" } });
  assert.deepEqual(effortConfig(sending, "summarize"), { output_config: { effort: "low" } });
  assert.deepEqual(effortConfig(sending, "turn", "xhigh"), { output_config: { effort: "xhigh" } });
  assert.deepEqual(effortConfig(silent, "turn", "max"), {});
});

test("vision follows the model, not the provider", () => {
  withEnv({ ...CLEAN, AGENTBOX_MODEL: "MiniMax-M2" }, () => {
    // M2 accepts images on the same endpoint and silently discards them.
    assert.equal(resolveProvider("minimax").vision, false);
  });

  withEnv({ ...CLEAN, AGENTBOX_MODEL: "MiniMax-M9-future" }, () => {
    // Unknown models are assumed blind: that is the assumption whose failure shows.
    assert.equal(resolveProvider("minimax").vision, false);
  });

  withEnv({ ...CLEAN, AGENTBOX_MODEL: "MiniMax-M9-future", AGENTBOX_VISION: "1" }, () => {
    // An explicit opt-in wins, so a newly-capable model needs no code change.
    assert.equal(resolveProvider("minimax").vision, true);
  });

  withEnv({ ...CLEAN, AGENTBOX_VISION: "0" }, () => {
    assert.equal(resolveProvider("minimax").vision, false, "opt-out also wins");
  });
});

test("a bare base URL selects the custom provider", () => {
  withEnv({ ...CLEAN, AGENTBOX_BASE_URL: "https://example.test/anthropic" }, () => {
    const profile = resolveProvider();
    assert.equal(profile.baseUrl, "https://example.test/anthropic");
    assert.equal(profile.label, "custom");
  });
});

test("custom capabilities default off and are opt-in", () => {
  withEnv({ ...CLEAN, AGENTBOX_BASE_URL: "https://example.test" }, () => {
    const off = resolveProvider("custom");
    // A wrong "yes" fails silently; a wrong "no" only costs a feature.
    assert.equal(off.vision, false);
    assert.equal(off.promptCaching, false);
    assert.equal(off.adaptiveThinking, false);
  });

  withEnv(
    {
      ...CLEAN,
      AGENTBOX_BASE_URL: "https://example.test",
      AGENTBOX_VISION: "1",
      AGENTBOX_CACHING: "true",
    },
    () => {
      const on = resolveProvider("custom");
      assert.equal(on.vision, true);
      assert.equal(on.promptCaching, true);
      assert.equal(on.adaptiveThinking, false, "not opted into");
    }
  );
});

test("AGENTBOX_MODEL overrides a preset's model", () => {
  withEnv({ ...CLEAN, AGENTBOX_MODEL: "MiniMax-M2" }, () => {
    assert.equal(resolveProvider("minimax").model, "MiniMax-M2");
  });
});

test("an unknown provider name is refused, not guessed at", () => {
  withEnv(CLEAN, () => {
    assert.throws(() => resolveProvider("gpt"), /Unknown provider "gpt"/);
  });
});

test("every advertised provider resolves", () => {
  withEnv(CLEAN, () => {
    for (const name of providerNames()) {
      assert.ok(resolveProvider(name).label, `${name} did not resolve`);
    }
  });
});

test("the computer tool is withheld from a model that cannot see", () => {
  const sighted = buildTools(true, true).map(tool => tool.name);
  const blind = buildTools(true, false).map(tool => tool.name);

  assert.ok(sighted.includes("computer"));
  assert.ok(
    !blind.includes("computer"),
    "offering a screen to a blind model invites it to invent one"
  );

  // Everything that does not need sight must survive.
  for (const name of ["bash", "read_file", "write_file", "list_dir", "SendToAgent"]) {
    assert.ok(blind.includes(name), `${name} should not depend on vision`);
  }
});

test("the prompt tells a blind agent it has no screen", () => {
  const root = tempDir("agentbox-provider-");
  try {
    const registry = new AgentRegistry(root);
    const agent = registry.create({ name: "Ada" });
    const context = {
      agent,
      teammates: [agent],
      memory: [],
      resolution: {
        display: { width: 1280, height: 800 },
        api: { width: 1280, height: 800 },
      },
      agentsRoot: root,
      hasBox: true,
    };

    const blind = buildSystemPrompt({ ...context, vision: false });
    assert.match(blind, /do \*\*not\*\* have vision/i);
    assert.match(blind, /Never describe the contents of a screen/);
    assert.doesNotMatch(blind, /Screenshots come to you at/);

    const sighted = buildSystemPrompt({ ...context, vision: true });
    assert.match(sighted, /Screenshots come to you at 1280x800/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("describeProvider surfaces what is missing", () => {
  withEnv(CLEAN, () => {
    // MiniMax caches a repeated prefix on its own (measured 2026-09-01; the usage ledger shows
    // cache reads on every turn), so the header must not say it has none.
    assert.doesNotMatch(describeProvider(resolveProvider("minimax")), /no prompt caching/);
    assert.match(describeProvider(resolveProvider("deepseek")), /no prompt caching/);
    assert.doesNotMatch(describeProvider(resolveProvider("anthropic")), /no /);
  });
});

test("effectiveProviderFor: an agent's override wins; no override reuses the default object", () => {
  const fallback = resolveProvider("anthropic");

  // No override → the very same object, so the caller reuses the default client.
  assert.equal(effectiveProviderFor({}, fallback), fallback, "identity, not a copy");
  assert.equal(effectiveProviderFor({ provider: "", model: "" }, fallback), fallback, "empty is no override");

  // Model-only override keeps the provider, swaps the model, on a fresh object.
  const modelOnly = effectiveProviderFor({ model: "claude-haiku-4-5" }, fallback);
  assert.notEqual(modelOnly, fallback, "a copy, so the default is untouched");
  assert.equal(modelOnly.label, "Anthropic");
  assert.equal(modelOnly.model, "claude-haiku-4-5");
  assert.equal(fallback.model, "claude-opus-5", "the default object was not mutated");

  // Provider override resolves that preset; a model on top applies to it.
  const other = effectiveProviderFor({ provider: "minimax", model: "MiniMax-M2" }, fallback);
  assert.equal(other.label, "MiniMax (China)");
  assert.equal(other.model, "MiniMax-M2");
});

test("an agent's provider override keeps the provider-independent overrides, not the default's model or endpoint (INV-2084)", () => {
  withEnv({ ...CLEAN, AGENTBOX_VISION: "0", AGENTBOX_MAX_TOKENS: "4000", AGENTBOX_KEY_ENV: "RELAY_TOKEN", AGENTBOX_MODEL: "default-model", AGENTBOX_BASE_URL: "https://default.example" }, () => {
    const openai = effectiveProviderFor({ provider: "openai" }, resolveProvider("anthropic"));
    assert.equal(openai.label, "OpenAI");
    assert.equal(openai.vision, false, "AGENTBOX_VISION=0 holds on an override");
    assert.equal(openai.maxTokens, 4000);
    assert.equal(openai.keyEnv, "OPENAI_API_KEY", "the default's credential never goes to another provider's endpoint");
    assert.equal(resolveProvider("anthropic").keyEnv, "RELAY_TOKEN", "the installation's own provider still takes it");
    assert.equal(openai.model, resolveProviderPreset("openai")!.model, "the default's model does not leak (INV-2060)");
    assert.equal(openai.baseUrl, resolveProviderPreset("openai")!.baseUrl, "nor its endpoint");
  });
  withEnv({ ...CLEAN, AGENTBOX_VISION: "1" }, () => {
    assert.equal(effectiveProviderFor({ provider: "deepseek" }, resolveProvider("anthropic")).vision, true, "an opt-in reaches an override too");
  });
});

test("the automatic default uses a credentialed preset, not an unconfigured Anthropic or the wrong MiniMax region", () => {
  const openaiOnly = { ...CLEAN, ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: undefined, OPENAI_API_KEY: "fixture" };
  withEnv(openaiOnly, () => {
    assert.equal(resolveProvider().label, "OpenAI");
    assert.equal(resolveProvider(undefined, "anthropic").label, "Anthropic", "explicit choice still wins");
  });
  withEnv({ ...openaiOnly, MINIMAX_CODE_CN_API_KEY: "fixture" }, () => {
    assert.equal(resolveProvider().label, "MiniMax (China)", "preset order breaks ties");
    assert.notEqual(resolveProvider("minimax-global").keyEnv, resolveProvider().keyEnv);
  });
  withEnv({ ...openaiOnly, ANTHROPIC_AUTH_TOKEN: "fixture" }, () => {
    assert.equal(resolveProvider().label, "Anthropic", "existing default wins when credentialed");
  });
});

test("every client speaks the pinned Messages API version, not the SDK's default (INV-1439)", async () => {
  const { createClient, ANTHROPIC_API_VERSION } = await import("./provider.ts");
  const { createServer } = await import("node:http");
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(String(req.headers["anthropic-version"]));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const base = resolveProvider("minimax");
  const saved = process.env[base.keyEnv];
  try {
    process.env[base.keyEnv] = "test-key";
    const profile = { ...base, baseUrl: `http://127.0.0.1:${port}` };
    await createClient(profile).messages.create({ model: "x", max_tokens: 4, messages: [{ role: "user", content: "hi" }] });
    assert.deepEqual(seen, [ANTHROPIC_API_VERSION]);
    assert.equal(ANTHROPIC_API_VERSION, "2023-06-01");
  } finally {
    if (saved === undefined) delete process.env[base.keyEnv];
    else process.env[base.keyEnv] = saved;
    server.close();
  }
});
test("custom model wire protocol persists in config.json across restarts without AGENTBOX_WIRE (INV-2959)", async () => {
  const { applyConfigEnv, loadConfig, resetConfigEnvForTests, saveConfig } = await import("../config.ts");
  const dir = tempDir("agentbox-wire-persist-");
  const prevHome = process.env.AGENTBOX_HOME;
  const prevWire = process.env.AGENTBOX_WIRE;
  const prevBase = process.env.AGENTBOX_BASE_URL;
  const prevProvider = process.env.AGENTBOX_PROVIDER;
  const prevModel = process.env.AGENTBOX_MODEL;
  try {
    process.env.AGENTBOX_HOME = dir;
    delete process.env.AGENTBOX_WIRE;
    delete process.env.AGENTBOX_BASE_URL;
    delete process.env.AGENTBOX_PROVIDER;
    delete process.env.AGENTBOX_MODEL;
    resetConfigEnvForTests();

    saveConfig({ provider: "custom", baseUrl: "https://relay.example.test/v1", model: "qwen3-coder", wire: "openai" });

    // Simulate a fresh process restart with no shell AGENTBOX_WIRE set.
    delete process.env.AGENTBOX_WIRE;
    delete process.env.AGENTBOX_BASE_URL;
    delete process.env.AGENTBOX_MODEL;
    resetConfigEnvForTests();

    const loaded = loadConfig();
    assert.equal(loaded.wire, "openai");
    applyConfigEnv(loaded);
    const profile = resolveProvider(undefined, loaded.provider);
    assert.equal(profile.wire, "openai", "saved wire protocol survives restart without shell AGENTBOX_WIRE");
    assert.equal(profile.baseUrl, "https://relay.example.test/v1");

    // Switching back to anthropic persists across another restart.
    saveConfig({ wire: "anthropic" });
    delete process.env.AGENTBOX_WIRE;
    resetConfigEnvForTests();
    const reloaded = loadConfig();
    assert.equal(reloaded.wire, "anthropic");
    applyConfigEnv(reloaded);
    assert.equal(resolveProvider(undefined, reloaded.provider).wire, "anthropic");

    // Compatibility fallback: when config has no wire, shell AGENTBOX_WIRE still works.
    saveConfig({ wire: null });
    delete process.env.AGENTBOX_WIRE;
    resetConfigEnvForTests();
    process.env.AGENTBOX_WIRE = "openai";
    const fallback = loadConfig();
    assert.equal(fallback.wire, undefined);
    applyConfigEnv(fallback);
    assert.equal(resolveProvider(undefined, fallback.provider).wire, "openai");
  } finally {
    if (prevHome === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = prevHome;
    if (prevWire === undefined) delete process.env.AGENTBOX_WIRE; else process.env.AGENTBOX_WIRE = prevWire;
    if (prevBase === undefined) delete process.env.AGENTBOX_BASE_URL; else process.env.AGENTBOX_BASE_URL = prevBase;
    if (prevProvider === undefined) delete process.env.AGENTBOX_PROVIDER; else process.env.AGENTBOX_PROVIDER = prevProvider;
    if (prevModel === undefined) delete process.env.AGENTBOX_MODEL; else process.env.AGENTBOX_MODEL = prevModel;
    resetConfigEnvForTests();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The connection test makes the call a turn makes (INV-2963): one streamed tool call whose argument
 * must come back. A wrong wire protocol answers "Reply ok" perfectly well and loses only the
 * streamed argument deltas, so a plain round trip passed while every tool call arrived as `{}`.
 * The endpoint below speaks both protocols; each case decides what its stream carries.
 */
type ProbeStream = "tool" | "tool-without-arguments" | "text";
const sse = (frames: [string, unknown][]) => frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
const MESSAGE_SHELL = { id: "msg_p", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
function anthropicProbeStream(kind: ProbeStream): string {
  const block: [string, unknown][] = kind === "text"
    ? [["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }]]
    : [["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "report_word", input: {} } }],
      // The deltas a mismatched relay drops: the block opens and closes with nothing in between.
      ...(kind === "tool" ? [["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"word\": " } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "\"ok\"}" } }]] as [string, unknown][] : [])];
  return sse([
    ["message_start", { type: "message_start", message: MESSAGE_SHELL }],
    ...block,
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: kind === "text" ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 3 } }],
    ["message_stop", { type: "message_stop" }],
  ]);
}
function openaiProbeStream(kind: ProbeStream): string {
  const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "c1", model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  if (kind === "text") return `${chunk({ content: "ok" }, "stop")}data: [DONE]\n\n`;
  const open = chunk({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "report_word", arguments: "" } }] });
  const args = kind === "tool" ? chunk({ tool_calls: [{ index: 0, function: { arguments: "{\"word\":" } }] }) + chunk({ tool_calls: [{ index: 0, function: { arguments: "\"ok\"}" } }] }) : "";
  return `${open}${args}${chunk({}, "tool_calls")}data: [DONE]\n\n`;
}

async function probeEndpoint(stream: ProbeStream, plainStatus = 200): Promise<{ base: string; requests: { path: string; body: Record<string, unknown> }[]; close: () => Promise<void> }> {
  const { createServer } = await import("node:http");
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}") as Record<string, unknown>;
      requests.push({ path: req.url ?? "", body });
      const openai = req.url?.endsWith("/chat/completions") === true;
      if (plainStatus !== 200) {
        res.writeHead(plainStatus, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid api key" } }));
        return;
      }
      if (body.stream === true) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(openai ? openaiProbeStream(stream) : anthropicProbeStream(stream));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(openai
        ? { id: "c0", object: "chat.completion", model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }
        : { ...MESSAGE_SHELL, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { base, requests, close: () => new Promise(resolve => server.close(() => resolve())) };
}

async function probe(wire: "anthropic" | "openai", stream: ProbeStream, plainStatus = 200, path = "") {
  const { testProvider } = await import("./provider.ts");
  const endpoint = await probeEndpoint(stream, plainStatus);
  const profile: ProviderProfile = { ...resolveProviderPreset("custom")!, model: "m", baseUrl: endpoint.base + path, wire, keyEnv: "AGENTBOX_TEST_PROBE_KEY" };
  try {
    const outcome = await testProvider(profile, "k-probe", { toolCall: true }).then(value => ({ ok: value }), (error: unknown) => ({ error }));
    return { outcome, requests: endpoint.requests };
  } finally {
    await endpoint.close();
  }
}

test("the connection test passes only when a streamed tool call brings its argument back, on either protocol (INV-2963)", async () => {
  for (const wire of ["anthropic", "openai"] as const) {
    const { outcome, requests } = await probe(wire, "tool");
    assert.ok("ok" in outcome, `${wire}: ${String((outcome as { error?: unknown }).error)}`);
    const streamed = requests.find(request => request.body.stream === true);
    assert.ok(streamed, `${wire}: the test streams, as a turn does`);
    const tools = streamed.body.tools as { name?: string; function?: { name: string; parameters: { required: string[] } }; input_schema?: { required: string[] } }[];
    assert.equal(tools.length, 1);
    assert.deepEqual(tools[0]!.input_schema?.required ?? tools[0]!.function?.parameters.required, ["word"], `${wire}: the one tool has a required argument`);
    assert.ok(streamed.body.tool_choice !== undefined, `${wire}: the tool is forced`);
  }
});

test("an address kept from the OpenAI protocol does not send Anthropic requests to /v1/v1/messages; a gateway's own path stays (INV-2967)", async () => {
  for (const [wire, path, expected] of [
    ["anthropic", "/v1", "/v1/messages"], ["anthropic", "/v1/", "/v1/messages"], ["anthropic", "", "/v1/messages"],
    ["anthropic", "/gateway/anthropic", "/gateway/anthropic/v1/messages"], ["openai", "/v1", "/v1/chat/completions"],
  ] as const) {
    const { outcome, requests } = await probe(wire, "tool", 200, path);
    assert.ok("ok" in outcome, `${wire} ${path}: ${String((outcome as { error?: unknown }).error)}`);
    assert.deepEqual([...new Set(requests.map(request => request.path.split("?")[0]))], [expected], `${wire} at ${path || "the origin"}`);
  }
});

test("a stream that drops the tool argument fails the test as a protocol mismatch, in both directions (INV-2963)", async () => {
  const { WireProbeError } = await import("./wire-probe.ts");
  // Saved as Anthropic in front of a relay that really speaks OpenAI, and the other way round.
  for (const wire of ["anthropic", "openai"] as const) {
    const { outcome } = await probe(wire, "tool-without-arguments");
    assert.ok("error" in outcome, `${wire}: an empty {} is not a pass`);
    assert.ok(outcome.error instanceof WireProbeError);
    assert.equal(outcome.error.reason, "wire-mismatch");
  }
});

test("a model that answers in words is told apart from a mismatch, and is not a pass (INV-2963)", async () => {
  const { WireProbeError } = await import("./wire-probe.ts");
  for (const wire of ["anthropic", "openai"] as const) {
    const { outcome } = await probe(wire, "text");
    assert.ok("error" in outcome && outcome.error instanceof WireProbeError, wire);
    assert.equal(outcome.error.reason, "no-tool-call");
  }
});

test("a refused key fails on the plain request with the vendor's words, before any tool call is tried (INV-2963)", async () => {
  const { WireProbeError } = await import("./wire-probe.ts");
  for (const wire of ["anthropic", "openai"] as const) {
    const { outcome, requests } = await probe(wire, "tool", 401);
    assert.ok("error" in outcome && !(outcome.error instanceof WireProbeError), wire);
    assert.match(String((outcome.error as Error).message), /invalid api key/);
    assert.equal(requests.length, 1, `${wire}: one request, the plain one`);
  }
});

test("a preset's connection test stays the one plain request (INV-2963)", async () => {
  const { testProvider } = await import("./provider.ts");
  const endpoint = await probeEndpoint("text");
  try {
    const profile: ProviderProfile = { ...resolveProviderPreset("custom")!, model: "m", baseUrl: endpoint.base, keyEnv: "AGENTBOX_TEST_PROBE_KEY" };
    await testProvider(profile, "k-probe");
    assert.equal(endpoint.requests.length, 1);
  } finally {
    await endpoint.close();
  }
});

test("Go's published window belongs to the exact route and is available before the first call", async () => {
  const { resolveSummaryProvider } = await import("./provider.ts");
  const { policyForModel, noteContextWindow, knownContextWindow } = await import("./compaction.ts");
  withEnv({ ...CLEAN, AGENTBOX_CONTEXT_WINDOW: undefined }, () => {
    const go = resolveProvider("opencode-go");
    assert.equal(go.contextWindow, 1_000_000);
    assert.equal(policyForModel(go).triggerTokens, 650_000);
    const alternate = effectiveProviderFor({ model: "new-model" }, go);
    assert.equal(knownContextWindow(alternate), undefined);
    const custom = { ...alternate, baseUrl: "https://test.invalid", model: go.model };
    noteContextWindow(custom, 12_000);
    assert.equal(knownContextWindow({ ...custom }), 12_000);
    assert.equal(knownContextWindow({ ...custom, label: "other" }), undefined);
    assert.equal(knownContextWindow({ ...custom, baseUrl: "https://another.invalid" }), undefined);
    assert.equal(knownContextWindow(go), 1_000_000);
    assert.equal(knownContextWindow(go.model), undefined);
  });
  withEnv({ ...CLEAN, AGENTBOX_CONTEXT_WINDOW: "120000" }, () => {
    const go = resolveProvider("opencode-go");
    assert.equal(policyForModel(go).triggerTokens, 78_000);
    assert.equal(effectiveProviderFor({ provider: "deepseek" }, go).contextWindow, undefined);
  });
  withEnv({ ...CLEAN, AGENTBOX_CONTEXT_WINDOW: "120000", AGENTBOX_SUMMARY_PROVIDER: "opencode-go", AGENTBOX_SUMMARY_MODEL: undefined }, () => {
    assert.equal(resolveSummaryProvider(resolveProvider("deepseek")).contextWindow, 1_000_000);
  });
  for (const vars of [{ AGENTBOX_BASE_URL: "https://relay.invalid" }, { AGENTBOX_MODEL: "other" }]) {
    withEnv({ ...CLEAN, ...vars, AGENTBOX_CONTEXT_WINDOW: "-1" }, () => {
      assert.equal(policyForModel(resolveProvider("opencode-go")).triggerTokens, 60_000);
    });
  }
});

test("catalog limits follow an exact preset through model changes without changing capabilities", () => {
  withEnv({ ...CLEAN, AGENTBOX_CONTEXT_WINDOW: undefined }, () => {
    const go = resolveProvider("opencode-go");
    assert.equal(go.windowSource, "snapshot");
    assert.equal(go.maxTokens, 32_000);
    assert.equal(go.vision, false);
    assert.equal(effectiveProviderFor({ model: "gemini-4-argon" }, go).contextWindow, 1_048_576);
    assert.equal(effectiveProviderFor({ model: "deepseek-v4-pro" }, resolveProvider("deepseek")).contextWindow, undefined);
    assert.equal(effectiveProviderFor({ model: "deepseek-v4-pro" }, go).contextWindow, 1_000_000);
    assert.equal(resolveProvider("openrouter").contextWindow, 272_000);
  });
  withEnv({ ...CLEAN, AGENTBOX_MODEL: "deepseek-v4.1-flash", AGENTBOX_BASE_URL: "https://relay.invalid" }, () => {
    const relay = resolveProvider("opencode-go");
    assert.equal(effectiveProviderFor({ model: "glm-5.3" }, relay).contextWindow, undefined);
  });
  withEnv({ ...CLEAN, AGENTBOX_MAX_TOKENS: "80000", AGENTBOX_CONTEXT_WINDOW: "90000" }, () => {
    const go = resolveProvider("opencode-go");
    assert.equal(go.windowSource, "configured");
    assert.equal(go.contextWindow, 90_000);
    const small = effectiveProviderFor({ model: "gemini-4-argon" }, go);
    assert.equal(small.maxTokens, 65_536);
    assert.equal(effectiveProviderFor({ model: go.model }, small).maxTokens, 80_000);
  });
});

test("MiniMax image and effort support follows both the installation and an agent's model selection", () => {
  for (const model of ["MiniMax-M4", "MiniMax-M4-Highspeed", "DeepSeek-Flash", "MiniMax-M3.1-Flash"]) {
    withEnv({ ...CLEAN, AGENTBOX_MODEL: model }, () => {
      const profile = resolveProvider("minimax");
      assert.equal(profile.contextWindow, 1_000_000);
      assert.equal(profile.vision, true);
      assert.deepEqual(effortConfig(profile, "turn"), { output_config: { effort: "medium" } });
      const older = effectiveProviderFor({ model: "MiniMax-M2" }, profile);
      assert.equal(older.vision, false);
      assert.equal(effectiveProviderFor({ model }, older).vision, true);
    });
  }
  withEnv({ ...CLEAN, AGENTBOX_VISION: "0" }, () => {
    assert.equal(effectiveProviderFor({ model: "MiniMax-M4" }, resolveProvider("minimax")).vision, false);
  });
});

test("capture observes the real transport on both wires without altering the payload or collecting authorization", async () => {
  const { captureStream, ModelCaptures } = await import("./model-capture.ts");
  for (const wire of ["anthropic", "openai"] as const) {
    const store = new ModelCaptures();
    store.arm("a", "main", undefined, "m");
    const view = store.take("a", "main", [{ id: "m", fromId: "user" }])!("c")!;
    const plain = await probe(wire, "tool");
    const recorded = await captureStream(view, () => probe(wire, "tool"));
    assert.deepEqual(recorded.requests, plain.requests);
    assert.equal(view.status, 200);
    assert.ok(view.assembled?.text && view.wire?.text);
    assert.doesNotMatch(JSON.stringify(view), /k-probe|authorization/i);
  }
});
