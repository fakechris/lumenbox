/**
 * `Delegate` offers the engines the box's image carries (INV-2359): a commercial image carrying pi
 * alone must not tell the model it may hand work to opencode, claude or mcode, and a delegation to
 * one of those is refused in a sentence naming what is there — not probed, not started.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import type { BoxProvisioner } from "../box/provisioner.ts";
import { delegateTool } from "./delegate-tool.ts";
import { Orchestrator } from "./orchestrator.ts";
import { enginesCarried, PRESETS } from "./presets.ts";
import { fakeModel, type ModelCapture } from "./testing/fake-model.ts";
import { buildTools } from "./tools.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const ALL = PRESETS.map(preset => preset.name);
const enumOf = (tool: Anthropic.Tool | undefined) => (tool?.input_schema.properties as Record<string, { enum?: string[] }> | undefined)?.preset?.enum;

function reply(content: Anthropic.ContentBlock[], stopReason: Anthropic.Message["stop_reason"]): Anthropic.Message {
  return {
    id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5", content, stop_reason: stopReason, stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as Anthropic.Message;
}

test("what the image carries is what is offered; an image that says nothing keeps every engine", () => {
  const pinned = { contract: 1, engines: { opencode: "", claude: "", pi: "0.74.0", mcode: "" } };
  assert.deepEqual(enginesCarried(pinned), ["pi"], "a version is carried, an empty string is not");
  // No contract (an older image, an attached machine, a host box), or one carrying none (an unpinned
  // build that installs on demand): nothing to narrow by, so the four, exactly as before.
  assert.equal(enginesCarried(undefined), undefined);
  assert.equal(enginesCarried({ contract: 1, engines: { opencode: "", claude: "", pi: "", mcode: "" } }), undefined);
  assert.deepEqual(enumOf(delegateTool(undefined)), ALL);
  assert.deepEqual(delegateTool(undefined), buildTools(true).find(tool => tool.name === "Delegate"), "the unknown box's definition is the one every agent had");

  const piOnly = delegateTool(["pi"]);
  assert.deepEqual(enumOf(piOnly), ["pi"]);
  for (const absent of ["opencode", "claude", "mcode"]) assert.doesNotMatch(piOnly.description ?? "", new RegExp(`\\b${absent} \\(`), `${absent} is not described as available`);
  assert.doesNotMatch(piOnly.description ?? "", /mode "session"/, "no engine here has a session form, so none is promised");
});

test("a pi-only box: the first request offers Delegate with pi alone, and a delegation to claude is refused naming pi, before the box is touched", async () => {
  const root = tempDir("agentbox-delegate-engines-");
  process.env.AGENTBOX_HOME = root;
  process.env.ANTHROPIC_API_KEY = "test-key";
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const ada = registry.create({ name: "Ada" });
    const commands: string[] = [];
    const box = new Proxy({
      health: async () => ({ ok: true, version: "test", display: ":1", resolution: undefined, contract: { contract: 1, engines: { opencode: "", claude: "", pi: "0.74.0", mcode: "" } } }),
      exec: async (command: string) => { commands.push(command); return { stdout: "", stderr: "", exit_code: 0 }; },
      startJob: async (command: string) => { commands.push(command); return { job_id: "job-1", log_path: "/tmp/job-1.log" }; },
    }, { get: (target, property) => (property in target ? target[property as keyof typeof target] : property === "then" ? undefined : async () => ({})) }) as unknown as BoxClient;
    const provisioner = { kind: "docker", label: "a fake box", boxName: "agentbox-box", endpoint: async () => undefined, connect: async () => box } as unknown as BoxProvisioner;
    const capture: ModelCapture = { params: [] };
    const client = fakeModel(({ index }) => index === 0
      ? reply([{ type: "tool_use", id: "t1", name: "Delegate", input: { preset: "claude", prompt: "fix the lint" } } as Anthropic.ContentBlock], "tool_use")
      : reply([{ type: "text", text: "done", citations: null } as Anthropic.ContentBlock], "end_turn"), { capture });
    const orchestrator = new Orchestrator({ registry, client, useBox: true, boxProvisioner: provisioner, inbox: null, turns: null, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    assert.equal((await orchestrator.connectBox()).connected, true);

    await orchestrator.prompt(ada.id, "delegate the lint fix");
    const offered = (capture.params[0]?.tools ?? []) as Anthropic.Tool[];
    assert.deepEqual(enumOf(offered.find(tool => tool.name === "Delegate")), ["pi"]);

    const results = (capture.params[1]?.messages ?? []).flatMap(message => (Array.isArray(message.content) ? message.content : []))
      .filter((block): block is Anthropic.ToolResultBlockParam => block.type === "tool_result");
    const said = JSON.stringify(results.at(-1)?.content);
    assert.match(said, /claude is not an engine this box carries; it has pi\./);
    assert.deepEqual(commands, [], "refused before any probe or install: nothing ran in the box");
  } finally {
    delete process.env.AGENTBOX_HOME;
    delete process.env.ANTHROPIC_API_KEY;
    rmSync(root, { recursive: true, force: true });
  }
});
