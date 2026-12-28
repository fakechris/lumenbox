import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentboxConfig } from "../config.ts";
import { applyProviderSettings } from "../config-provider-settings.ts";
import { resolveProviderPreset, thinkingConfig, type ProviderProfile } from "../host/provider.ts";
import { modelProbeProfile } from "./model-settings.ts";

const sent = (profile: ProviderProfile) => ({ model: profile.model, thinking: thinkingConfig(profile).thinking?.type, baseUrl: profile.baseUrl });
const live = resolveProviderPreset("anthropic")!, own = resolveProviderPreset("deepseek")!.baseUrl;

test("a connection test sends a typed DeepSeek model as saving it would", () => {
  const config: AgentboxConfig = { activityLimit: 400 };
  for (const [active, name] of [[live, "another provider runs"], [resolveProviderPreset("deepseek")!, "DeepSeek runs"]] as const) {
    const probe = (model?: string) => sent(modelProbeProfile("deepseek", active, config, { model }));
    assert.deepEqual(probe(), { model: "deepseek-flash", thinking: "disabled", baseUrl: own }, name);
    assert.deepEqual(probe("deepseek-v4-pro"), { model: "deepseek-v4-pro", thinking: undefined, baseUrl: own }, name);
    assert.deepEqual(probe("deepseek-chat"), { model: "deepseek-flash", thinking: "disabled", baseUrl: own }, name);
    assert.deepEqual(probe(" deepseek-reasoner "), { model: "deepseek-flash", thinking: undefined, baseUrl: own }, name);
  }
});

test("a connection test through a saved proxy keeps the model name saved for it", () => {
  const config: AgentboxConfig = { activityLimit: 400, provider: "deepseek", model: "deepseek-chat", baseUrl: "https://proxy.invalid" };
  applyProviderSettings(config);
  try {
    assert.deepEqual(sent(modelProbeProfile("deepseek", live, config)), { model: "deepseek-chat", thinking: undefined, baseUrl: "https://proxy.invalid" });
    assert.equal(modelProbeProfile("deepseek", live, { ...config, baseUrl: undefined }).model, "deepseek-flash", "and without the proxy it is DeepSeek's");
    assert.equal(modelProbeProfile("openai", live, config, { baseUrl: "https://typed.invalid", model: "m" }).baseUrl, "https://typed.invalid");
  } finally { applyProviderSettings(undefined); }
});
