import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { fixturePrompt } from "../testing/admission.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ModelCalls, observeAside } from "./model-calls.ts";
import { workReviewer } from "./work-brief.ts";
import { resolveProvider } from "./provider.ts";
import { Orchestrator } from "./orchestrator.ts";
import { fakeModel } from "./testing/fake-model.ts";

useTempDirCleanup();

test("work brief observes the actual abort source even when the SDK wraps the reason", async () => {
  const calls = new ModelCalls(join(tempDir("aside-index-"), "calls"));
  const scope = { calls, agentId: "a", conversation: "main", turnId: "t" };
  const provider = resolveProvider("anthropic");
  const stop = new AbortController();
  const host = {
    policy: { check: () => ({ allow: true }) },
    runtimeOf: () => ({ provider, client: { messages: { create: async (_params: unknown, options: { signal: AbortSignal }) => {
      stop.abort(new Error("stopped"));
      assert.ok(options.signal.aborted);
      throw new Anthropic.APIUserAbortError();
    } } } }),
  };
  const review = workReviewer(host as never, { id: "a", profile: { name: "Ada" } } as never, undefined, stop.signal);
  await assert.rejects(review("system", "prompt", Object.assign(() => assert.fail(), { scope })), /stopped/);
  const deadline = new AbortController();
  const run = () => Promise.reject(new Anthropic.APIUserAbortError());
  deadline.abort(new DOMException("elapsed", "TimeoutError"));
  await assert.rejects(observeAside(scope, "brief", provider, run, deadline.signal));
  await assert.rejects(observeAside(scope, "brief", provider, run, new AbortController().signal));
  const late = Object.assign(new Error("upstream"), { status: 500 });
  await assert.rejects(observeAside(scope, "brief", provider, () => Promise.reject(late), deadline.signal));
  assert.equal(calls.read("a", "main", "t").calls.at(-1)?.result?.failure, "transient");
  assert.deepEqual(calls.read("a", "main", "t").calls.map(row => [row.purpose, row.result?.status]),
    [["brief", "cancelled"], ["brief", "timeout"], ["brief", "failed"], ["brief", "failed"]]);
});

test("selection and automatic review are each indexed and billed on the initiating turn", async t => {
  const home = tempDir("aside-turn-");
  const previous: NodeJS.ProcessEnv = { AGENTBOX_HOME: process.env.AGENTBOX_HOME, AGENTBOX_AUTO_REVIEW: process.env.AGENTBOX_AUTO_REVIEW };
  process.env.AGENTBOX_HOME = home;
  process.env.AGENTBOX_AUTO_REVIEW = "enforce";
  t.after(() => {
    for (const key of ["AGENTBOX_HOME", "AGENTBOX_AUTO_REVIEW"]) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  });
  const registry = new AgentRegistry(join(home, "agents"));
  const ada = registry.create({ name: "Ada" });
  registry.appendMemoryRecords(ada.id, Array.from({ length: 12 }, (_, i) => ({
    at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), kind: "fact" as const, text: `FACT-${i} ${"detail ".repeat(60)}`,
  })));
  const reply = (text: string) => ({
    id: "m", type: "message", role: "assistant", model: "sample", content: [{ type: "text", text }],
    stop_reason: "end_turn", usage: { input_tokens: 7, output_tokens: 3 },
  }) as unknown as Anthropic.Message;
  const client = fakeModel(({ index }) => index ? reply("done") : ({
    ...reply(""), stop_reason: "tool_use",
    content: [{ type: "tool_use", id: "reviewed", name: "SendToAgent", input: { agent: "unavailable", message: "check" } }],
  } as Anthropic.Message), { create: ({ index }) => reply(index === 0 ? '{"selected":[1]}' : '{"verdict":"BLOCK","reason":"not requested"}') });
  const host = new Orchestrator({ registry, provider: resolveProvider("anthropic"), client, useBox: false, inbox: null, turns: null });
  await host.prompt(ada.id, "Which detail matters?", undefined, fixturePrompt(undefined, {}));
  const rows = host.usage.since(0, 100);
  const turn = rows.find(r => r.kind === "turn")!.turnId!;
  const indexed = host.usage.calls.read(ada.id, "main", turn).calls;
  for (const purpose of ["select", "review"]) {
    assert.equal(rows.filter(r => r.kind === purpose && r.turnId === turn).length, 1, purpose);
    assert.deepEqual(indexed.filter(r => r.purpose === purpose).map(r => [r.result?.status, r.result?.input]), [["completed", 7]]);
  }
});
