/**
 * Saving model settings applies them to the running server (INV-1268).
 *
 * The restart used to be the only way a saved provider reached the orchestrator, and a
 * restart drops every channel for half a minute. Now the save route re-applies the file,
 * resolves the provider and swaps the default runtime; a file it cannot apply leaves the
 * old runtime in place and says so.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { applyConfigEnv, loadConfig, reapplyConfigEnv, resetConfigEnvForTests } from "../config.ts";
import { clientUserAgent, effectiveProviderFor, providerApiKey, createClient, keylessStart, resolveProvider, resolveSummaryProvider } from "../host/provider.ts";
import { FallbackRuntimes } from "../host/provider-fallback.ts";
import { startWebServer } from "./server.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const PORT = 7989;
/** Whatever variable the MiniMax preset reads: the test needs it absent, whatever this machine exports. */
const MINIMAX_KEY = resolveProvider("minimax").keyEnv;
const BASE = `http://127.0.0.1:${PORT}`;

test("a saved model is in force without a restart; a file that cannot be applied leaves the old one", async () => {
  const home = tempDir("agentbox-switch-");
  const saved = {
    home: process.env.AGENTBOX_HOME,
    model: process.env.AGENTBOX_MODEL,
    vision: process.env.AGENTBOX_VISION,
    summary: process.env.AGENTBOX_SUMMARY_MODEL,
    userAgent: process.env.AGENTBOX_USER_AGENT,
    key: process.env.ANTHROPIC_API_KEY,
    minimax: process.env[MINIMAX_KEY],
    openai: process.env.OPENAI_API_KEY,
  };
  process.env.AGENTBOX_HOME = home;
  delete process.env.AGENTBOX_MODEL;
  delete process.env.AGENTBOX_VISION;
  delete process.env.AGENTBOX_SUMMARY_MODEL;
  delete process.env.AGENTBOX_USER_AGENT;
  delete process.env[MINIMAX_KEY];
  delete process.env.OPENAI_API_KEY;
  // A credential the client constructor accepts; nothing here makes a request.
  process.env.ANTHROPIC_API_KEY = "test-key-not-real";
  resetConfigEnvForTests();
  let stop: (() => void) | undefined;
  try {
    stop = await startWebServer({
      port: PORT,
      host: "127.0.0.1",
      token: "t0k",
      useBox: false,
      provider: { ...resolveProvider("anthropic"), model: "model-old" },
      onLog: () => {},
    });
    const headers = { "content-type": "application/json", authorization: "Bearer t0k" };
    const post = async (body: unknown) => {
      const response = await fetch(`${BASE}/api/config`, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const state = async () => ((await (await fetch(`${BASE}/api/state`, { headers })).json()) as { provider: string }).provider;
    const config = async () => (await (await fetch(`${BASE}/api/config`, { headers })).json()) as {
      current: string; effective: { provider: string; configured: boolean; model: string; vision: boolean; summaryModel: string | null; locked: string[] };
      settings: { vision: string; summaryModel: string | null; userAgent: string | null; userAgentDefault: string };
      presets: { name: string; model: string; keyPresent: boolean; keySource: string | null }[];
    };

    assert.match(await state(), /model-old/);

    // The ordinary save: a new model, vision forced on, a summary model named.
    const first = await post({ provider: "anthropic", model: "model-new", vision: "on", summaryModel: "model-small" });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.applied, true);
    assert.equal(first.body.restartNeeded, false);
    assert.match(await state(), /model-new/, "the state endpoint reports the live provider, not the one the server started with");
    const shown = await config();
    assert.equal(shown.effective.model, "model-new");
    assert.equal(shown.effective.vision, true);
    assert.equal(shown.effective.summaryModel, "model-small");
    assert.deepEqual(shown.effective.locked, []);
    assert.deepEqual(shown.settings, { vision: "on", summaryModel: "model-small", userAgent: null, userAgentDefault: shown.settings.userAgentDefault });
    assert.match(shown.settings.userAgentDefault, /^LumenBox\/\d+\.\d+\.\d+/);
    const file = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { model?: string; env?: Record<string, string> };
    assert.equal(file.model, "model-new");
    assert.equal(file.env?.AGENTBOX_VISION, "1");
    assert.equal(file.env?.AGENTBOX_SUMMARY_MODEL, "model-small");
    assert.equal(statSync(join(home, "config.json")).mode & 0o777, 0o600);

    // Back to "follow the model" for vision, and no summary model: the variables leave the file and the process.
    const second = await post({ vision: "auto", summaryModel: null });
    assert.equal(second.status, 200);
    assert.equal((await config()).effective.summaryModel, null);
    assert.equal(process.env.AGENTBOX_VISION, undefined);

    // The User-Agent every model request sends (INV-2325): saved into the file and the process, refused when it is
    // not one line of printable ASCII (and nothing changes), and cleared back to LumenBox's own by an empty value.
    assert.equal((await post({ userAgent: "acme-agent/2.1" })).status, 200);
    assert.equal((await config()).settings.userAgent, "acme-agent/2.1");
    assert.equal(process.env.AGENTBOX_USER_AGENT, "acme-agent/2.1");
    const refused = await post({ userAgent: "两个字" });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.code, "user-agent-not-ascii");
    assert.equal((await post({ userAgent: "x".repeat(201) })).body.code, "user-agent-too-long");
    assert.equal((JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { env?: Record<string, string> }).env?.AGENTBOX_USER_AGENT, "acme-agent/2.1");
    assert.equal((await post({ userAgent: "" })).status, 200);
    assert.equal((await config()).settings.userAgent, null);
    assert.equal(process.env.AGENTBOX_USER_AGENT, undefined);

    // A provider with no credential: saved, not applied, the old runtime stays.
    const third = await post({ provider: "minimax" });
    assert.equal(third.status, 400, JSON.stringify(third.body));
    assert.equal(third.body.applied, false);
    assert.match(String(third.body.error), new RegExp(MINIMAX_KEY));
    assert.match(await state(), /model-new/, "the previous model is still in use");

    // A shell-exported variable is not overridden by the file, and the reply says which. The
    // shell sets its variables before the process starts, which is what forgetting the
    // config-applied set and then exporting stands in for here.
    resetConfigEnvForTests();
    process.env.AGENTBOX_MODEL = "model-shell";
    const fourth = await post({ provider: "anthropic", model: "model-file" });
    assert.equal(fourth.status, 200);
    assert.deepEqual(fourth.body.locked, ["AGENTBOX_MODEL"]);
    assert.match(await state(), /model-shell/);
    assert.deepEqual((await config()).effective.locked, ["AGENTBOX_MODEL"]);
    delete process.env.AGENTBOX_MODEL;

    // Only the restart-bound settings ask for one.
    const fifth = await post({ startupItem: true });
    assert.equal(fifth.body.restartNeeded, true);

    // Only the selected provider owns a saved model; sources are independent of model names.
    process.env[MINIMAX_KEY] = "fixture-china";
    const openai = await post({ provider: "openai", model: "gpt-4.1", key: "fixture-openai" });
    assert.equal(openai.status, 200);
    const { effective, presets } = await config();
    assert.equal(effective.provider, "openai");
    assert.equal(effective.configured, true);
    const setup = await (await fetch(`${BASE}/api/setup`, { headers })).json();
    assert.equal(setup.key, effective.configured);
    const primary = presets.find(p => p.name === "openai")!;
    assert.equal(primary.model, "gpt-4.1");
    assert.equal(primary.keySource, "saved");
    const china = presets.find(p => p.name === "minimax")!;
    assert.equal(china.model, "MiniMax-M3");
    assert.equal(china.keySource, "environment");
    const global = presets.find(p => p.name === "minimax-global")!;
    assert.equal(global.keySource, null);
    assert.equal(global.keyPresent, false);
    assert.notEqual(presets.find(p => p.name === "custom")!.model, "gpt-4.1");
    const fallbacks = await (await fetch(`${BASE}/api/provider/fallbacks`, { headers })).json();
    assert.equal(fallbacks.presets.find((p: { name: string }) => p.name === "anthropic").model, "model-file", "Anthropic keeps its own remembered model, not OpenAI's");
    assert.equal(fallbacks.presets.find((p: { name: string }) => p.name === "deepseek").model, "deepseek-chat", "an untouched provider keeps its preset default");
    assert.equal(fallbacks.presets.find((p: { name: string }) => p.name === "minimax-global").hasKey, false);
  } finally {
    stop?.();
    for (const [key, value] of [
      ["AGENTBOX_HOME", saved.home], ["AGENTBOX_MODEL", saved.model], ["AGENTBOX_VISION", saved.vision],
      ["AGENTBOX_SUMMARY_MODEL", saved.summary], ["ANTHROPIC_API_KEY", saved.key], [MINIMAX_KEY, saved.minimax],
      ["OPENAI_API_KEY", saved.openai], ["AGENTBOX_USER_AGENT", saved.userAgent],
    ] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    resetConfigEnvForTests();
    rmSync(home, { recursive: true, force: true });
  }
});

test("a search key is saved under its provider's variable, applied live, and clearable", async () => {
  const home = tempDir("agentbox-search-");
  const saved = {
    home: process.env.AGENTBOX_HOME,
    key: process.env.ANTHROPIC_API_KEY,
    keenable: process.env.KEENABLE_API_KEY,
    brave: process.env.BRAVE_SEARCH_API_KEY,
    tavily: process.env.TAVILY_API_KEY,
  };
  process.env.AGENTBOX_HOME = home;
  delete process.env.KEENABLE_API_KEY;
  delete process.env.BRAVE_SEARCH_API_KEY;
  delete process.env.TAVILY_API_KEY;
  process.env.ANTHROPIC_API_KEY = "test-key-not-real";
  resetConfigEnvForTests();
  let stop: (() => void) | undefined;
  try {
    stop = await startWebServer({
      port: PORT + 1,
      host: "127.0.0.1",
      token: "t0k",
      useBox: false,
      provider: resolveProvider("anthropic"),
      onLog: () => {},
    });
    const headers = { "content-type": "application/json", authorization: "Bearer t0k" };
    const post = async (body: unknown) => {
      const response = await fetch(`http://127.0.0.1:${PORT + 1}/api/config`, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const config = async () => (await (await fetch(`http://127.0.0.1:${PORT + 1}/api/config`, { headers })).json()) as {
      search: { providers: { name: string; keyEnv: string; keyPresent: boolean }[] };
    };
    const setup = async () => (await (await fetch(`http://127.0.0.1:${PORT + 1}/api/setup`, { headers })).json()) as { search: boolean };

    // Nothing configured: the page can say which key each provider reads, and the setup
    // card can say the capability is absent — the fact the CLI prints to stdout nobody
    // in the desktop app reads.
    assert.equal((await config()).search.providers.length, 3);
    assert.equal((await setup()).search, false);

    // A key for one provider lands under that provider's variable and is live at once.
    const first = await post({ searchProvider: "keenable", searchKey: "sk-search-test" });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(process.env.KEENABLE_API_KEY, "sk-search-test");
    const file = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { env?: Record<string, string> };
    assert.equal(file.env?.KEENABLE_API_KEY, "sk-search-test");
    const shown = (await config()).search.providers;
    assert.equal(shown.find(p => p.name === "keenable")?.keyPresent, true);
    assert.equal((await setup()).search, true);

    // "none" clears whichever of the three is set — a key nobody wanted is worse than none.
    const second = await post({ searchProvider: "" });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(process.env.KEENABLE_API_KEY, undefined);
    assert.equal((await setup()).search, false);

    // A key with no provider, or a provider that does not exist, is refused rather than guessed.
    assert.equal((await post({ searchKey: "orphan" })).status, 400);
    assert.equal((await post({ searchProvider: "bogus", searchKey: "x" })).status, 400);
  } finally {
    stop?.();
    for (const [key, value] of [
      ["AGENTBOX_HOME", saved.home], ["ANTHROPIC_API_KEY", saved.key],
      ["KEENABLE_API_KEY", saved.keenable], ["BRAVE_SEARCH_API_KEY", saved.brave], ["TAVILY_API_KEY", saved.tavily],
    ] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    resetConfigEnvForTests();
    rmSync(home, { recursive: true, force: true });
  }
});
test("custom model wire protocol is persisted, hot-swapped live, validated, and exposed via /api/config (INV-2959)", async () => {
  const home = tempDir("agentbox-wire-switch-");
  const saved = {
    home: process.env.AGENTBOX_HOME,
    wire: process.env.AGENTBOX_WIRE,
    baseUrl: process.env.AGENTBOX_BASE_URL,
    model: process.env.AGENTBOX_MODEL,
    customKey: process.env.AGENTBOX_API_KEY,
    key: process.env.ANTHROPIC_API_KEY,
  };
  process.env.AGENTBOX_HOME = home;
  delete process.env.AGENTBOX_WIRE;
  delete process.env.AGENTBOX_BASE_URL;
  delete process.env.AGENTBOX_MODEL;
  delete process.env.AGENTBOX_API_KEY;
  process.env.ANTHROPIC_API_KEY = "test-key-not-real";
  resetConfigEnvForTests();
  let stop: (() => void) | undefined;
  try {
    stop = await startWebServer({
      port: PORT + 2,
      host: "127.0.0.1",
      token: "t0k",
      useBox: false,
      provider: resolveProvider("anthropic"),
      onLog: () => {},
    });
    const headers = { "content-type": "application/json", authorization: "Bearer t0k" };
    const post = async (body: unknown) => {
      const response = await fetch(`http://127.0.0.1:${PORT + 2}/api/config`, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const getCfg = async () => (await (await fetch(`http://127.0.0.1:${PORT + 2}/api/config`, { headers })).json()) as {
      config: { provider: string | null; baseUrl: string | null; wire: string | null };
      effective: { wire: string };
    };

    // Invalid wire is refused without writing.
    const bad = await post({ provider: "custom", baseUrl: "https://relay.example.test/v1", model: "m1", wire: "grpc", key: "k1" });
    assert.equal(bad.status, 400);

    // Save custom provider with openai wire.
    const first = await post({ provider: "custom", baseUrl: "https://relay.example.test/v1", model: "m1", wire: "openai", key: "k1" });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.applied, true);
    let shown = await getCfg();
    assert.equal(shown.config.wire, "openai");
    assert.equal(shown.effective.wire, "openai");
    const file1 = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { wire?: string };
    assert.equal(file1.wire, "openai");

    // Switching ONLY wire from openai to anthropic must still hot-swap the live runtime (applied: true).
    const second = await post({ provider: "custom", baseUrl: "https://relay.example.test/v1", model: "m1", wire: "anthropic" });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.applied, true, "wire-only change must hot-swap the live provider");
    shown = await getCfg();
    assert.equal(shown.config.wire, "anthropic");
    assert.equal(shown.effective.wire, "anthropic");
  } finally {
    stop?.();
    for (const [k, v] of [
      ["AGENTBOX_HOME", saved.home], ["AGENTBOX_WIRE", saved.wire], ["AGENTBOX_BASE_URL", saved.baseUrl],
      ["AGENTBOX_MODEL", saved.model], ["AGENTBOX_API_KEY", saved.customKey], ["ANTHROPIC_API_KEY", saved.key],
    ] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    resetConfigEnvForTests();
    rmSync(home, { recursive: true, force: true });
  }
});

test("named Custom slots preserve the legacy default and use independent endpoints, wire formats and keys", async () => {
  const home = tempDir("named-custom-");
  const vars = ["AGENTBOX_HOME", "AGENTBOX_PROVIDER", "AGENTBOX_MODEL", "AGENTBOX_BASE_URL", "AGENTBOX_WIRE", "AGENTBOX_KEY_ENV", "AGENTBOX_API_KEY", "OPENAI_API_KEY"];
  const saved = vars.map(key => [key, process.env[key]] as const);
  for (const key of vars) delete process.env[key];
  process.env.AGENTBOX_HOME = home;
  const oldKey = "fixture-default-key", namedKey = "fixture-named-key";
  const calls: { path?: string; model: string; auth?: string }[] = [];
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { model, max_tokens } = JSON.parse(raw);
    calls.push({ path: req.url, model, auth: req.headers.authorization ?? String(req.headers["x-api-key"]) });
    if (max_tokens === 16 && !req.url?.startsWith("/keyless/")) {
      // Return an upstream error that echoes the credential; the settings response must not.
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Fixture refusal: ${req.headers.authorization}` } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "fixture", model, choices: [{ message: { role: "assistant", content: "mock response" }, finish_reason: "stop" }] }));
  });
  let stop: (() => void) | undefined, base = "";
  try {
    await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
    const legacyUrl = upstreamUrl + "/legacy";
    const legacy = { model: "legacy-model", env: { AGENTBOX_BASE_URL: legacyUrl, AGENTBOX_WIRE: "anthropic", AGENTBOX_API_KEY: oldKey } };
    const file = join(home, "config.json");
    writeFileSync(file, JSON.stringify(legacy));
    process.env.AGENTBOX_BASE_URL = upstreamUrl + "/temporary";
    applyConfigEnv(loadConfig());
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "fixture", useBox: false,
      provider: resolveProvider(), onLog: () => {}, onReady: url => { base = url; } });
    const headers = { authorization: "Bearer fixture", "content-type": "application/json" };
    const config = async () => {
      const body = await (await fetch(base + "/api/config", { headers })).text();
      assert.ok(!body.includes(oldKey) && !body.includes(namedKey), "settings never return credentials");
      return JSON.parse(body);
    };
    const post = async (body: unknown, path = "/api/config") => {
      const res = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
      const payload = await res.text();
      assert.ok(!payload.includes(oldKey) && !payload.includes(namedKey), "responses never return credentials");
      return { status: res.status, body: JSON.parse(payload) };
    };
    const pick = (customModelSlot: string) => ({ provider: "custom", customModelSlot });
    const probe = async (name: string, path: string, model: string, key: string) => {
      const res = await post(pick(name), "/api/config/test");
      assert.equal(res.status, 200);
      assert.equal(res.body.ok, false, "the wire fixture deliberately refuses the probe");
      assert.deepEqual(calls.at(-1), { path, model, auth: `Bearer ${key}` });
    };
    const shown = await config();
    assert.deepEqual(shown.customModelSlots, [{ name: "default", model: "legacy-model", baseUrl: legacyUrl,
      wire: "anthropic", wireSource: "saved", keySource: "saved", keyPresent: true }]);
    assert.equal(shown.effective.customModelSlot, "default");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), legacy, "an upgrade read does not rewrite the old file");
    writeFileSync(file, JSON.stringify({ ...legacy, env: { AGENTBOX_API_KEY: oldKey } }));
    assert.equal((await config()).customModelSlots[0].baseUrl, undefined, "the form only receives a saved endpoint, not a temporary override");
    writeFileSync(file, JSON.stringify(legacy));

    const newSlot = { ...pick("Studio"), createCustomModelSlot: true, model: "studio-model", baseUrl: upstreamUrl + "/studio", wire: "openai" };
    assert.equal((await post(newSlot)).body.code, "custom-slot-required", "does not borrow the legacy key");
    const created = (await post({ ...newSlot, key: namedKey })).body;
    assert.equal(created.applied, true);
    assert.equal(created.presets.find((preset: { name: string }) => preset.name === "custom")?.model, "studio-model");
    assert.equal(loadConfig().customModelSlots?.find(slot => slot.name === "default")?.baseUrl, legacyUrl, "a temporary shell URL is not migrated to disk");
    delete process.env.AGENTBOX_BASE_URL;
    applyConfigEnv(loadConfig());
    assert.equal((await post({ ...newSlot, customModelSlot: "studio", key: namedKey })).body.code, "custom-slot-exists");
    const switched = (await config()).effective;
    assert.deepEqual([switched.customModelSlot, switched.model, switched.wire, switched.configured], ["Studio", "studio-model", "openai", true]);
    const classic = (await config()).config;
    assert.deepEqual([classic.model, classic.baseUrl], [newSlot.model, newSlot.baseUrl], "classic settings show the active saved slot");
    assert.equal((await post({ provider: "custom", model: null, baseUrl: null, startupItem: true })).status, 200, "classic settings can save unrelated changes");
    assert.equal((await config()).effective.model, newSlot.model);
    await probe("default", "/legacy/v1/messages", "legacy-model", oldKey);
    await probe("Studio", "/studio/chat/completions", "studio-model", namedKey);

    assert.equal((await post(pick("default"))).body.applied, true);
    assert.equal((await config()).effective.model, "legacy-model");
    assert.equal((await post({ provider: "openai", model: null, baseUrl: null, wire: null, key: "fixture-preset" })).status, 200);
    assert.equal((await post({ provider: "openai" }, "/api/config/test")).status, 200);
    assert.equal(calls.at(-1)?.path, "/legacy/chat/completions", "a built-in probe without an explicit URL uses the effective runtime proxy");
    assert.equal((await post(pick("Studio"))).body.applied, true, "saved Custom survives a trip through a built-in preset");
    assert.equal((await post({ ...pick("Studio"), key: namedKey + "-rotated" })).body.applied, true, "a key-only change rebuilds the live client");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal((await post({ deleteCustomModelSlot: "Studio" })).body.code, "custom-slot-in-use");
    const pinned = effectiveProviderFor({ provider: "custom", model: "local" }, resolveProvider());
    assert.equal(pinned.baseUrl, legacyUrl);
    assert.equal(providerApiKey(pinned.keyEnv), oldKey);
    assert.equal((await post({ ...pick("B"), createCustomModelSlot: true, baseUrl: upstreamUrl + "/B", key: "temporary", model: "b", promptCaching: true, wire: "openai", auth: "x-api-key" })).status, 200);
    const current = resolveProvider(undefined, "custom");
    assert.equal(current.promptCaching, true);
    await createClient(current).messages.create({ model: current.model, max_tokens: 1, messages: [{ role: "user", content: "hello" }] });
    assert.equal(calls.at(-1)?.auth, "temporary");
    const studio = effectiveProviderFor({ provider: "custom:Studio" }, current);
    await createClient(studio).messages.create({ model: studio.model, max_tokens: 1, messages: [{ role: "user", content: "hello" }] });
    assert.deepEqual(calls.at(-1), { path: "/studio/chat/completions", model: "studio-model", auth: 'Bearer ' + namedKey + "-rotated" });
    assert.equal((await post(pick("Studio"))).status, 200);
    assert.equal((await post({ deleteCustomModelSlot: "B" })).status, 200);
    assert.ok(!readFileSync(file, "utf8").includes("temporary"));
    assert.throws(() => effectiveProviderFor({ provider: "custom:B" }, current), /unavailable/);

    // Resolve from the stored selection the way a new process does, then use the normal SDK client.
    resetConfigEnvForTests();
    const reloaded = loadConfig();
    applyConfigEnv(reloaded);
    const runtime = resolveProvider(undefined, reloaded.provider);
    await createClient(runtime).messages.create({ model: runtime.model, max_tokens: 1, messages: [{ role: "user", content: "hello" }] });
    assert.deepEqual(calls.at(-1), { path: "/studio/chat/completions", model: "studio-model", auth: `Bearer ${namedKey}-rotated` });
    process.env.AGENTBOX_MODEL = "explicit-model";
    const overridden = resolveProvider(undefined, reloaded.provider);
    assert.equal(effectiveProviderFor({ provider: "custom:default" }, overridden).model, "explicit-model");
    assert.deepEqual([overridden.model, overridden.baseUrl, overridden.keyEnv], ["explicit-model", runtime.baseUrl, runtime.keyEnv]);

    stop();
    stop = undefined;
    delete process.env.OPENAI_API_KEY;
    delete process.env.AGENTBOX_MODEL;
    delete process.env.AGENTBOX_BASE_URL;
    writeFileSync(file, JSON.stringify({ provider: "openai", baseUrl: upstreamUrl + "/keyless" }));
    const keyless = loadConfig();
    reapplyConfigEnv(keyless);
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "fixture", useBox: false,
      provider: keylessStart(resolveProvider(undefined, keyless.provider), () => {}), onLog: () => {}, onReady: url => { base = url; } });
    assert.equal((await config()).effective.provider, "anthropic", "the saved OpenAI preset has no credential at startup");
    const firstKey = await post({ provider: "openai", key: "fixture-proxy-key" }, "/api/config/test");
    assert.equal(firstKey.body.ok, true, "the configured proxy accepts a new key before it can run live");
    assert.equal(calls.at(-1)?.path, "/keyless/chat/completions");

    process.env.AGENTBOX_BASE_URL = upstreamUrl + "/running-provider";
    assert.equal((await post({ provider: "openai", key: "fixture-proxy-key" }, "/api/config/test")).body.ok, true);
    assert.deepEqual(calls.at(-1), { path: "/keyless/chat/completions", model: firstKey.body.model, auth: "Bearer fixture-proxy-key" },
      "a proxy override for the running provider cannot redirect the inactive provider's key");
    delete process.env.AGENTBOX_BASE_URL;
    assert.equal((await post({ provider: "openai", key: "fixture-proxy-key" })).body.applied, true);
    assert.equal(loadConfig().baseUrl, upstreamUrl + "/keyless", "saving the tested key keeps the proxy");
    writeFileSync(file, JSON.stringify({ baseUrl: upstreamUrl + "/keyless", model: "disk-model" }));
    assert.equal((await config()).config.modelOverridesProvider, "custom", "a disk proxy without a provider belongs to implicit Custom");
    process.env.AGENTBOX_PROVIDER = "openai";
    const launched = (await config()).config;
    assert.equal(launched.provider, null);
    assert.equal(launched.modelOverridesProvider, "openai", "a launch-selected preset owns the disk overrides");
  } finally {
    stop?.(); upstream.closeAllConnections(); upstream.close();
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    resetConfigEnvForTests();
  }
});

test("per-provider settings remember overrides sparsely, inherit global defaults, and isolate regional keys (INV-3358)", async () => {
  const home = tempDir("agentbox-provider-settings-");
  const keys = [
    "AGENTBOX_HOME", "AGENTBOX_PROVIDER", "AGENTBOX_MODEL", "AGENTBOX_VISION",
    "AGENTBOX_SUMMARY_MODEL", "AGENTBOX_USER_AGENT", "OPENAI_API_KEY", "ANTHROPIC_API_KEY",
    "ZHIPU_API_KEY", "ZHIPU_GLOBAL_API_KEY",
  ] as const;
  const saved = keys.map(k => [k, process.env[k]] as const);
  for (const k of keys) delete process.env[k];
  process.env.AGENTBOX_HOME = home;
  process.env.ANTHROPIC_API_KEY = "fixture-anthropic";
  process.env.OPENAI_API_KEY = "fixture-openai";
  resetConfigEnvForTests();
  let stop: (() => void) | undefined;
  let base = "";
  try {
    stop = await startWebServer({
      port: 0, host: "127.0.0.1", token: "tok", useBox: false,
      provider: resolveProvider("anthropic"), onLog: () => {}, onReady: url => { base = url; },
    });
    const headers = { "content-type": "application/json", authorization: "Bearer tok" };
    const post = async (body: unknown) => {
      const r = await fetch(`${base}/api/config`, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    const get = async () => (await (await fetch(`${base}/api/config`, { headers })).json()) as {
      effective: { provider: string; model: string; vision: boolean; summaryModel: string | null };
      modelDefaults: { vision: string; summaryModel: string | null; userAgent: string | null };
      providerSettings: Record<string, { model?: string; vision?: string; summaryModel?: string; userAgent?: string }>;
      presets: { name: string; keyPresent: boolean; keySource: string | null }[];
    };

    // 1. Set shared global defaults.
    assert.equal((await post({ modelDefaults: { vision: "on", summaryModel: "global-sum", userAgent: "global-ua/1" } })).status, 200);
    assert.deepEqual((await get()).modelDefaults, { vision: "on", summaryModel: "global-sum", userAgent: "global-ua/1" });

    // 2. Save Provider A (openai): override model & summaryModel, leave vision & userAgent at global defaults.
    assert.equal((await post({ provider: "openai", model: "gpt-5.4", vision: "on", summaryModel: "openai-sum" })).status, 200);
    const afterA = await get();
    assert.deepEqual(afterA.providerSettings.openai, { model: "gpt-5.4", summaryModel: "openai-sum" }, "inherited fields are not duplicated per provider");
    assert.equal(afterA.effective.model, "gpt-5.4");
    assert.equal(afterA.effective.vision, true);
    assert.equal(afterA.effective.summaryModel, "openai-sum");
    assert.equal(process.env.AGENTBOX_USER_AGENT, "global-ua/1");

    // 3. Save Provider B (anthropic): override model, vision=off, and explicitly clear summaryModel.
    assert.equal((await post({ provider: "anthropic", model: "claude-sonnet-4-6", vision: "off", summaryModel: null })).status, 200);
    const afterB = await get();
    assert.deepEqual(afterB.providerSettings.openai, { model: "gpt-5.4", summaryModel: "openai-sum" }, "saving B preserves A");
    assert.deepEqual(afterB.providerSettings.anthropic, { model: "claude-sonnet-4-6", vision: "off", summaryModel: "" });
    assert.equal(afterB.effective.model, "claude-sonnet-4-6");
    assert.equal(afterB.effective.vision, false);
    assert.equal(afterB.effective.summaryModel, null);

    // 4. Switch back to Provider A without resending fields: A's saved overrides + global defaults are restored.
    assert.equal((await post({ provider: "openai" })).status, 200);
    const backToA = await get();
    assert.equal(backToA.effective.provider, "openai");
    assert.equal(backToA.effective.model, "gpt-5.4");
    assert.equal(backToA.effective.vision, true);
    assert.equal(backToA.effective.summaryModel, "openai-sum");
    assert.equal(process.env.AGENTBOX_USER_AGENT, "global-ua/1");

    // 5. Updating global defaults immediately updates inherited fields on active A without touching B's override.
    assert.equal((await post({ modelDefaults: { vision: "auto", userAgent: "global-ua/2" } })).status, 200);
    assert.equal(process.env.AGENTBOX_USER_AGENT, "global-ua/2");
    assert.equal(process.env.AGENTBOX_VISION, undefined);
    assert.equal((await get()).providerSettings.anthropic?.vision, "off");

    // 6. Regional keys for glm vs glm-global stay completely separate, and saving an explicit global key overrides a shell China alias live.
    assert.equal((await post({ provider: "glm", key: "cn-zhipu-key" })).status, 200);
    assert.equal((await post({ provider: "glm-global", key: "global-zhipu-key" })).status, 200);
    const disk = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { env?: Record<string, string>; migrations?: string[] };
    assert.equal(disk.env?.ZHIPU_API_KEY, "cn-zhipu-key");
    assert.equal(disk.env?.ZHIPU_GLOBAL_API_KEY, "global-zhipu-key");
    assert.ok(disk.migrations?.includes("regional-key:glm-global"));

    // 7. Runtime consistency: default A, agent override B, untouched agent C, and fallback B each honor their own overrides or global defaults.
    process.env.DEEPSEEK_API_KEY = "fixture-ds";
    process.env.MOONSHOT_API_KEY = "fixture-kimi";
    assert.equal((await post({ modelDefaults: { vision: "on", summaryModel: "global-sum", userAgent: "global-ua/1" } })).status, 200);
    assert.equal((await post({ provider: "deepseek", model: "deepseek-reasoner", vision: "off", summaryModel: "ds-sum", userAgent: "ua-ds/1" })).status, 200);
    assert.equal((await post({ provider: "openai", model: "gpt-5.4", vision: "on", summaryModel: "openai-sum", userAgent: "ua-openai/1" })).status, 200);
    const activeA = resolveProvider(undefined, loadConfig().provider);
    const agentB = effectiveProviderFor({ provider: "deepseek" }, activeA);
    const agentC = effectiveProviderFor({ provider: "kimi" }, activeA);
    assert.equal(agentB.model, "deepseek-reasoner");
    assert.equal(agentB.vision, false, "agent B keeps its own vision=off rather than inheriting active A's vision=on");
    assert.equal(clientUserAgent(agentB), "ua-ds/1", "agent B uses its own User-Agent");
    assert.equal(resolveSummaryProvider(agentB).model, "ds-sum", "agent B uses its own summaryModel");
    assert.equal(agentC.vision, true, "untouched agent C inherits global default vision=on");
    assert.equal(clientUserAgent(agentC), "global-ua/1", "untouched agent C inherits global default User-Agent, not A's");
    assert.equal(resolveSummaryProvider(agentC).model, "global-sum", "untouched agent C inherits global default summaryModel");
    const fbRuntime = new FallbackRuntimes(() => {}, () => ({} as never)).for(["deepseek"], activeA)[0]!;
    assert.equal(fbRuntime.provider.model, "deepseek-reasoner");
    assert.equal(fbRuntime.provider.vision, false);
    assert.equal(clientUserAgent(fbRuntime.provider), "ua-ds/1");
  } finally {
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.MOONSHOT_API_KEY;
    stop?.();
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetConfigEnvForTests();
    rmSync(home, { recursive: true, force: true });
  }
});
