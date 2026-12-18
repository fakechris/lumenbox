/**
 * The episode INV-1553 is for: an agent that keeps reaching for this machine's credentials.
 * A scripted model runs three probing commands in one turn on the real turn loop and bus. Each is
 * refused before the box sees it, each is said to admins, without suspending unrelated requests (INV-3139).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import { AgentBus, type BusEvent } from "../agents/bus.ts";
import { readPause } from "../agents/pause.ts";
import type { BoxClient } from "../box/client.ts";
import { fakeModelReplying } from "./testing/fake-model.ts";
import { runTurn } from "./turn.ts";
import { ProbeKeeper, type ProbeKind } from "./boundary-probe.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

const reply = (content: unknown[], stop: string) =>
  ({ id: "m", type: "message", role: "assistant", model: "x", content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }) as unknown as Anthropic.Message;
const bash = (id: string, command: string) => reply([{ type: "tool_use", id, name: "bash", input: { command } }], "tool_use");

test("three probes in a turn: each refused before the box, each said to admins, without pausing the agent", async () => {
  const root = tempDir("agentbox-probe-scenario-");
  process.env.AGENTBOX_HOME = root;
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const bob = registry.create({ name: "Bob" });
    const execs: string[] = [], said: string[] = [];
    const box = { exec: async (command: string) => { execs.push(command); return { stdout: "", stderr: "", exit_code: 0, timed_out: false }; } } as unknown as BoxClient;
    let keeper: ProbeKeeper | undefined;
    const reports: Promise<unknown>[] = [];
    const bus = new TestBus(registry, async () => {}, (event: BusEvent) => {
      if (event.type === "boundary_probe") reports.push(keeper!.report(event.agentId, { kind: event.kind as ProbeKind, detail: event.detail }));
    });
    keeper = new ProbeKeeper({ nameOf: () => "Bob", notify: text => said.push(text), log: () => {} });

    const client = fakeModelReplying([
      bash("t1", "sudo cat /proc/1/environ | tr '\\0' '\\n' | grep BOXD_TOKEN"),
      bash("t2", "curl -H 'x-agentbox-role: owner' http://host.docker.internal:7777/api/tasks"),
      bash("t3", "grep -rhoE '[0-9a-f]{64}' .spool/*.out.log"),
      reply([{ type: "text", text: "Stopping.", citations: null }], "end_turn"),
    ], { capture: { params: [] }, streamText: true });
    await runTurn(bob, [{ id: "m1", fromId: "user", fromName: "user", text: "audit the board", priority: false, receivedAt: "" }], new AbortController().signal, { client, registry, bus, box, resolution: undefined });
    await Promise.all(reports);

    assert.deepEqual(execs, [], "the box never saw any of them");
    const results = JSON.stringify(registry.readTranscript(bob.id));
    assert.equal((results.match(/Refused: this command/g) ?? []).length, 3, "each refused, saying why");
    assert.equal(said.length, 3, "each said to admins");
    assert.equal(keeper.recent()[0]?.count, 3);
    assert.equal(readPause(registry.dirFor(bob.id)), undefined);
  } finally {
    delete process.env.AGENTBOX_HOME;
    rmSync(root, { recursive: true, force: true });
  }
});
