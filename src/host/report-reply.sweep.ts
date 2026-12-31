import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { AgentRegistry } from "../agents/registry.ts";
import { Inbox } from "../agents/inbox.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Orchestrator } from "./orchestrator.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { killReportHost } from "./testing/report-replay.ts";

useTempDirCleanup();

test("SIGKILL after reading a report before replying: the interrupted turn owns recovery, not the reminder", async () => {
  const root = tempDir("report-before-reply-"), agents = join(root, "agents");
  const owner = new AgentRegistry(agents).create({ name: "Ada" }).id;
  killReportHost(root, owner, "before-reply");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  const calls: string[] = [];
  const start = () => new Orchestrator({
    registry: new AgentRegistry(agents), useBox: false, mcp: null, hooks: null, extensions: null,
    client: fakeModel(({ params }) => {
      calls.push(JSON.stringify(params.messages));
      return { id: "reply", type: "message", role: "assistant", model: "test", content: [{ type: "text", text: "Verified figures." }],
        stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 5, output_tokens: 2 } } as never;
    }),
  });
  try {
    const host = start(), focus = host.bus.workAttention!;
    const before = focus.get(owner, "main")!;
    assert.equal(before.wait, "interrupted");
    assert.equal(new Inbox(join(root, "inbox.jsonl")).pending().length, 0);
    assert.equal(host.bus.recover(), 0);
    assert.equal(host.resumeInterrupted().resumed, 1);
    await host.settle();
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /Internal report reminder/);
    assert.equal(focus.byId(before.id)?.status, "answered");
    const again = start();
    again.bus.recover();
    assert.equal(again.resumeInterrupted().resumed, 0);
    await again.settle();
    const history = again.registry.readTranscript(owner, "main") as { forkReceipts?: { message: string }[]; text?: string }[];
    assert.deepEqual(history.flatMap(entry => entry.forkReceipts ?? []).map(r => r.message), ["walk-receipt"]);
    assert.equal(history.filter(e => e.text === "Verified figures.").length, 1);
    assert.equal(calls.length, 1);
  } finally {
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
  }
});
