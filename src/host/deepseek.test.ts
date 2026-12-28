import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { applyProviderSettings } from "../config-provider-settings.ts";
import { DEEPSEEK } from "./deepseek.ts";
import {
  createClient, effectiveProviderFor, effortConfig, PRESET_MODELS, resolveProvider, resolveProviderPreset,
  resolveSummaryProvider, testProvider, type ProviderProfile,
} from "./provider.ts";
import { policyForModel } from "./compaction.ts";

const ENV = ["AGENTBOX_PROVIDER", "AGENTBOX_MODEL", "AGENTBOX_BASE_URL", "AGENTBOX_SUMMARY_MODEL", "AGENTBOX_SUMMARY_PROVIDER",
  "AGENTBOX_CONTEXT_WINDOW", "AGENTBOX_COMPACT_AT_TOKENS", "AGENTBOX_MAX_TOKENS", "DEEPSEEK_API_KEY"];

async function withEnv(values: Record<string, string>, run: () => void | Promise<void>) {
  const before = ENV.map(name => [name, process.env[name]] as const);
  for (const name of ENV) delete process.env[name];
  Object.assign(process.env, values);
  try { await run(); } finally {
    for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

const sent = (profile: ProviderProfile) => ({ model: profile.model, thinking: effortConfig(profile, "turn").thinking?.type });

test("the DeepSeek default is a name DeepSeek lists, and answers without thinking as the old one did", async () => {
  await withEnv({}, () => {
    const profile = resolveProvider("deepseek");
    assert.ok(PRESET_MODELS.deepseek!.includes(profile.model), "the default is one of the names on offer");
    assert.deepEqual(sent(profile), { model: "deepseek-flash", thinking: "disabled" });
    assert.equal(policyForModel(profile).triggerTokens, 60_000, "chats are compacted when they were before");
    assert.equal(profile.maxTokens, 8_000);
  });
});

test("a retired name reaches the model that replaced it, wherever the choice was saved", async () => {
  for (const [retired, thinking] of [["deepseek-chat", "disabled"], ["deepseek-reasoner", undefined]] as const) {
    const expected = { model: "deepseek-flash", thinking };
    await withEnv({ AGENTBOX_MODEL: retired }, () => assert.deepEqual(sent(resolveProvider("deepseek")), expected, "the installation's model"));
    await withEnv({}, () => {
      const active = resolveProvider("deepseek"), other = resolveProvider("anthropic");
      assert.deepEqual(sent(effectiveProviderFor({ model: retired }, active)), expected, "an agent's model on the default provider");
      assert.deepEqual(sent(effectiveProviderFor({ provider: "deepseek", model: retired }, other)), expected, "an agent's provider and model");
      assert.deepEqual(sent(active), { model: "deepseek-flash", thinking: "disabled" }, "the shared default is not changed");
      applyProviderSettings({ activityLimit: 100, provider: "anthropic", providerSettings: { deepseek: { model: retired } } });
      try {
        assert.deepEqual(sent(effectiveProviderFor({ provider: "deepseek" }, other)), expected, "a provider's remembered model");
      } finally { applyProviderSettings(undefined); }
    });
    await withEnv({ AGENTBOX_SUMMARY_MODEL: retired }, () =>
      assert.deepEqual(sent(resolveSummaryProvider(resolveProvider("deepseek"))), expected, "the summary model"));
  }
});

test("another model, another provider and another address are sent as they were chosen", async () => {
  await withEnv({}, () => {
    const active = resolveProvider("deepseek");
    assert.deepEqual(sent(effectiveProviderFor({ model: "deepseek-v4-pro" }, active)), { model: "deepseek-v4-pro", thinking: undefined });
    const pro = effectiveProviderFor({ model: "deepseek-v4-pro" }, active);
    assert.deepEqual(sent(effectiveProviderFor({ model: "deepseek-flash" }, pro)), { model: "deepseek-flash", thinking: "disabled" }, "and back");
    assert.equal(effectiveProviderFor({ provider: "openrouter", model: "deepseek-chat" }, active).model, "deepseek-chat");
    assert.deepEqual(effortConfig(resolveProvider("kimi"), "turn"), {});
    assert.deepEqual(effortConfig(resolveProvider("anthropic"), "turn"), { output_config: { effort: "high" } });
  });
  await withEnv({ AGENTBOX_BASE_URL: "https://relay.invalid", AGENTBOX_MODEL: "deepseek-chat" }, () => {
    assert.deepEqual(sent(resolveProvider("deepseek")), { model: "deepseek-chat", thinking: undefined }, "a proxy names its own models");
  });
  for (const same of ["https://api.deepseek.com/anthropic/", "https://api.deepseek.com/anthropic/v1"]) {
    await withEnv({ AGENTBOX_BASE_URL: same, AGENTBOX_MODEL: "deepseek-chat" }, () => {
      assert.deepEqual(sent(resolveProvider("deepseek")), { model: "deepseek-flash", thinking: "disabled" }, `${same} is DeepSeek too`);
    });
  }
});

test("an endpoint that keeps DeepSeek's published rules answers the default and refuses the old name", async () => {
  const bodies: { model: string; thinking?: { type: string } }[] = [];
  // The rules as DeepSeek's Anthropic API guide states them on 2026-12-28: two names, 400 for another.
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => {
      const body = JSON.parse(raw); bodies.push(body);
      const known = ["deepseek-flash", "deepseek-v4-pro"].includes(body.model);
      res.writeHead(known ? 200 : 400, { "content-type": "application/json" });
      res.end(JSON.stringify(known
        ? { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
        : { type: "error", error: { type: "invalid_request_error", message: `The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed ${body.model}.` } }));
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await withEnv({ DEEPSEEK_API_KEY: "k-test" }, async () => {
      const profile = { ...resolveProviderPreset("deepseek")!, baseUrl };
      assert.equal((await testProvider(profile)).model, "deepseek-flash");
      assert.deepEqual(bodies.at(-1)!.thinking, { type: "disabled" }, "sixteen tokens are for the answer");
      const reply = await createClient(profile).messages.create({
        model: profile.model, max_tokens: 8, ...effortConfig(profile, "turn"), messages: [{ role: "user", content: "hi" }],
      });
      assert.equal(reply.stop_reason, "end_turn");
      assert.deepEqual(bodies.at(-1)!.thinking, { type: "disabled" });
      await assert.rejects(testProvider({ ...profile, model: "deepseek-chat" }), /supported API model names/);
    });
  } finally { await new Promise(done => server.close(done)); }
  assert.equal(DEEPSEEK.baseUrl, "https://api.deepseek.com/anthropic");
});
