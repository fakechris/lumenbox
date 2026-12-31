/** When the agent's provider is out of usage the turn goes on with a fallback, and comes back after (INV-1578). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import { AgentBus } from "../agents/bus.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { runTurn, type TurnEvent } from "./turn.ts";
import { gateClient, ProviderRests } from "./provider-rest.ts";
import { canAnswer, FallbackRuntimes, fallbackNames, nextFallback, switchLine, type Runtime } from "./provider-fallback.ts";
import { accountFor, resolveProvider, resolveProviderPreset, type ProviderProfile } from "./provider.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ModelCalls } from "./model-calls.ts";
import { TurnSources } from "./usage-source.ts";
import { otlpTracer } from "./trace.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

const TOKEN_PLAN_2056 = Object.assign(new Error('429 {"type":"error","error":{"type":"rate_limit_error","message":"已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)"}}'), { status: 429 });
const reply = (text: string): Anthropic.Message => ({ id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", stop_sequence: null, content: [{ type: "text", text, citations: null }], usage: { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }) as unknown as Anthropic.Message;
const primary: ProviderProfile = { ...resolveProvider("anthropic"), label: "MiniMax (China)", model: "MiniMax-M3.1-Flash", baseUrl: "https://api.minimaxi.com/anthropic" };
const backup: ProviderProfile = { ...resolveProvider("anthropic"), label: "Backup", model: "backup-model", baseUrl: "https://backup.example" };
const ask = (text: string) => [{ id: `m-${text}`, fromId: "user", fromName: "user", text, priority: false, receivedAt: "" }];

test("a custom fallback uses its configured model while named presets keep their defaults", t => {
  const previous = process.env.AGENTBOX_MODEL;
  process.env.AGENTBOX_MODEL = "custom-model";
  t.after(() => { if (previous === undefined) delete process.env.AGENTBOX_MODEL; else process.env.AGENTBOX_MODEL = previous; });
  const names = fallbackNames(["custom", "compatible", "openai"], undefined, primary);
  const cache = new FallbackRuntimes(assert.fail, () => fakeModel(() => reply("ok")));
  const runtimes = cache.for(names);
  assert.equal(cache.for(names)[0], runtimes[0]);
  cache.clear();
  assert.notEqual(cache.for(names)[0], runtimes[0], "settings changes retire cached fallback clients");
  assert.deepEqual(runtimes.map(runtime => runtime.provider.model), ["custom-model", "custom-model", resolveProviderPreset("openai")!.model]);
});

test("scenario: the plan runs out mid-work; the round finishes on the fallback, the chat says so, spend is the fallback's; after the reset the agent is back on its own", async () => {
  const root = tempDir("agentbox-fallback-");
  const previousHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  try {
    let clock = Date.parse("2026-11-04T09:00:00Z");
    const rests = new ProviderRests({ now: () => clock });
    let exhausted = true, primaryCalls = 0, backupCalls = 0;
    const capture = { params: [] as Anthropic.MessageCreateParams[] };
    const primaryClient = gateClient(fakeModel(() => { primaryCalls++; if (exhausted) throw TOKEN_PLAN_2056; return reply("Back on MiniMax."); }, { capture }), "minimax-acct", primary.label, rests);
    const fallbacks: Runtime[] = [{ client: fakeModel(() => { backupCalls++;
      const answer = reply("Done on the backup.");
      answer.usage.cache_read_input_tokens = 11;
      answer.usage.cache_creation_input_tokens = 5;
      return answer; }, { capture }), provider: backup }];
    const registry = new AgentRegistry(join(root, "agents"));
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const rows: { provider: string; model: string; outputTokens: number }[] = [];
    const calls = new ModelCalls(join(root, "calls"));
    const usage = { calls, sources: new TurnSources(), record: (row: { provider: string; model: string; outputTokens: number }) => rows.push(row), notePromptCache: () => undefined, noteAnomaly: () => {} } as never;
    const events: TurnEvent[] = [];
    const traces: Record<string, string>[] = [];
    const tracer = otlpTracer("http://collector:4318", { fetchImpl: async (_, init) => {
      for (const span of JSON.parse(String(init?.body)).resourceSpans[0].scopeSpans[0].spans) {
        traces.push(Object.fromEntries(span.attributes.map(({ key, value }: { key: string; value: object }) => [key, Object.values(value)[0]])));
      }
      return new Response("");
    } });
    const deps = { tracer, client: primaryClient, provider: primary, fallbacks, registry, bus, box: undefined, resolution: undefined, usage, onEvent: (event: TurnEvent) => events.push(event) };

    await runTurn(ada, ask("summarise today"), new AbortController().signal, deps as never);
    await tracer.flush();
    assert.deepEqual(traces.map(t => [t["gen_ai.request.model"], t["gen_ai.provider.name"], t["agentbox.attempt"]]),
      [[primary.model, "minimax", "1"], [backup.model, "backup", "2"]]);
    const local = calls.read(ada.id, traces[0]!["agentbox.conversation"]!, traces[0]!["agentbox.turn_id"]!).calls;
    assert.deepEqual(local.map(row => [row.model, row.result?.status, row.id]),
      [[primary.model, "failed", traces[0]!["agentbox.call_id"]], [backup.model, "completed", traces[1]!["agentbox.call_id"]]]);
    // What was said is filed under the attempt that said it (INV-3587): the one that failed in the same round has nothing under it.
    const said = (registry.readTranscript(ada.id) as { role?: string; text?: string; callId?: string }[]).filter(entry => entry.role === "assistant");
    assert.deepEqual(said.map(entry => [entry.text, entry.callId]), [["Done on the backup.", local[1]!.id]]);
    assert.equal(traces[1]!["gen_ai.usage.input_tokens"], "19");
    assert.equal(local[1]?.result?.input, 3);
    assert.deepEqual(rows[0], { ...rows[0], inputTokens: 3, cacheReadTokens: 11, cacheWriteTokens: 5 }, "the ledger still prices each token class separately");
    assert.equal(primaryCalls, 1, "MiniMax was asked once and not retried");
    assert.equal(backupCalls, 1, "the same round went to the backup");
    assert.match(JSON.stringify(registry.readTranscript(ada.id)), /Done on the backup/);
    const switched = events.filter(event => event.type === "retrying") as { detail: string }[];
    assert.equal(switched.length, 1);
    assert.match(switched[0]!.detail, /MiniMax \(China\) is out of usage; this turn continues on Backup.*backup-model/);
    assert.deepEqual(rows.map(row => [row.provider, (row as { fallbackFor?: string }).fallbackFor]), [["Backup", "MiniMax (China)"]], "spend is recorded under the provider that answered, marked as standing in");

    // While MiniMax rests, the next turn does not even ask it: refused at the gate, straight to the backup.
    await runTurn(ada, ask("and the next thing"), new AbortController().signal, deps as never);
    assert.equal(primaryCalls, 1);
    assert.equal(backupCalls, 2);

    // The plan resets; the next turn starts on MiniMax again, and stays there.
    exhausted = false;
    clock += 15 * 60_000 + 1;
    await runTurn(ada, ask("one more"), new AbortController().signal, deps as never);
    assert.equal(primaryCalls, 2);
    assert.equal(backupCalls, 2);
    assert.equal(rows.at(-1)?.provider, "MiniMax (China)");
    assert.equal((rows.at(-1) as { fallbackFor?: string }).fallbackFor, undefined);
    assert.deepEqual(capture.params.map(p => p.model), [primary.model, backup.model, backup.model, primary.model]);
    for (const request of capture.params) {
      const system = typeof request.system === "string" ? request.system : request.system?.map(b => b.text).join("\n") ?? "";
      assert.deepEqual(system.split("\n").filter(line => line.startsWith("Current model ID: ")),
        [`Current model ID: ${JSON.stringify(request.model)}`]);
      assert.ok(!system.includes(primary.baseUrl!));
    }
    assert.doesNotMatch(JSON.stringify(registry.readTranscript(ada.id)), /Current model ID:/);
    assert.match(JSON.stringify(registry.readTranscript(ada.id).at(-1)), /Back on MiniMax/);
  } finally {
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("each provider is tried at most once a turn; with every one out of usage the turn ends saying why", async () => {
  const root = tempDir("agentbox-fallback-all-");
  const previousHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  try {
    let calls = 0;
    const out = () => fakeModel(() => { calls++; throw TOKEN_PLAN_2056; });
    const second: ProviderProfile = { ...backup, label: "Second", model: "second-model" };
    const registry = new AgentRegistry(join(root, "agents"));
    const vic = registry.create({ name: "Vic" });
    const deps = { client: out(), provider: primary, fallbacks: [{ client: out(), provider: backup }, { client: out(), provider: second }, { client: out(), provider: backup }], registry, bus: new TestBus(registry, async () => {}), box: undefined, resolution: undefined };
    await assert.rejects(runTurn(vic, ask("anything"), new AbortController().signal, deps as never), /用量上限/);
    assert.equal(calls, 3, "MiniMax, Backup and Second once each; Backup listed twice is still tried once");
  } finally {
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("which fallbacks: the agent's own list wins, at most three, never the primary; a resting one is skipped; the line names the price when one is set", () => {
  const minimax = resolveProvider("minimax");
  assert.deepEqual(fallbackNames(["deepseek", "kimi"], ["glm"], minimax), ["deepseek", "kimi"]);
  assert.deepEqual(fallbackNames(undefined, ["glm", "deepseek", "kimi", "anthropic"], minimax), ["glm", "deepseek", "kimi"]);
  assert.deepEqual(fallbackNames(undefined, ["minimax", "deepseek"], minimax), ["deepseek"], "not the provider it falls back from");
  const rests = new ProviderRests();
  const a = { client: {} as Anthropic, provider: { ...backup, label: "A", keyEnv: "NO_SUCH_KEY_A" } };
  const b = { client: {} as Anthropic, provider: { ...backup, label: "B", keyEnv: "NO_SUCH_KEY_B" } };
  rests.failed("A|https://backup.example|nokey", "A", TOKEN_PLAN_2056);
  assert.equal(nextFallback([a, b], new Set(), rests)?.provider.label, "B", "A rests, so B");
  assert.equal(nextFallback([a, b], new Set([`B\0backup-model\0https://backup.example`]), rests), undefined, "B already tried");
  assert.match(switchLine(primary, backup, { "backup-model": { inputPerM: 0.27, outputPerM: 1.1 } }), /\$0\.27\/M in · \$1\.1\/M out/);
  assert.match(switchLine(primary, backup, {}), /no price configured/);
});

test("the fallback setting: admin only, presets only, at most three; the last day's fallback spend is summed per stand-in", async () => {
  const { fallbackRoute } = await import("../web/provider-fallback-routes.ts");
  let saved: string[] = [];
  const now = Date.parse("2026-11-05T02:00:00Z");
  const row = (at: string, provider: string, fallbackFor: string | undefined, input: number) => ({ seq: 1, at, agentId: "a", agentName: "Ada", provider, model: "m", round: 1, inputTokens: input, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, ...(fallbackFor ? { fallbackFor } : {}) });
  const deps = (body: Record<string, unknown>, admin = true) => ({
    refusedAdmin: () => !admin, record: () => {}, readJson: async () => body, names: () => saved, save: (names: string[]) => { saved = names; },
    presets: () => ["deepseek", "kimi", "glm", "anthropic"].map(name => ({ name, label: name, model: "m", hasKey: name !== "glm" })),
    usage: () => [row("2026-11-05T01:00:00Z", "deepseek", "MiniMax (China)", 100), row("2026-11-05T01:30:00Z", "deepseek", "MiniMax (China)", 50), row("2026-11-03T01:00:00Z", "deepseek", "MiniMax (China)", 999), row("2026-11-05T01:40:00Z", "MiniMax (China)", undefined, 7)] as never,
    now: () => now,
  });
  assert.equal((await fallbackRoute("GET /api/provider/fallbacks", deps({}, false)))?.status, 0, "refused to a non-admin");
  assert.equal((await fallbackRoute("POST /api/provider/fallbacks", deps({ names: ["deepseek", "nonsense"] })))?.status, 400);
  const posted = await fallbackRoute("POST /api/provider/fallbacks", deps({ names: ["deepseek", "kimi", "glm", "anthropic"] }));
  assert.deepEqual(saved, ["deepseek", "kimi", "glm"], "three at most, in order");
  const body = posted?.body as { lastDay: { provider: string; standingInFor: string; rounds: number; inputTokens: number }[]; presets: { hasKey: boolean }[] };
  assert.deepEqual(body.lastDay, [{ provider: "deepseek", standingInFor: "MiniMax (China)", rounds: 2, inputTokens: 150, outputTokens: 2 }], "only fallback rows, only the last day");
  assert.equal(body.presets.filter(preset => !preset.hasKey).length, 1);
});

test("a pre-upgrade Custom choice is durable on first boot and named fallbacks keep their endpoint", async t => {
  const { writeFileSync, readFileSync } = await import("node:fs");
  const { applyConfigEnv, reapplyConfigEnv, resetConfigEnvForTests, loadConfig, configPath, saveConfig } = await import("../config.ts");
  const { providerApiKey, effectiveProviderFor } = await import("./provider.ts");
  const { customSlotSave, fallbackPresets } = await import("../web/model-settings.ts");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = tempDir("custom-fallback-");
  t.after(() => {
    resetConfigEnvForTests();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
  });
  const slots = ["First", "Second"].map(name => ({ name, model: name, baseUrl: "https://" + name + ".example", key: "key-" + name, extra: "preserved" }));
  writeFileSync(configPath(), JSON.stringify({ provider: "custom", customModelSlot: "First", customModelSlots: slots }));
  applyConfigEnv(loadConfig());
  assert.equal(loadConfig().customModelSlots?.find(s => s.legacyAgents)?.name, "First");
  assert.match(readFileSync(configPath(), "utf8"), /preserved/);
  saveConfig({ customModelSlot: "Second" });
  resetConfigEnvForTests();
  const config = loadConfig();
  reapplyConfigEnv(config);
  const active = resolveProvider("custom");
  assert.equal(active.customModelSlot, "Second");
  assert.equal(effectiveProviderFor({ provider: "custom" }, active).customModelSlot, "First");
  const cache = new FallbackRuntimes(assert.fail, () => fakeModel(() => reply("ok")));
  const choices = ["custom", "custom:Second"];
  assert.deepEqual(fallbackNames(choices, undefined, active), ["custom"]);
  assert.deepEqual(cache.for(fallbackNames(undefined, choices, primary)).map(({ provider }) =>
    [provider.baseUrl, providerApiKey(provider.keyEnv)]), slots.map(s => [s.baseUrl, s.key]));
  assert.ok(fallbackPresets(active, config).some(p => p.name === "custom:First"));
  for (const name of ["custom", "custom:First"]) {
    const deletion = { deleteCustomModelSlot: "First" };
    assert.ok("refused" in customSlotSave(deletion, config, [{ profile: { fallbackProviders: [name] } }]));
    assert.ok("refused" in customSlotSave(deletion, { ...config, fallbackProviders: [name] }));
  }
});

test("whether a turn may begin: a clear account needs no call; a rest that is over is asked about once; only a usage answer says no (INV-3403)", async () => {
  let clock = 0;
  const rests = new ProviderRests({ now: () => clock });
  const own = resolveProviderPreset("minimax")!, spare = resolveProviderPreset("anthropic")!;
  const spent = Object.assign(new Error("Token Plan (2056)"), { status: 429 });
  const asked: string[] = [];
  const ready = (error?: Error, held: string[] = [], providers = [own, spare]) => canAnswer(providers, rests, async p => { asked.push(p.label); if (error) throw error; }, label => held.includes(label) ? new Error("held") : undefined);
  assert.equal(await ready(), true);
  rests.failed(accountFor(own), own.label, spent);
  assert.equal(await ready(), true, "the fallback answers");
  assert.equal(await ready(undefined, [spare.label]), false, "resting, and the other one held");
  assert.deepEqual(asked, []);
  clock = 15 * 60_000;
  assert.equal(await ready(spent, [], [own]), false);
  assert.equal(await ready(Object.assign(new Error("bad request"), { status: 400 }), [], [own]), true, "not about usage: the turn says it");
  assert.equal(await ready(undefined, [], [own]), true);
  assert.deepEqual(asked, [own.label, own.label, own.label]);
});

test("a non-GPT fallback receives only the active tools after a GPT callback hits its limit", async () => {
  const registry = new AgentRegistry(join(tempDir("agentbox-fallback-"), "agents"));
  const ada = registry.create({ name: "Ada" });
  const capture = { params: [] as Anthropic.MessageCreateParams[] };
  const client = fakeModel(() => { throw TOKEN_PLAN_2056; }, { capture });
  const fallback = fakeModel(() => reply("Received."), { capture });
  await runTurn(ada, [{ ...ask("Work finished")[0]!, fromId: "system" }], new AbortController().signal, {
    client, registry, bus: new TestBus(registry, async () => {}), box: undefined, resolution: undefined,
    provider: { ...resolveProvider("openai"), model: "gpt-6.1-terra" },
    fallbacks: [{ client: fallback, provider: backup }],
  });
  const [first, retry] = capture.params;
  assert.ok(first && retry && "allowedToolNames" in first);
  assert.ok(first.tools?.some(t => "name" in t && t.name === "Tell"));
  assert.deepEqual(retry.tools?.map(t => "name" in t ? t.name : undefined), first.allowedToolNames);
  assert.ok(!("allowedToolNames" in retry));
});
