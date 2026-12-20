import assert from "node:assert/strict";
import { test } from "node:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { saveConfig, loadConfig } from "../config.ts";
import { agentModelSettings } from "../web/model-settings.ts";
import { fallbackRoute } from "../web/provider-fallback-routes.ts";
import { chatModels, selectedRuntime } from "./chat-model.ts";
import { resolveProviderPreset } from "./provider.ts";
import { fallbackNames, FallbackRuntimes } from "./provider-fallback.ts";

test("sharing names an exact pair and revoking it stops new selections and warm backups (INV-3325)", async () => {
  const old = process.env.AGENTBOX_HOME, dir = mkdtempSync(join(tmpdir(), "model-choices-"));
  process.env.AGENTBOX_HOME = dir;
  try {
    const active = resolveProviderPreset("openai")!;
    const first = 'shared:["openai","example-a"]', second = 'shared:["openai","example-b"]';
    const write = (sharedModels: unknown[], names: string[] = [], admin = true) => fallbackRoute("POST /api/provider/fallbacks", {
      refusedAdmin: () => !admin, record: () => {}, readJson: async () => ({ names, sharedModels }),
      shared: () => loadConfig().sharedModels ?? [], names: () => loadConfig().fallbackProviders ?? [], save: (fallbackProviders, sharedModels) => { saveConfig({ fallbackProviders, sharedModels }); },
      presets: () => [{ name: "openai", label: "Example", model: active.model, hasKey: true }], usage: () => [],
    });
    assert.deepEqual(chatModels(active, false), []);
    assert.equal((await write([first], [], false))?.status, 0);
    for (const rows of [[first,first], ["openai"], ['shared:["other","example"]'], ['shared:["openai","../../bad"]']]) {
      assert.equal((await write(rows))?.status, 400);
    }
    assert.deepEqual(chatModels(active, false), []);
    assert.equal((await write([first, second], [second]))?.status, 200);
    assert.deepEqual(chatModels(active, false).map(row => row.id), [first, second]);
    const selected = selectedRuntime(active, first);
    assert.equal(selected.model, "example-a");
    assert.notEqual(active.model, "example-a");
    assert.deepEqual(fallbackNames([first, second], undefined, selected), [second]);
    const runtime = new FallbackRuntimes(() => {}, () => ({} as never));
    assert.equal(runtime.for([second], selected)[0]?.provider.model, "example-b");
    assert.equal(agentModelSettings({ provider: "openai" }, active, false).refused?.code, "agent-model-admin");
    assert.equal(agentModelSettings({ fallbackProviders: ["openai"] }, active, false).status, 403);
    assert.equal(agentModelSettings({ model: "changed" }, active, false).status, 403);
    assert.deepEqual(agentModelSettings({ name: "Ada", model: "same" }, active, false, { model: "same" }), {});
    assert.equal((await write([], [second]))?.status, 400);
    assert.equal((await write([]))?.status, 200);
    assert.throws(() => selectedRuntime(active, first), /no longer shared/);
    assert.deepEqual(runtime.for([second], active), []);
    assert.deepEqual(fallbackNames([second], ["deepseek"], active), []);
    assert.equal(selectedRuntime(active), active);
  } finally {
    if (old === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = old;
    rmSync(dir, { recursive: true, force: true });
  }
});
