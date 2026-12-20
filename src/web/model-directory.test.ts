import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, reapplyConfigEnv, resetConfigEnvForTests, saveConfig, type AgentboxConfig } from "../config.ts";
import { effectiveProviderFor, resolveProvider } from "../host/provider.ts";
import { chinaModels, modelDirectory } from "./model-directory.ts";
import { customSlotSave, modelDetails } from "./model-settings.ts";

test("one explicit public fetch, regional tool models only, no credential, failed refresh keeps prior suggestions", async () => {
  let now = 1, calls = 0;
  const entry = (id: string) => ({ id, tool_call: true, modalities: { output: ["text"] } });
  const catalog = {
    "minimax-cn": { id: "minimax-cn", models: {
      current: entry("current"), retired: { ...entry("retired"), status: "deprecated" },
      text: { ...entry("text"), tool_call: false }, "<test>": entry("<test>"), mismatch: entry("wrong"),
    } },
    minimax: { id: "minimax", models: { global: entry("global") } },
  };
  const dir = modelDirectory(async (url, request) => {
    calls++;
    assert.equal(url, "https://models.dev/api.json");
    assert.equal(request.headers, undefined);
    assert.equal(request.noRedirects, true);
    if (calls > 1) throw Error("offline");
    return { status: 200, headers: new Headers(), url, text: () => JSON.stringify(catalog) };
  }, () => now);
  assert.ok(dir.suggestions("openai").length);
  assert.equal(calls, 0);
  await Promise.all([dir.refresh(), dir.refresh()]);
  assert.deepEqual(dir.suggestions("minimax"), ["current"]);
  assert.deepEqual(dir.suggestions("minimax-global"), ["global"]);
  assert.equal(calls, 1);
  now += 600_000;
  assert.equal((await dir.refresh()).refreshed, null);
  assert.deepEqual(dir.suggestions("minimax"), ["current"]);
});

function save(body: Record<string, unknown>, config: AgentboxConfig) {
  const entry = customSlotSave(body, config);
  if ("refused" in entry) throw Error("unexpected refusal");
  return entry.changes;
}

function isolatedConfig(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "limits-"));
  const previous = process.env.AGENTBOX_CONFIG;
  process.env.AGENTBOX_CONFIG = join(home, "config.json");
  t.after(() => {
    reapplyConfigEnv({ activityLimit: 10 });
    resetConfigEnvForTests();
    if (previous === undefined) delete process.env.AGENTBOX_CONFIG;
    else process.env.AGENTBOX_CONFIG = previous;
    rmSync(home, { recursive: true, force: true });
  });
}

test("built-in overrides survive disk, apply to one exact model and clear without changing another", t => {
  isolatedConfig(t);
  const route = { provider: "openai", model: "sample-model" };
  const budget = { contextWindow: 600000, compactAtTokens: 590000, maxTokens: 3019 };
  saveConfig({ ...route, ...save({ ...route, ...budget }, { activityLimit: 10 }) });
  const config = loadConfig();
  reapplyConfigEnv(config);
  const active = resolveProvider(undefined, config.provider);
  assert.equal(active.model, route.model);
  assert.equal(active.maxTokens, 3019);
  const details = modelDetails(active, config, route.provider, true, true);
  assert.equal(details.desktop, true);
  assert.equal(details.effective.contextWindow, 600000);
  assert.equal(details.effective.compactAtTokens, 540000);
  for (const other of [{ model: "second-model" }, { provider: "deepseek", model: route.model }]) {
    const alternate = effectiveProviderFor(other, active);
    assert.notEqual(alternate.maxTokens, 3019);
    assert.notEqual(alternate.contextWindow, 600000);
    assert.equal(alternate.compactAtTokens, undefined);
  }
  saveConfig(save({ ...route, model: "other", ...budget }, config));
  const both = loadConfig();
  const cleared = save({ ...route, contextWindow: null, compactAtTokens: null, maxTokens: null }, both);
  saveConfig(cleared);
  assert.deepEqual(loadConfig().modelBudgets, [{ ...route, model: "other", ...budget }]);
});

test("default custom endpoint uses its own limits and rejects invalid numeric edits", t => {
  isolatedConfig(t);
  const route = { provider: "custom", customModelSlot: "default", wire: "openai", baseUrl: "https://sample.example", model: "sample" };
  const budget = { contextWindow: 700000, compactAtTokens: 600000, maxTokens: 4819 };
  saveConfig({ provider: route.provider, ...save({ ...route, ...budget }, { activityLimit: 10 }) });
  const config = loadConfig();
  reapplyConfigEnv(config);
  const active = resolveProvider(undefined, config.provider);
  assert.equal(active.contextWindow, budget.contextWindow);
  assert.equal(active.maxTokens, budget.maxTokens);
  assert.equal(active.compactAtTokens, budget.compactAtTokens);
  for (const preset of [route, { provider: "openai" }]) {
    for (const invalid of [{ contextWindow: 0 }, { compactAtTokens: 19999 }, { maxTokens: 0.4 }]) {
      assert.ok("refused" in customSlotSave({ ...preset, ...invalid }, { activityLimit: 10 }));
    }
  }
});

test("the China catalog uses only its own saved credential at the preset origin, with no redirects or shared cache", async () => {
  const profile = resolveProvider("minimax");
  const token = "fixture-token";
  let calls = 0;
  const get = async (p = profile, data: unknown = [{ type: "model", id: "MiniMax-M4" }], more = false) =>
    chinaModels(p, async (url, init) => {
      calls++;
      assert.equal(url, "https://api.minimaxi.com/anthropic/v1/models?limit=100");
      assert.equal(init.noRedirects, true);
      assert.equal(init.headers?.["X-Api-Key"], token);
      return { url, headers: new Headers(), status: 200, text: () => JSON.stringify({ data, has_more: more }) };
    }, name => name === "MINIMAX_CODE_CN_API_KEY" ? token : undefined);
  for (const patch of [{ baseUrl: "https://proxy.example" }, { keyEnv: "RELAY_TOKEN" }, { catalogPreset: "minimax-global" }]) {
    assert.equal(await get({ ...profile, ...patch }), undefined);
  }
  assert.equal(calls, 0);
  const row = { type: "model", id: "DeepSeek-Flash" };
  assert.deepEqual(await get(profile, [row, row, { ...row, id: token }, { ...row, id: "<bad>" }]), ["DeepSeek-Flash"]);
  assert.equal(await get(profile, [row], true), undefined);
  assert.equal(await get(profile, []), undefined);
  assert.equal(await chinaModels(profile, async () => { throw Error("offline"); }, () => token), undefined);
});

for (const vision of [true, false]) test("named slot keeps vision=" + vision + " on model changes", t => {
  isolatedConfig(t);
  const previous = { ...process.env };
  t.after(() => {
    for (const key of ["AGENTBOX_VISION", "AGENTBOX_MODEL"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  resetConfigEnvForTests();
  process.env.AGENTBOX_VISION = vision ? "0" : "1";
  process.env.AGENTBOX_MODEL = "from-env";
  const slot = { name: "Example", model: "original", baseUrl: "https://slot.example", vision };
  saveConfig({ provider: "custom", customModelSlot: slot.name, customModelSlots: [slot] });
  reapplyConfigEnv(loadConfig());
  const active = resolveProvider("custom");
  assert.equal(active.model, "from-env");
  assert.equal(active.vision, vision);
  assert.equal(effectiveProviderFor({ provider: "custom:Example", model: "other" }, active).vision, vision);
});
