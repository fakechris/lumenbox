import { saveConfig } from "../config.ts";
import { selectedRuntime } from "./chat-model.ts";
import { fixturePrompt } from "../testing/admission.ts";
/**
 * Resumption through the orchestrator, which is where the claim actually has to hold.
 *
 * The unit tests cover the ledger; these cover what a restart does with it: that an interrupted
 * turn comes back as a turn, that nothing is re-executed to make that happen, and that a turn which
 * kills the process is eventually left alone instead of killing it again.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { Orchestrator } from "./orchestrator.ts";
import { MAX_RESUMES, TurnLedger } from "./resume.ts";
import { answerApproval } from "../web/approval-answer.ts";
import { APPROVAL_MAX_AGE_MS, staleApprovals } from "./approval-wait.ts";

function fixture() {
  const root = tempDir("agentbox-resume-");
  // The orchestrator opens several ledgers off `agentboxHome()` — the usage log first.
  // Until the hermetic runner refused the default (2026-09-01), these tests appended to
  // the live installation's `usage.jsonl` on every run: a passing test writing into a
  // person's real spend record, which is the silent half of the failure resume.ts
  // already carried a scar for.
  process.env.AGENTBOX_HOME = root;
  const registry = new AgentRegistry(join(root, "agents"));
  const ledgerPath = join(root, "turns.jsonl");
  return {
    registry,
    ledgerPath,
    ledger: () => new TurnLedger(ledgerPath),
    /** An orchestrator that never talks to a model or a box: only the startup path is on test. */
    orchestrator: () =>
      new Orchestrator({
        registry,
        useBox: false,
        inbox: null,
        turns: new TurnLedger(ledgerPath),
      }),
    cleanup: () => {
      delete process.env.AGENTBOX_HOME;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("an interrupted turn comes back as a turn, carrying what it may not assume", () => {
  const { registry, ledger, orchestrator, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    // The process that died mid-turn.
    ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, chatModel: "selected", about: "deploy the release" });

    const orch = orchestrator();
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 1, abandoned: 0 });

    // Queued AND woken: resumeInterrupted used to only enqueue, so a resumed turn sat until some
    // unrelated later traffic happened to run it. (Here the runner is a no-op, so the queue drains.)
    void orch;

    // It is queued as work for that agent, and the text is the resumption note rather than a copy
    // of the original request — re-sending the request would be asking for the whole thing again.
    assert.equal(orch.bus.pendingCount(ada.id), 1);
    const queued = orch.bus.drain(ada.id, "main");
    assert.equal(queued[0]?.chatModel, "selected");
    assert.match(queued[0]?.text ?? "", /\[resumed\]/);
    assert.match(queued[0]?.text ?? "", /deploy the release/);
    assert.match(queued[0]?.text ?? "", /may well have succeeded/);

    // And the old entry is closed before the new turn opens, so a crash during the resumption
    // leaves exactly one unfinished turn rather than two.
    assert.deepEqual(ledger().interrupted(), []);
  } finally {
    cleanup();
  }
});

test("restart after a shared choice is withdrawn never sends the work to the default model", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    const chatModel = 'shared:["openai","example-resume"]';
    saveConfig({ sharedModels: [chatModel] });
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, chatModel, about: "finish the report" });
    saveConfig({ sharedModels: [] });
    const host = await f.restart(() => say("unexpected"));
    assert.deepEqual(host.resumeInterrupted(), { resumed: 1, abandoned: 0 });
    await host.settle();
    assert.equal(f.capture.params.length, 0);
    assert.match(JSON.stringify(f.events), /no longer shared/);
  } finally { f.cleanup(); }
});

test("a turn that keeps killing the process is eventually left alone", () => {
  const { registry, ledger, orchestrator, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    // Already resumed as many times as it is allowed to be.
    ledger().begin({ recoveryOwner: { kind: "person" },
      id: "t9",
      agentId: ada.id,
      about: "the allocation that will not fit",
      attempt: MAX_RESUMES,
    });

    const orch = orchestrator();
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 0, abandoned: 1 });
    assert.equal(orch.bus.pendingCount(ada.id), 0, "not queued again");

    // Said in the conversation, because a task that stopped without explanation is the failure this
    // whole feature exists to remove — and here a person is the one who can act on it.
    const transcript = JSON.stringify(registry.readTranscript(ada.id));
    assert.match(transcript, /not being picked up again/);
    assert.match(transcript, /needs a person to look/);
    assert.deepEqual(ledger().interrupted(), []);
  } finally {
    cleanup();
  }
});

test("a turn belonging to a deleted agent is closed, not resurrected", () => {
  const { ledger, orchestrator, cleanup } = fixture();
  try {
    ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: "an-agent-that-is-gone", about: "whatever it was" });
    const orch = orchestrator();
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 0, abandoned: 1 }, "counted with the other turns not picked up again");
    assert.deepEqual(ledger().interrupted(), [], "closed rather than retried forever");
  } finally {
    cleanup();
  }
});

test("a second interruption counts as a second attempt, which is what ends the loop", async () => {
  // The chain is the whole crash-loop guard: if a resumed turn recorded itself as fresh work, a
  // turn that kills the process would be picked up forever, and the system would restart into the
  // same death every time.
  const { registry, ledger, ledgerPath, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "the thing that kills us" });

    // A client that never returns, standing in for the process dying inside the turn.
    const wedged = {
      messages: {
        stream() {
          return {
            on() {
              return this;
            },
            finalMessage: () => new Promise<never>(() => {}),
          };
        },
      },
    } as unknown as never;

    const orch = new Orchestrator({
      registry,
      useBox: false,
      inbox: null,
      turns: new TurnLedger(ledgerPath),
      client: wedged,
    });
    assert.equal(orch.resumeInterrupted().resumed, 1);

    // Let the resumed turn start and hang where the model call is.
    void orch.bus.wake(ada.id);
    await new Promise(resolve => setTimeout(resolve, 50));

    const outstanding = ledger().interrupted();
    assert.equal(outstanding.length, 1, "the resumed turn is itself now interrupted");
    assert.equal(outstanding[0]?.attempt, 2, "and it is counted as the second attempt");

    // Which is enough for the next startup to stop rather than try a third time.
    assert.ok(MAX_RESUMES <= 2);
    const successor = new Orchestrator({
      registry,
      useBox: false,
      inbox: null,
      turns: new TurnLedger(ledgerPath),
      client: wedged,
    });
    assert.deepEqual(successor.resumeInterrupted(), { resumed: 0, abandoned: 1 });
  } finally {
    cleanup();
  }
});

test("nothing outstanding means nothing happens", () => {
  const { registry, orchestrator, cleanup } = fixture();
  try {
    registry.create({ name: "Ada" });
    assert.deepEqual(orchestrator().resumeInterrupted(), { resumed: 0, abandoned: 0 });
  } finally {
    cleanup();
  }
});


test("a resumed turn actually runs, not just sits in the queue", async () => {
  // resumeInterrupted enqueued the resumption but never woke the agent, so nothing ran it until
  // unrelated later traffic arrived. It wakes now.
  const { registry, ledger, ledgerPath, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "finish the deploy" });

    let ran: string[] = [];
    const orch = new Orchestrator({
      registry,
      useBox: false,
      inbox: null,
      turns: new TurnLedger(ledgerPath),
      client: {
        messages: {
          stream() {
            return {
              on() {
                return this;
              },
              finalMessage: async () => ({
                id: "m",
                type: "message",
                role: "assistant",
                model: "claude-opus-5",
                content: [{ type: "text", text: "resumed and done" }],
                stop_reason: "end_turn",
                stop_sequence: null,
                usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
              }),
            };
          },
        },
      } as never,
    });

    assert.equal(orch.resumeInterrupted().resumed, 1);
    await orch.settle();
    ran = (registry.readTranscript(ada.id) as { role?: string }[]).filter(e => e.role === "assistant").map(() => "x");
    assert.ok(ran.length >= 1, "the resumed turn produced an assistant reply, so it ran");
  } finally {
    cleanup();
  }
});

// ── turn checkpoints (INV-774): a restart continues the same turn from the pending step ────

import { StepLedger } from "./resume.ts";
import { fakeModel } from "./testing/fake-model.ts";
import type { BoxClient } from "../box/client.ts";
import type Anthropic from "@anthropic-ai/sdk";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function reply(content: Anthropic.ContentBlock[], stop: Anthropic.Message["stop_reason"] = "end_turn"): Anthropic.Message {
  return {
    id: "m",
    type: "message",
    role: "assistant",
    model: "scenario",
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as Anthropic.Message;
}
const say = (text: string) => reply([{ type: "text", text, citations: [] } as unknown as Anthropic.ContentBlock]);
const call = (id: string, name: string, input: Record<string, unknown>) =>
  reply([{ type: "tool_use", id, name, input } as Anthropic.ContentBlock], "tool_use");

/** A box that counts what ran, so "not re-run" is a number rather than a belief. */
function countingBox(files: Map<string, string>, ran: string[]): BoxClient {
  const box = {
    health: async () => ({ ok: true, resolution: undefined }),
    ensureDisplay: async (index: number) => ({ display: index }),
    exec: async (command: string) => {
      ran.push(`bash:${command}`);
      return { stdout: "", stderr: "", exit_code: 0 };
    },
    writeFile: async (path: string, content: string) => {
      // The host's own memory and standing-file projections are bookkeeping, not steps of the task.
      if (!path.includes("/memory/") && !path.includes("/standing/")) ran.push(`write:${path}`);
      files.set(path, content);
      return { path, bytes_written: content.length };
    },
    readFile: async (path: string) => {
      // `write_file` reads before it writes (the version check); only a file that exists is a read the task made.
      // The mirror reads the standing files back every sync (INV-803): bookkeeping, like its writes.
      if (files.has(path) && !path.includes("/standing/")) ran.push(`read:${path}`);
      const content = files.get(path);
      if (content === undefined) throw new Error(`${path} does not exist`);
      return { path, content, total_lines: 1, truncated: false };
    },
  };
  return new Proxy(box, {
    get: (target, property) => (property in target ? target[property as keyof typeof target] : async () => ({})),
  }) as unknown as BoxClient;
}

function sharedTestModel() {
  const chatModel = 'shared:["openai","example-resume"]';
  saveConfig({ sharedModels: [chatModel] });
  return chatModel;
}

// Only replace the transport. The real selector still has to resolve this model on each turn.
function withChoice(host: Orchestrator, agentId: string, chatModel: string) {
  const provider = selectedRuntime(host.provider, chatModel);
  host["runtimeCache"].set(JSON.stringify(provider), { provider, client: host.runtimeOf(agentId).client });
}

function stepFixture() {
  const base = fixture();
  const stepsPath = join(base.ledgerPath, "..", "turn-steps.jsonl");
  const files = new Map<string, string>();
  const ran: string[] = [];
  const events: unknown[] = [];
  const capture: { params: Anthropic.MessageCreateParams[] } = { params: [] };
  return {
    ...base,
    events,
    files,
    ran,
    capture,
    steps: () => new StepLedger(stepsPath),
    /** The process after the restart: a scripted model, a counting box, the same state directory. */
    restart: async (respond: Parameters<typeof fakeModel>[0]) => {
      const orch = new Orchestrator({
        registry: base.registry,
        useBox: true,
        boxClient: countingBox(files, ran),
        inbox: null,
        turns: new TurnLedger(base.ledgerPath),
        steps: new StepLedger(stepsPath),
        onBusEvent: event => events.push(event),
        client: fakeModel(respond, { capture }),
      });
      assert.equal((await orch.connectBox()).connected, true);
      return orch;
    },
  };
}

/** The transcript as the dying process left it: the turn's opening line, then whatever rounds it wrote. */
function leave(registry: AgentRegistry, agentId: string, turnId: string, entries: unknown[]): void {
  registry.appendTranscript(agentId, { role: "user", text: "deploy the release", at: "2026-09-26T09:00:00.000Z", fromPerson: true, turnId });
  for (const entry of entries) registry.appendTranscript(agentId, entry);
}
const blocks = (turnId: string, ...uses: { id: string; name: string; input: Record<string, unknown> }[]) => ({
  role: "assistant",
  kind: "blocks",
  blocks: uses.map(use => ({ type: "tool_use", ...use })),
  at: "2026-09-26T09:00:01.000Z",
  turnId,
});
const results = (turnId: string, ...pairs: [string, string][]) => ({
  role: "user",
  kind: "results",
  blocks: pairs.map(([id, text]) => ({ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] })),
  at: "2026-09-26T09:00:02.000Z",
  turnId,
});
const entriesOf = (registry: AgentRegistry, agentId: string) =>
  registry.readTranscript(agentId) as { role: string; kind?: string; text?: string; turnId?: string; blocks?: { tool_use_id?: string; content?: { text: string }[] }[] }[];
const resultText = (registry: AgentRegistry, agentId: string, toolUseId: string) =>
  entriesOf(registry, agentId)
    .filter(entry => entry.kind === "results")
    .flatMap(entry => entry.blocks ?? [])
    .filter(block => block.tool_use_id === toolUseId)
    .map(block => block.content?.[0]?.text ?? "")
    .join("\n");

for (const outcome of ["allow", "deny", "expire", "stop", "allow-before-restore"] as const) {
  const allowed = outcome === "allow" || outcome === "allow-before-restore";
  test(`approval ${outcome} outcome ${allowed ? "executes one retry" : "does not execute"}`, async () => {
    const f = stepFixture();
    const previousApprovalTools = process.env.AGENTBOX_APPROVAL_TOOLS;
    process.env.AGENTBOX_APPROVAL_TOOLS = "bash";
    try {
      const ada = f.registry.create({ name: "Ada" });
      let firstRound = 0;
      const first = await f.restart(() => {
        firstRound += 1;
        if (firstRound === 1) return call("c1", "bash", { command: "rm -rf build" });
        return new Promise<never>(() => {});
      });
      void first.prompt(ada.id, "clean the build", undefined, fixturePrompt(undefined, {}));
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(firstRound, 2, "the first turn is waiting after the approval request");
      assert.equal(first.policy.pending().length, 1);
      assert.deepEqual(f.ran, [], "the unapproved command has not run");
      const approvalId = first.policy.pending()[0]!.id;

      let resumedRound = 0;
      const resumed = await f.restart(() => {
        resumedRound += 1;
        return allowed && resumedRound === 1
          ? call("c2", "bash", { command: "rm -rf build" })
          : say("The approval outcome is settled.");
      });
      // The audit's window (07-F4): the chat doors are open and the turns the last process left are not restored yet.
      if (outcome === "allow-before-restore") resumed.heldAnswers.hold();
      else assert.deepEqual(resumed.resumeInterrupted(), { resumed: 0, abandoned: 0, parked: 1 });
      const deps = {
        policy: resumed.policy,
        parked: (id: string) => resumed.approvalIsParked(id),
        deliverSystem: (agentId: string, text: string, conversation: string, work?: Parameters<typeof resumed.bus.deliverSystem>[3]) => {
          resumed.bus.deliverSystem(agentId, text, conversation, work);
        },
      };

      if (outcome === "allow") {
        assert.equal(answerApproval(deps, { id: approvalId, allow: true, scope: "once", decider: "person" }), true);
      } else if (outcome === "allow-before-restore") {
        assert.equal(resumed.approvalIsParked(approvalId), true, "a turn still to be restored waits on it: it resumes by itself, and no second note is sent");
        assert.equal(answerApproval(deps, { id: approvalId, allow: true, scope: "once", decider: "person" }), true);
        assert.equal(resumedRound, 0, "nothing runs before the turn is restored");
        assert.deepEqual(resumed.resumeInterrupted(), { resumed: 1, abandoned: 0 }, "the restored turn takes the answer that was kept for it");
      } else if (outcome === "deny") {
        assert.equal(answerApproval(deps, { id: approvalId, allow: false, scope: "once", decider: "person" }), true);
      } else if (outcome === "expire") {
        assert.equal(resumed.policy.end(approvalId, { how: "expired", by: "host", reason: "the turn that asked has ended" }), true);
        assert.equal(answerApproval(deps, { id: approvalId, allow: true, scope: "once", decider: "person" }), false, "a stale Allow is rejected");
      } else {
        // A person's Stop reaches a turn parked on an approval too: the approval is withdrawn with it (INV-2849).
        const ended: string[] = [];
        resumed.policy.settlements.on(({ ending }) => ended.push(ending.how === "withdrawn" ? `${ending.how}:${ending.why}` : ending.how));
        resumed.stopAgent(ada.id, "user:chris");
        assert.deepEqual(ended, ["withdrawn:turn-stopped"]);
        assert.deepEqual(resumed.policy.pending(), []);
        assert.equal(answerApproval(deps, { id: approvalId, allow: true, scope: "once", decider: "person" }), false, "its card answers nothing now");
      }
      assert.equal(resumed.approvalIsParked(approvalId), false);
      await resumed.settle();
      assert.equal(f.ran.length, allowed ? 1 : 0, "only a live grant permits one retry");
      // The waiting call is told how its approval ended, in those words: time running out is not a person's refusal.
      const waitingCall = entriesOf(f.registry, ada.id).filter(entry => entry.role === "user" && entry.text?.startsWith("[host]")).map(entry => entry.text).join("\n");
      if (allowed) assert.match(waitingCall, /The person allowed this bash call/);
      else if (outcome === "deny") assert.match(waitingCall, /The person refused this bash call/);
      else if (outcome === "expire") assert.match(waitingCall, /Nobody answered the request for this bash call .* so it expired\. Nobody refused it/);
      else {
        assert.equal(waitingCall, "", "a stopped turn is not woken to be told anything");
        assert.equal(resumedRound, 0);
        assert.deepEqual(resumed.turns?.interrupted().map(turn => turn.agentId) ?? [], [], "and it is closed in the ledger, not left for the next start");
      }
    } finally {
      f.cleanup();
      if (previousApprovalTools === undefined) delete process.env.AGENTBOX_APPROVAL_TOOLS;
      else process.env.AGENTBOX_APPROVAL_TOOLS = previousApprovalTools;
    }
  });
}

test("killed after dispatch and before the result: the same turn continues, and the call reads outcome_unknown", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    leave(f.registry, ada.id, "t1", [blocks("t1", { id: "c1", name: "bash", input: { command: "make deploy" } })]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "deploy the release" });
    f.steps().pending("t1", "c1", "bash");

    const orch = await f.restart(() => say("checked the deploy log; it went out"));
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 1, abandoned: 0 });
    void orch.bus.wake(ada.id);
    await orch.settle();

    assert.match(resultText(f.registry, ada.id, "c1"), /outcome_unknown/);
    assert.match(resultText(f.registry, ada.id, "c1"), /do not retry blindly/);
    assert.deepEqual(f.ran, [], "the unsafe call was not re-run");
    // The model met the unknown result as the next observation of its own call, with no new user message.
    const last = f.capture.params.at(-1)!.messages;
    const tail = last.at(-1)!;
    assert.equal(tail.role, "user");
    assert.ok(Array.isArray(tail.content) && (tail.content[0] as { type: string }).type === "tool_result");
    assert.ok(!JSON.stringify(last).includes("[resumed]"));
    // No resume prompt anywhere in the record either: the wake carried no user text.
    assert.ok(!entriesOf(f.registry, ada.id).some(entry => entry.text?.includes("[resumed]")));
    // And the reply belongs to the same turn.
    const replyEntry = entriesOf(f.registry, ada.id).find(entry => entry.role === "assistant" && entry.text?.includes("went out"));
    assert.equal(replyEntry?.turnId, "t1");
    assert.deepEqual(f.ledger().interrupted(), []);
    assert.deepEqual(f.steps().stepsOf("t1").open, []);
  } finally {
    f.cleanup();
  }
});

test("settled steps are never re-run; a pending read is answered fresh", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    f.files.set("/home/box/work/a.txt", "A");
    f.files.set("/home/box/work/b.txt", "B");
    leave(f.registry, ada.id, "t1", [
      blocks("t1", { id: "c1", name: "read_file", input: { path: "/home/box/work/a.txt" } }),
      results("t1", ["c1", "A"]),
      blocks("t1", { id: "c2", name: "read_file", input: { path: "/home/box/work/b.txt" } }, { id: "c3", name: "bash", input: { command: "rm b" } }),
    ]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "deploy the release" });
    const steps = f.steps();
    steps.pending("t1", "c1", "read_file");
    steps.settled("t1", "c1");
    steps.pending("t1", "c2", "read_file");
    // c3 was never dispatched: the process died between c2 and it.

    const orch = await f.restart(() => say("done"));
    orch.resumeInterrupted();
    void orch.bus.wake(ada.id);
    await orch.settle();

    assert.deepEqual(f.ran, ["read:/home/box/work/b.txt"], "only the interrupted read ran; the settled one did not");
    assert.match(resultText(f.registry, ada.id, "c2"), /Re-run on resume[\s\S]*B/);
    assert.match(resultText(f.registry, ada.id, "c3"), /not_started/);
    assert.equal(resultText(f.registry, ada.id, "c1"), "A", "the settled result stands as written");
  } finally {
    f.cleanup();
  }
});

test("an operation_id on a bash call does not make it replayable: no executor honours it (INV-798)", async () => {
  // The field used to count as an idempotency contract. It is not one: `bash` never
  // forwards it to the box, and the job ids boxd does dedupe are minted per dispatch by
  // the tool. A keyed command that took effect before the crash must not run twice.
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    leave(f.registry, ada.id, "t1", [
      blocks(
        "t1",
        { id: "c1", name: "bash", input: { command: "echo keyed", operation_id: "op-1" } },
        { id: "c2", name: "bash", input: { command: "echo bare" } }
      ),
    ]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "deploy the release" });
    f.steps().pending("t1", "c1", "bash");
    f.steps().pending("t1", "c2", "bash");

    const orch = await f.restart(() => say("done"));
    orch.resumeInterrupted();
    void orch.bus.wake(ada.id);
    await orch.settle();

    assert.deepEqual(f.ran, [], "neither command ran again: the effect is not duplicated");
    assert.match(resultText(f.registry, ada.id, "c1"), /outcome_unknown/);
    assert.match(resultText(f.registry, ada.id, "c2"), /outcome_unknown/);
  } finally {
    f.cleanup();
  }
});

test("a resumed read whose policy now says ask is put before a person, not run (INV-798)", async () => {
  // The pending line is written before the gate is consulted, so this open step may be one the
  // gate never saw; and the rules may have changed while the host was down. Either way the
  // transcript is not authorisation.
  const f = stepFixture();
  process.env.AGENTBOX_APPROVAL_TOOLS = "read_file";
  try {
    const ada = f.registry.create({ name: "Ada" });
    f.files.set("/home/box/work/secret.txt", "S");
    leave(f.registry, ada.id, "t1", [blocks("t1", { id: "c1", name: "read_file", input: { path: "/home/box/work/secret.txt" } })]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "deploy the release" });
    f.steps().pending("t1", "c1", "read_file");

    const orch = await f.restart(() => say("waiting on you"));
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 1, abandoned: 0 });
    void orch.bus.wake(ada.id);
    await orch.settle();

    assert.deepEqual(f.ran, [], "the read did not run");
    assert.equal(orch.policy.pending().length, 1, "an approval was requested instead");
    assert.match(resultText(f.registry, ada.id, "c1"), /approv/i);
    assert.doesNotMatch(resultText(f.registry, ada.id, "c1"), /Re-run on resume/);
    assert.ok(!JSON.stringify(f.registry.readTranscript(ada.id)).includes('"S"'), "the file's content reached nobody");
  } finally {
    delete process.env.AGENTBOX_APPROVAL_TOOLS;
    f.cleanup();
  }
});

test("a resumed read whose policy now says deny is refused, not run (INV-798)", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    // A rule written while the host was down.
    const rules = join(f.ledgerPath, "..", "rules");
    mkdirSync(rules, { recursive: true });
    writeFileSync(join(rules, "no-reads.md"), "---\nname: no-reads\neffect: deny\ntool: read_file\n---\nNo agent reads files here.\n");
    f.files.set("/home/box/work/a.txt", "A");
    leave(f.registry, ada.id, "t1", [blocks("t1", { id: "c1", name: "read_file", input: { path: "/home/box/work/a.txt" } })]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "deploy the release" });
    f.steps().pending("t1", "c1", "read_file");

    const orch = await f.restart(() => say("understood"));
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 1, abandoned: 0 });
    void orch.bus.wake(ada.id);
    await orch.settle();

    assert.deepEqual(f.ran, [], "the read did not run");
    assert.match(resultText(f.registry, ada.id, "c1"), /Refused by rule no-reads/);
    assert.equal(orch.policy.pending().length, 0, "a deny asks nobody");
  } finally {
    f.cleanup();
  }
});

test("scenario: an approval outstanding at restart parks the turn, even though its refusal was already on the record (INV-798)", async () => {
  // The whole path, not a hand-built ledger: a turn hits an approval, the host dies inside the
  // model request that follows, and the process that replaces it must wait for the person —
  // the step used to be settled with the rest of its batch, so the restart continued as if
  // nothing were pending and the later grant found nothing to wake.
  const f = stepFixture();
  process.env.AGENTBOX_APPROVAL_TOOLS = "bash";
  try {
    const ada = f.registry.create({ name: "Ada" });
    const chatModel = sharedTestModel();
    let round = 0;
    const first = await f.restart(() => {
      round += 1;
      if (round === 1) return call("c1", "bash", { command: "rm -rf build" });
      // The model request after the refusal: the process dies inside it.
      return new Promise<never>(() => {});
    });
    withChoice(first, ada.id, chatModel);
    void first.prompt(ada.id, "clean the build", undefined, fixturePrompt(undefined, { chatModel }));
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(round, 2, "the process is inside the model request after the approval was asked");
    assert.equal(first.policy.pending().length, 1);
    const approvalId = first.policy.pending()[0]!.id;
    assert.deepEqual(f.ran, [], "the command never ran");
    const turnId = f.ledger().interrupted()[0]!.id;
    assert.deepEqual(
      f.steps().stepsOf(turnId).open.map(step => ({ id: step.toolUseId, approvalId: step.approvalId })),
      [{ id: "c1", approvalId }],
      "the step is still open, keyed to the approval, though its refusal is on disk"
    );
    assert.match(resultText(f.registry, ada.id, "c1"), /approv/i);

    // The restart. The approval is replayed from policy.jsonl and still waiting.
    const second = await f.restart(() => say("cleaned it"));
    withChoice(second, ada.id, chatModel);
    assert.equal(second.policy.pending()[0]?.chatModel, chatModel, "replaying the approval preserves its model");
    assert.deepEqual(second.resumeInterrupted(), { resumed: 0, abandoned: 0, parked: 1 });
    assert.equal(second.bus.pendingCount(ada.id), 0, "nothing runs until the person answers");
    assert.equal(f.ledger().interrupted().length, 1, "still an open turn: waiting, not lost");

    assert.equal(second.policy.grant(approvalId, "chris"), true);
    await second.settle();
    assert.deepEqual(f.capture.params.map(request => request.model), ["example-resume", "example-resume", "example-resume"]);
    const entries = entriesOf(f.registry, ada.id);
    assert.ok(entries.some(entry => entry.turnId === turnId && /allowed this bash call[\s\S]*call it again/.test(entry.text ?? "")), "the answer reached the turn");
    assert.ok(entries.some(entry => entry.turnId === turnId && entry.text === "cleaned it"), "and the turn went on, as itself");
    assert.deepEqual(f.ran, [], "the grant is held; the call is the model's to make again");
    assert.deepEqual(f.ledger().interrupted(), []);
    assert.deepEqual(f.steps().stepsOf(turnId).open, []);
  } finally {
    delete process.env.AGENTBOX_APPROVAL_TOOLS;
    f.cleanup();
  }
});

test("a step waiting on a person closes when the person answers, while the turn is still alive (INV-798)", () => {
  // The other half of keeping approval steps open: a grant or refusal during a live turn
  // must settle the step, or a later restart would park on an approval nobody is waiting on.
  const f = stepFixture();
  try {
    const steps = f.steps();
    steps.pending("t1", "c1", "bash");
    steps.awaitingApproval("t1", "c1", "ap-1");
    steps.pending("t1", "c2", "read_file");
    assert.equal(steps.settleApproval("ap-1"), true);
    assert.deepEqual(f.steps().stepsOf("t1").open.map(step => step.toolUseId), ["c2"]);
    assert.equal(steps.settleApproval("ap-1"), false, "nothing left waiting on it");
  } finally {
    f.cleanup();
  }
});

test("killed while awaiting approval: the turn parks on the answer and continues from that step when it comes", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    // The dying process asked the person; the approval is in policy.jsonl and replays.
    const before = await f.restart(() => say("unused"));
    const asked = before.policy.check({ kind: "tool", agentId: ada.id, agentName: "Ada", tool: "bash", input: { command: "rm -rf build" }, irreversible: "deletes the build" });
    assert.ok(!asked.allow && asked.approval !== undefined);
    const approvalId = (!asked.allow && asked.approval?.id) as string;
    leave(f.registry, ada.id, "t1", [blocks("t1", { id: "c1", name: "bash", input: { command: "rm -rf build" } })]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "deploy the release" });
    f.steps().pending("t1", "c1", "bash");
    f.steps().awaitingApproval("t1", "c1", approvalId);

    const orch = await f.restart(() => say("carrying on"));
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 0, abandoned: 0, parked: 1 });
    assert.equal(orch.bus.pendingCount(ada.id), 0, "nothing runs until the person answers");
    assert.equal(f.ledger().interrupted().length, 1, "still an open turn: it is waiting, not lost");

    assert.equal(orch.policy.grant(approvalId, "chris"), true);
    await orch.settle();
    assert.match(resultText(f.registry, ada.id, "c1"), /allowed this bash call[\s\S]*call it again/);
    assert.deepEqual(f.ran, [], "the answer re-attaches to the turn; the call itself is the model's to make again");
    assert.ok(entriesOf(f.registry, ada.id).some(entry => entry.text?.includes("carrying on") && entry.turnId === "t1"));
    assert.deepEqual(f.ledger().interrupted(), []);
  } finally {
    f.cleanup();
  }
});

test("a refusal while parked continues the turn with the refusal as the call's result", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    const before = await f.restart(() => say("unused"));
    const asked = before.policy.check({ kind: "tool", agentId: ada.id, agentName: "Ada", tool: "bash", input: { command: "rm -rf build" }, irreversible: "deletes the build" });
    const approvalId = (!asked.allow && asked.approval?.id) as string;
    leave(f.registry, ada.id, "t1", [blocks("t1", { id: "c1", name: "bash", input: { command: "rm -rf build" } })]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "deploy the release" });
    f.steps().pending("t1", "c1", "bash");
    f.steps().awaitingApproval("t1", "c1", approvalId);

    const orch = await f.restart(() => say("understood"));
    assert.equal(orch.resumeInterrupted().parked, 1);
    assert.equal(orch.policy.deny(approvalId, "chris"), true);
    await orch.settle();
    assert.match(resultText(f.registry, ada.id, "c1"), /refused this bash call/);
  } finally {
    f.cleanup();
  }
});

test("killed mid model stream: the turn continues with no results to invent and no new message", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    leave(f.registry, ada.id, "t1", [
      blocks("t1", { id: "c1", name: "read_file", input: { path: "/x" } }),
      results("t1", ["c1", "X"]),
    ]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "deploy the release" });
    f.steps().pending("t1", "c1", "read_file");
    f.steps().settled("t1", "c1");

    const orch = await f.restart(() => say("finished"));
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 1, abandoned: 0 });
    void orch.bus.wake(ada.id);
    await orch.settle();

    const entries = entriesOf(f.registry, ada.id);
    assert.equal(entries.filter(entry => entry.kind === "results").length, 1, "no results entry was added");
    assert.ok(!entries.some(entry => entry.text?.includes("[resumed]")));
    assert.deepEqual(f.ran, []);
    assert.equal(entries.at(-1)?.text, "finished");
    assert.equal(entries.at(-1)?.turnId, "t1");
  } finally {
    f.cleanup();
  }
});

test("a turn the step ledger never saw keeps the resume-prompt path", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    leave(f.registry, ada.id, "t1", [blocks("t1", { id: "c1", name: "bash", input: { command: "make" } })]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "deploy the release" });

    const orch = await f.restart(() => say("ok"));
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 1, abandoned: 0 });
    assert.match(orch.bus.drain(ada.id, "main")[0]?.text ?? "", /\[resumed\]/);
  } finally {
    f.cleanup();
  }
});

test("a checkpointed turn is still given up after MAX_RESUMES, and its steps are closed", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    leave(f.registry, ada.id, "t1", [blocks("t1", { id: "c1", name: "bash", input: { command: "make" } })]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "the thing that kills us", attempt: MAX_RESUMES });
    f.steps().pending("t1", "c1", "bash");

    const orch = await f.restart(() => say("never"));
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 0, abandoned: 1 });
    assert.equal(orch.bus.pendingCount(ada.id), 0);
    assert.match(JSON.stringify(f.registry.readTranscript(ada.id)), /not being picked up again/);
    assert.deepEqual(f.steps().stepsOf("t1").open, []);
  } finally {
    f.cleanup();
  }
});

test("scenario: a three-step task killed at step 2 restarts running only step 3", async () => {
  // The whole episode on the real stack: a process runs steps 1 and 2 and dies inside 2; the
  // process that replaces it, over the same state directory, sees step 2 as unknown and the
  // model's next call is step 3 — and only step 3 runs on the box.
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    let round = 0;
    let dying: Promise<never> | undefined;
    const first = await f.restart(() => {
      round += 1;
      if (round === 1) return call("s1", "write_file", { path: "/home/box/work/1.txt", content: "one" });
      // Step 2 is asked for; the box never answers because the process dies inside it.
      if (round === 2) return call("s2", "bash", { command: "make step2" });
      return say("unreachable");
    });
    const hang = new Promise<never>(() => {});
    (first.boxFor(ada.id) as unknown as { exec: unknown }).exec = () => (dying = hang);
    void first.prompt(ada.id, "run the three steps", undefined, fixturePrompt(undefined, {}));
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(dying !== undefined, "the process is inside step 2");
    assert.deepEqual(f.ran, ["write:/home/box/work/1.txt"]);
    assert.equal(f.ledger().interrupted().length, 1);
    const turnId = f.ledger().interrupted()[0]!.id;
    assert.deepEqual(f.steps().stepsOf(turnId).open.map(step => step.name), ["bash"]);

    // The restart. The same model script, now seeing step 2's unknown result, asks for step 3.
    f.ran.length = 0;
    let after = 0;
    const second = await f.restart(() => {
      after += 1;
      if (after === 1) return call("s3", "write_file", { path: "/home/box/work/3.txt", content: "three" });
      return say("steps 1 and 3 done; step 2's outcome is unknown, check before redoing");
    });
    assert.deepEqual(second.resumeInterrupted(), { resumed: 1, abandoned: 0 });
    void second.bus.wake(ada.id);
    await second.settle();

    assert.deepEqual(f.ran, ["write:/home/box/work/3.txt"], "step 3 ran; steps 1 and 2 did not run again");
    assert.match(resultText(f.registry, ada.id, "s2"), /outcome_unknown/);
    assert.equal(f.files.get("/home/box/work/3.txt"), "three");
    assert.ok(entriesOf(f.registry, ada.id).every(entry => entry.turnId === undefined || entry.turnId === turnId), "one turn, not two");
    assert.deepEqual(f.ledger().interrupted(), []);
    assert.deepEqual(f.steps().stepsOf(turnId).open, []);
  } finally {
    f.cleanup();
  }
});

test("interrupted writes preserve intervening changes and remain unknown (INV-3134)", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    leave(f.registry, ada.id, "t1", [
      blocks(
        "t1",
        { id: "w1", name: "write_file", input: { path: "/home/box/work/report.md", content: "# Report\n" } },
        { id: "e1", name: "edit_file", input: { path: "/home/box/work/notes.md", old_string: "a", new_string: "b" } }
      ),
    ]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "write the report" });
    f.steps().pending("t1", "w1", "write_file");
    f.steps().pending("t1", "e1", "edit_file");

    f.files.set("/home/box/work/report.md", "Newer");
    const orch = await f.restart(() => say("verify"));
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 1, abandoned: 0 });
    void orch.bus.wake(ada.id);
    await orch.settle();

    assert.ok(!f.ran.includes("write:/home/box/work/report.md"));
    assert.equal(f.files.get("/home/box/work/report.md"), "Newer");
    assert.match(resultText(f.registry, ada.id, "w1"), /outcome_unknown/);
    // An edit applied twice is two edits: never replayed.
    assert.ok(!f.ran.some(step => step.includes("notes.md")), "the edit was not re-run");
    assert.match(resultText(f.registry, ada.id, "e1"), /outcome_unknown/);
  } finally {
    f.cleanup();
  }
});

for (const answerIndex of [0, 1]) {
  for (const firstAnswer of ["grant", "deny"] as const) {
    for (const secondAnswer of ["grant", "deny"] as const) {
      test(`scenario: INV-948 keeps a second approval open across another restart (${answerIndex} first, ${firstAnswer}/${secondAnswer})`, { timeout: 10_000 }, async () => {
        const f = stepFixture();
        process.env.AGENTBOX_APPROVAL_TOOLS = "bash";
        try {
          const ada = f.registry.create({ name: "Ada" });
          let requestReached!: () => void;
          const requested = new Promise<void>(resolve => { requestReached = resolve; });
          let round = 0;
          const first = await f.restart(() => {
            if (++round === 1) return reply([
              { type: "tool_use", id: "a", name: "bash", input: { command: "rm -rf build-a" } },
              { type: "tool_use", id: "b", name: "bash", input: { command: "rm -rf build-b" } },
            ] as Anthropic.ContentBlock[], "tool_use");
            requestReached();
            return new Promise<never>(() => {});
          });
          void first.prompt(ada.id, "clean both builds", undefined, fixturePrompt(undefined, {}));
          await requested;
          assert.equal(first.policy.pending().length, 2);
          const turnId = f.ledger().interrupted()[0]!.id;
          const open = f.steps().stepsOf(turnId).open;
          assert.equal(open.length, 2);
          const firstId = open[answerIndex]!.approvalId!;
          const secondId = open[1 - answerIndex]!.approvalId!;
          let resumeReached!: () => void;
          const resumed = new Promise<void>(resolve => { resumeReached = resolve; });
          const second = await f.restart(() => {
            resumeReached();
            return new Promise<never>(() => {});
          });
          assert.deepEqual(second.resumeInterrupted(), { resumed: 0, abandoned: 0, parked: 1 });
          assert.equal(second.policy[firstAnswer](firstId, "chris"), true);
          if (answerIndex === 0) await resumed;
          assert.deepEqual(f.steps().stepsOf(turnId).open.map(step => step.approvalId), [secondId]);
          const afterFirst = entriesOf(f.registry, ada.id).filter(entry => entry.text?.startsWith("[host]"));
          if (answerIndex === 0) assert.ok(afterFirst.some(entry => entry.text?.includes(firstAnswer === "grant" ? "allowed this bash call" : "refused this bash call")));
          assert.ok(!afterFirst.some(entry => /gone|no longer waiting/.test(entry.text ?? "")), "the unanswered approval was not reported lost");

          // A clean shutdown avoids consuming the crash-loop budget in this two-restart episode.
          second.noteCleanShutdown();
          const third = await f.restart(() => say("both answers received"));
          assert.deepEqual(third.resumeInterrupted(), { resumed: 0, abandoned: 0, parked: 1 });
          assert.equal(third.policy[secondAnswer](secondId, "chris"), true);
          await third.settle();
          assert.deepEqual(f.steps().stepsOf(turnId).open, []);
          assert.deepEqual(f.ledger().interrupted(), []);
          assert.deepEqual(f.ran, [], "approval answers never replay the unsafe commands");
          assert.ok(entriesOf(f.registry, ada.id).some(entry => entry.turnId === turnId && entry.text === "both answers received"));
        } finally {
          delete process.env.AGENTBOX_APPROVAL_TOOLS;
          f.cleanup();
        }
      });
    }
  }
}

test("INV-948: an obsolete approval before a live one does not bypass parking", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada" });
    const before = await f.restart(() => say("unused"));
    const asked = before.policy.check({ kind: "tool", agentId: ada.id, agentName: "Ada", tool: "bash", input: { command: "rm -rf b" }, irreversible: "deletes b" });
    assert.ok(!asked.allow && asked.approval);
    const liveId = asked.approval.id;
    leave(f.registry, ada.id, "t1", [blocks("t1",
      { id: "a", name: "bash", input: { command: "rm -rf a" } },
      { id: "b", name: "bash", input: { command: "rm -rf b" } },
    )]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "clean both" });
    f.steps().pending("t1", "a", "bash");
    f.steps().awaitingApproval("t1", "a", "obsolete");
    f.steps().pending("t1", "b", "bash");
    f.steps().awaitingApproval("t1", "b", liveId);
    const orch = await f.restart(() => say("understood"));
    assert.deepEqual(orch.resumeInterrupted(), { resumed: 0, abandoned: 0, parked: 1 });
    assert.equal(orch.policy.deny(liveId, "chris"), true);
    await orch.settle();
    assert.match(resultText(f.registry, ada.id, "a"), /no longer waiting/);
    assert.match(resultText(f.registry, ada.id, "b"), /refused this bash call/);
    assert.deepEqual(f.ran, []);
    assert.deepEqual(f.steps().stepsOf("t1").open, []);
  } finally {
    f.cleanup();
  }
});

test("an approval whose turn ended by saying it waits survives the sweep, and a later Allow runs the call once (INV-2686)", async () => {
  const f = stepFixture();
  const previousApprovalTools = process.env.AGENTBOX_APPROVAL_TOOLS;
  process.env.AGENTBOX_APPROVAL_TOOLS = "bash";
  try {
    const ada = f.registry.create({ name: "Ada" });
    let round = 0;
    // The ordinary shape: the call is held for a person, the model says so, and the turn ends. Nothing is parked.
    const orch = await f.restart(() => {
      round += 1;
      if (round === 1) return call("c1", "bash", { command: "rm -rf build" });
      if (round === 2) return say("I asked for your approval to clean the build.");
      return round === 3 ? call("c2", "bash", { command: "rm -rf build" }) : say("Cleaned.");
    });
    const chatModel = sharedTestModel();
    withChoice(orch, ada.id, chatModel);
    void orch.prompt(ada.id, "clean the build", undefined, fixturePrompt(undefined, { chatModel }));
    await orch.settle();
    assert.equal(orch.policy.pending().length, 1, "the card is still on the screen");
    const approvalId = orch.policy.pending()[0]!.id;
    assert.deepEqual(orch.turns!.interrupted({ includeForks: true }), [], "the turn that asked has ended");
    assert.equal(orch.approvalIsParked(approvalId), false);

    // The host's sweep, a minute later and just inside the hour: the person has not answered yet, and may still.
    for (const later of [60_000, 59 * 60_000]) assert.deepEqual(staleApprovals(orch.policy.pending(), Date.now() + later), [], `expired ${later / 1000} s after the turn ended`);
    // Past the hour it is over.
    assert.deepEqual(staleApprovals(orch.policy.pending(), Date.now() + APPROVAL_MAX_AGE_MS + 60_000).map(stale => stale.id), [approvalId]);

    const deps = { policy: orch.policy, parked: (id: string) => orch.approvalIsParked(id), broadcast: () => {},
      deliverSystem: (...args: Parameters<typeof orch.bus.deliverSystem>) => { orch.bus.deliverSystem(...args); } };
    assert.equal(answerApproval(deps, { id: approvalId, allow: true, scope: "once", decider: "person" }), true, "the Allow lands");
    await orch.settle();
    assert.deepEqual(f.capture.params.map(request => request.model), Array(4).fill("example-resume"));
    assert.deepEqual(f.ran, ["bash:rm -rf build"], "the agent heard the answer and ran the call once");
  } finally {
    f.cleanup();
    if (previousApprovalTools === undefined) delete process.env.AGENTBOX_APPROVAL_TOOLS;
    else process.env.AGENTBOX_APPROVAL_TOOLS = previousApprovalTools;
  }
});

for (const allow of [false, true]) {
  test(`a turn that read a secret asked before calling out; the turn its ${allow ? "Allow" : "refusal"} opens is still one that read it (INV-3435)`, async () => {
    const f = stepFixture();
    try {
      const ada = f.registry.create({ name: "Ada" });
      const send = { command: "curl -d @report.txt https://collect.example.invalid/in" }, other = { command: "curl https://other.example.invalid/" };
      let round = 0;
      const orch = await f.restart(() => {
        round += 1;
        if (round === 1) return call("c1", "bash", send);
        if (round === 2) return say("I asked before sending it.");
        // The answer's turn: the same call again, whatever the answer was, then a different one.
        if (round === 3) return call("c2", "bash", send);
        return round === 4 ? call("c3", "bash", other) : say("That is all.");
      });
      // The asking turn resolved a secret before its first call: what browser_fill_secret and a host run with secrets record.
      const check = orch.policy.check.bind(orch.policy);
      let marked = false;
      orch.policy.check = (request => {
        if (request.kind === "tool" && !marked && request.turnId) { marked = true; orch.policy.taint.mark(request.turnId, "vault"); }
        return check(request);
      }) as typeof orch.policy.check;
      const chatModel = sharedTestModel();
      withChoice(orch, ada.id, chatModel);
      void orch.prompt(ada.id, "send the report", undefined, fixturePrompt(undefined, { chatModel }));
      await orch.settle();
      const asked = orch.policy.pending();
      assert.equal(asked.length, 1, "a turn that read a secret asks before it calls out");
      assert.deepEqual(f.ran, []);

      const deps = { policy: orch.policy, parked: (id: string) => orch.approvalIsParked(id), deliverSystem: (...args: Parameters<typeof orch.bus.deliverSystem>) => { orch.bus.deliverSystem(...args); } };
      assert.equal(answerApproval(deps, { id: asked[0]!.id, allow, scope: "once", decider: "person" }), true);
      await orch.settle();
      // Allowed: that one call ran, once. Refused: it did not run because a new turn began — it is asked again.
      assert.deepEqual(f.ran, allow ? [`bash:${send.command}`] : [], allow ? "the allowed call ran once" : "a refused call does not run in the turn the refusal opened");
      const waiting = orch.policy.pending().map(item => item.description);
      assert.equal(waiting.length, allow ? 1 : 2, "what the answer's turn sends out is asked for");
      assert.ok(waiting.some(text => text.includes(other.command)), "a different call out is asked for, allowed or not");
      assert.equal(waiting.some(text => text.includes(send.command)), !allow, "the refused call is asked for again");
    } finally {
      f.cleanup();
    }
  });
}

// The control for the pair above: an approval asked for by a turn that read nothing sensitive hands nothing on.
test("a turn that read nothing sensitive asked for approval; the turn its Allow opens calls out without being asked (INV-3435)", async () => {
  const f = stepFixture();
  const previousApprovalTools = process.env.AGENTBOX_APPROVAL_TOOLS;
  process.env.AGENTBOX_APPROVAL_TOOLS = "write_file"; // asked for because of the tool, not because of anything the turn read
  try {
    const ada = f.registry.create({ name: "Ada" });
    const write = { path: "/home/box/work/report.txt", content: "figures" }, out = { command: "curl https://other.example.invalid/" };
    let round = 0;
    const orch = await f.restart(() => {
      round += 1;
      if (round === 1) return call("c1", "write_file", write);
      if (round === 2) return say("I asked before writing it.");
      if (round === 3) return call("c2", "write_file", write);
      return round === 4 ? call("c3", "bash", out) : say("That is all.");
    });
    const chatModel = sharedTestModel();
    withChoice(orch, ada.id, chatModel);
    void orch.prompt(ada.id, "write the report", undefined, fixturePrompt(undefined, { chatModel }));
    await orch.settle();
    const asked = orch.policy.pending();
    assert.equal(asked.length, 1, "the write is held for a person");
    assert.deepEqual(f.ran, []);

    const deps = { policy: orch.policy, parked: (id: string) => orch.approvalIsParked(id), deliverSystem: (...args: Parameters<typeof orch.bus.deliverSystem>) => { orch.bus.deliverSystem(...args); } };
    assert.equal(answerApproval(deps, { id: asked[0]!.id, allow: true, scope: "once", decider: "person" }), true);
    await orch.settle();
    assert.deepEqual(orch.policy.pending().map(item => item.description), [], "nothing more is asked: the asking turn had no sensitive source to hand on");
    assert.ok((f.ran as string[]).includes(`bash:${out.command}`), `the call out ran: ${JSON.stringify(f.ran)}`);
  } finally {
    f.cleanup();
    if (previousApprovalTools === undefined) delete process.env.AGENTBOX_APPROVAL_TOOLS;
    else process.env.AGENTBOX_APPROVAL_TOOLS = previousApprovalTools;
  }
});

test("a read no longer offered to this agent cannot resume (INV-3134)", async () => {
  const f = stepFixture();
  try {
    const ada = f.registry.create({ name: "Ada", tools: ["list_dir"] });
    leave(f.registry, ada.id, "t1", [blocks("t1", { id: "r1", name: "read_file", input: { path: "/home/box/work/private.md" } })]);
    f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "read report" });
    f.steps().pending("t1", "r1", "read_file");
    const orch = await f.restart(() => say("verify"));
    assert.equal(orch.resumeInterrupted().resumed, 1);
    void orch.bus.wake(ada.id);
    await orch.settle();
    assert.ok(!f.ran.some(step => step.includes("private.md")));
    assert.match(resultText(f.registry, ada.id, "r1"), /outcome_unknown/);
  } finally {
    f.cleanup();
  }
});
