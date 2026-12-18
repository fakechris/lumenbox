import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenAIWireError } from "../host/openai-wire.ts";
import { modelTestError } from "./model-settings.ts";

test("a regional 401 points to the other MiniMax preset without assuming the key's region", () => {
  const denied = Object.assign(new Error("invalid api key"), { status: 401 });
  assert.match(modelTestError("minimax-global", denied).error, /if it came from the other region, select MiniMax \(China\)/);
  assert.match(modelTestError("minimax", denied).error, /select MiniMax \(global\)/);
  assert.equal(modelTestError("anthropic", denied).error, "invalid api key");
});

test("a parameter rejection tells the model tester how to recover instead of showing vendor JSON", () => {
  const detail = '{"error":{"code":"unsupported_parameter","param":"max_tokens"}}';
  assert.match(modelTestError("openai", new OpenAIWireError(400, detail)).error, /Update LumenBox or choose another model/);
  assert.equal(modelTestError("openai", new OpenAIWireError(400, "Not a parameter error")).error, "400 Not a parameter error");
});

test("a tool call that lost its argument says the protocol likely does not match; a model that only talks says it did not call the tool (INV-2963)", async () => {
  const { WireProbeError } = await import("../host/wire-probe.ts");
  const mismatch = modelTestError("custom", new WireProbeError("wire-mismatch"));
  const silent = modelTestError("custom", new WireProbeError("no-tool-call"));
  assert.equal("code" in mismatch && mismatch.code, "model-test-wire-mismatch");
  assert.match(mismatch.error, /does not match.*other protocol/);
  assert.equal("code" in silent && silent.code, "model-test-no-tool-call");
  assert.match(silent.error, /did not call the test tool/);
});

test("the custom provider's protocol names its source: saved, the shell's AGENTBOX_WIRE, or the default (INV-2963)", async () => {
  const { applyConfigEnv, resetConfigEnvForTests } = await import("../config.ts");
  const { resolveProvider } = await import("../host/provider.ts");
  const { customWire } = await import("./model-settings.ts");
  const was = process.env.AGENTBOX_WIRE;
  const custom = () => customWire(resolveProvider("custom"));
  try {
    delete process.env.AGENTBOX_WIRE;
    resetConfigEnvForTests();
    assert.deepEqual(custom(), { wire: "anthropic", wireSource: "default" }, "nothing saved and nothing in the shell: the default, which is what an existing install keeps");
    applyConfigEnv({ activityLimit: 1, wire: "openai" } as Parameters<typeof applyConfigEnv>[0]);
    assert.deepEqual(custom(), { wire: "openai", wireSource: "saved" });
    delete process.env.AGENTBOX_WIRE;
    resetConfigEnvForTests();
    process.env.AGENTBOX_WIRE = "openai";
    applyConfigEnv({ activityLimit: 1, wire: "anthropic" } as Parameters<typeof applyConfigEnv>[0]);
    assert.deepEqual(custom(), { wire: "openai", wireSource: "environment" }, "the shell's variable wins over the saved choice, and is named");
    process.env.AGENTBOX_WIRE = "grpc";
    assert.deepEqual(custom(), { wire: "anthropic", wireSource: "default" }, "a variable naming no protocol decides nothing");
  } finally {
    if (was === undefined) delete process.env.AGENTBOX_WIRE; else process.env.AGENTBOX_WIRE = was;
    resetConfigEnvForTests();
  }
});

test("named endpoints own their capabilities, legacy agents stay on the pre-switch endpoint", async () => {
  const { customSlotSave } = await import("./model-settings.ts");
  const { applyCustomModelSlots } = await import("../config-custom-models.ts");
  const { DEFAULT_CONFIG } = await import("../config.ts");
  const { effectiveProviderFor, providerForCustomSlot } = await import("../host/provider.ts");
  const a = { name: "A", model: "m", key: "a", baseUrl: "https://a.example" }, b = { ...a, name: "B", key: "b", baseUrl: "https://b.example" };
  const initial = { ...DEFAULT_CONFIG, provider: "compatible", customModelSlot: "A", customModelSlots: [a, b] };
  const edit = customSlotSave({ provider: "custom", customModelSlot: "B", contextWindow: 12345, compactAtTokens: 90000, auth: "x-api-key", allowWorkers: true }, initial);
  assert.ok(edit.changes?.customModelSlots?.find(slot => slot.name === "B")?.allowWorkers);
  assert.ok(edit.changes?.customModelSlots);
  const config = { ...initial, customModelSlot: "B", customModelSlots: edit.changes.customModelSlots };
  const old = process.env.AGENTBOX_CACHING;
  try {
    process.env.AGENTBOX_CACHING = "1";
    const inactive = customSlotSave({ deleteCustomModelSlot: "B" }, { ...config, provider: "openai" });
    assert.equal(inactive.changes?.customModelSlot, null);
    const named = { ...a, name: "Default" };
    applyCustomModelSlots({ ...config, customModelSlots: [named], customModelSlot: named.name });
    assert.equal(effectiveProviderFor({ provider: "custom:Default" }, providerForCustomSlot(b)).baseUrl, a.baseUrl);
    applyCustomModelSlots(config);
    const profile = providerForCustomSlot(config.customModelSlots.find(slot => slot.name === "B")!);
    assert.deepEqual([profile.auth, profile.contextWindow, profile.promptCaching], ["x-api-key", 12345, false]);
    assert.equal(profile.compactAtTokens, 90000, "a slot's compact-at reaches the route compaction reads");
    const cleared = customSlotSave({ provider: "custom", customModelSlot: "B", compactAtTokens: null }, config);
    assert.equal(cleared.changes?.customModelSlots?.find(slot => slot.name === "B")?.compactAtTokens, undefined, "an emptied field goes back to the default policy");
    const small = customSlotSave({ provider: "custom", customModelSlot: "B", compactAtTokens: 100 }, config);
    assert.ok("refused" in small && small.refused?.code === "custom-compact-at-small", "a trigger too small to leave room after a cut is refused, not dropped");
    assert.equal(effectiveProviderFor({ provider: "custom" }, profile).baseUrl, a.baseUrl);
    for (const provider of ["custom", "custom:a"]) {
      const result = customSlotSave({ deleteCustomModelSlot: "A" }, config, [{ profile: { provider } }]);
      assert.ok("refused" in result);
    }
  } finally {
    applyCustomModelSlots();
    if (old === undefined) delete process.env.AGENTBOX_CACHING;
    else process.env.AGENTBOX_CACHING = old;
  }
});

test("optional tool arguments follow the saved Custom route, including default, until disabled or replaced", async () => {
  const { customSlotSave, customSlotTest, visibleCustomSlots } = await import("./model-settings.ts");
  const { DEFAULT_CONFIG, applyConfigEnv, resetConfigEnvForTests } = await import("../config.ts");
  const { savedCustomSlots } = await import("../config-custom-models.ts");
  const { resolveProvider, effectiveProviderFor, providerForChoice } = await import("../host/provider.ts");
  try {
    for (const name of ["default", "studio"]) {
      const body = { provider: "custom", customModelSlot: name, model: "demo", baseUrl: "https://example.test",
        createCustomModelSlot: name !== "default", key: "fixture", wire: "openai", nonStrictTools: true };
      if (name === "default") {
        for (const partial of [{ baseUrl: null }, { model: null }]) {
          for (const check of [customSlotTest, customSlotSave]) {
            assert.ok("refused" in check({ ...body, ...partial }, DEFAULT_CONFIG));
            assert.ok(!("refused" in check({ ...body, ...partial, nonStrictTools: false }, DEFAULT_CONFIG)));
          }
        }
      }
      const probe = customSlotTest(body, DEFAULT_CONFIG);
      assert.ok("profile" in probe && probe.profile.nonStrictTools);
      const saved = customSlotSave(body, DEFAULT_CONFIG);
      assert.ok(saved.changes);
      const slots = savedCustomSlots(saved.changes.customModelSlots);
      const config = { ...DEFAULT_CONFIG, provider: "custom", customModelSlot: name, customModelSlots: slots,
        ...(name === "default" ? { model: body.model, baseUrl: body.baseUrl, wire: "openai" as const } : {}) };
      applyConfigEnv(config);
      assert.equal(visibleCustomSlots(config).find(s => s.name === name)?.nonStrictTools, true);
      const live = resolveProvider("custom");
      assert.equal(live.nonStrictTools, true);
      assert.equal(providerForChoice("custom:" + name, live).nonStrictTools, true);
      assert.equal(effectiveProviderFor({ model: "other" }, live).nonStrictTools, undefined);
      for (const change of [{ nonStrictTools: false }, { wire: "anthropic" }, { model: "other" }, { baseUrl: "https://other.test" }]) {
        const preview = customSlotTest({ customModelSlot: name, ...change }, config);
        assert.ok("profile" in preview && !preview.profile.nonStrictTools);
        const next = customSlotSave({ customModelSlot: name, ...change }, config);
        assert.ok(next.changes);
        assert.equal(next.changes.customModelSlots?.find(s => s.name === name)?.nonStrictTools, undefined);
      }
      resetConfigEnvForTests();
    }
  } finally { resetConfigEnvForTests(); }
});
