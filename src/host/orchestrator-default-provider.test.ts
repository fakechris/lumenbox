/**
 * An Orchestrator built without a provider runs on one fixed profile, whatever credentials the
 * shell happens to hold (INV-3006).
 *
 * It used to fall back to the first preset with a key in the environment. Every caller that
 * serves a person (the CLI, the web server, the improve loop) resolves its provider itself and
 * passes it in, so the fallback only ever reached tests — and there it made the result depend on
 * the shell: with a DeepSeek or MiniMax key exported, a test ran on a provider without prompt
 * caching, the host's context moved from the system prompt to the newest message, and a scripted
 * model that read the newest message answered differently.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { Orchestrator } from "./orchestrator.ts";
import { resolveProviderPreset } from "./provider.ts";
import { fakeModelReplying } from "./testing/fake-model.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const KEYS = ["DEEPSEEK_API_KEY", "MINIMAX_CODE_CN_API_KEY", "AGENTBOX_PROVIDER"] as const;

test("an Orchestrator given no provider does not choose one from the credentials in the environment", () => {
  const home = tempDir("agentbox-default-provider-");
  const previous = { home: process.env.AGENTBOX_HOME, ...Object.fromEntries(KEYS.map(key => [key, process.env[key]])) };
  process.env.AGENTBOX_HOME = home;
  process.env.DEEPSEEK_API_KEY = "x";
  process.env.MINIMAX_CODE_CN_API_KEY = "x";
  process.env.AGENTBOX_PROVIDER = "deepseek";
  try {
    const orchestrator = new Orchestrator({
      registry: new AgentRegistry(join(home, "agents")), useBox: false, inbox: null,
      mcp: null, hooks: null, extensions: null, pendingWork: null,
      client: fakeModelReplying([]),
    });
    const fixed = resolveProviderPreset("anthropic")!;
    assert.equal(orchestrator.provider.label, fixed.label);
    assert.equal(orchestrator.provider.model, fixed.model);
    assert.equal(orchestrator.provider.promptCaching, true, "the host's context stays in the system prompt");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      const name = key === "home" ? "AGENTBOX_HOME" : key;
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
