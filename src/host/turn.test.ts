import { estimateRequestTokens } from "./compaction.ts";
import type { TurnOutcome } from "../agents/turn-outcome.ts";
import { clearColdResults } from "./cold-results.ts";
import { fixtureAdmission } from "../testing/admission.ts";
/**
 * Integration tests for the turn loop, with the model and the box stubbed.
 *
 * These cover the wiring that would otherwise only break at runtime against a
 * real API: that a tool_use block actually reaches `dispatchTool`, that a
 * screenshot comes back as an image content block the model can see, that
 * SendToAgent genuinely wakes the other agent, and that an abort mid-turn is
 * surfaced as TurnAborted rather than a half-written transcript.
 */

import { runForOutcome } from "./turn-run.ts";
import { runGoalTurn } from "./goal-loop.ts";
import type { TurnDeps } from "./turn.ts";
import { turnError } from "./turn-end.ts";
import { PERSON_STOP, TurnInterrupt, type InterruptRequest } from "../agents/step-interrupt.ts";
import type { GoalMarker } from "./goal-mode.ts";
import type { GoalTurnReport } from "./goal-loop.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { TurnLedger } from "./resume.ts";
import { type Capture, fixture, message, textBlock } from "./testing/turn-fixture.ts";
import { AgentBus } from "../agents/bus.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import { fakeModel, fakeModelReplying } from "./testing/fake-model.ts";
import { toldBy } from "./testing/told.ts";
import { HookRunner } from "./hooks.ts";
import type { BoxClient } from "../box/client.ts";
import { DisplayLease } from "../box/display-lease.ts";
import {
  classifyOverflow, rejectedInput,
  isTruncatedByContext,
  historyToMessages,
  runTurn,
  storableResult,
  toolsFingerprintOf,
  TurnAborted,
  type TranscriptEntry,
  truncateOldestResultsForTest,
} from "./turn.ts";
import {
  compactionUrgency,
  DEFAULT_POLICY,
  estimateTokens,
  type HistoryEntry,
} from "./compaction.ts";
import { buildSystemPrompt } from "./prompt.ts";
import { PolicyGate, type PolicyLimits } from "./policy.ts";
import { UsageLog } from "./usage.ts";
import type { Tracer } from "./trace.ts";
import { buildTools, dispatchTool } from "./tools.ts";
import { replyForMessage } from "./reply.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

/**
 * A stand-in for the SDK client that replays canned messages and records the
 * request it was given, so assertions can inspect the assembled prompt.
 */
function stubClient(
  replies: Anthropic.Message[],
  capture: Capture
): { client: Anthropic; capture: Capture } {
  return { client: fakeModelReplying(replies, { capture, streamText: true }), capture };
}

function toolUseBlock(
  name: string,
  input: unknown,
  id = "toolu_1"
): Anthropic.ContentBlock {
  return { type: "tool_use", id, name, input } as Anthropic.ContentBlock;
}

/** A box that records calls and returns a recognizable fake screenshot. */
function stubBox() {
  const calls: { kind: string; detail: unknown }[] = [];
  const box = {
    computer: async (actions: unknown) => {
      calls.push({ kind: "computer", detail: actions });
      return {
        success: true,
        screenshot: Buffer.from("fake-webp-bytes").toString("base64"),
        action_count: Array.isArray(actions) ? actions.length : 0,
        duration_ms: 42,
        cursor_position: { x: 12, y: 34 },
      };
    },
    exec: async (command: string) => {
      calls.push({ kind: "exec", detail: command });
      return { stdout: "hello from the box", stderr: "", exit_code: 0, timed_out: false };
    },
    downloadFile: async (path: string) => {
      calls.push({ kind: "download", detail: path });
      // Real PNG signature bytes (INV-1353: the bytes decide whether a file is an image).
      return { path, base64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString("base64") };
    },
  } as unknown as BoxClient;
  return { box, calls };
}

test("system prompt carries the agent's identity and its teammates", () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada", description: "coordinates" });
    const bob = registry.create({ name: "Bob", description: "reviews releases" });

    const prompt = buildSystemPrompt({
      agent: ada,
      teammates: registry.list(),
      memory: [],
      resolution: { display: { width: 1920, height: 1200 }, api: { width: 1280, height: 800 } },
      agentsRoot: registry.root,
      hasBox: true,
    });

    assert.match(prompt, /Your name is Ada/);
    assert.match(prompt, new RegExp(`Bob \\(id: ${bob.id}\\)`), "teammate is listed by id");
    assert.match(prompt, /reviews releases/, "teammate description is included");
    assert.doesNotMatch(
      prompt,
      new RegExp(`Ada \\(id: ${ada.id}\\)`),
      "an agent must not be listed as its own teammate"
    );
    assert.match(prompt, /1280x800/, "the model is told its coordinate space");
  } finally {
    cleanup();
  }
});

test("system prompt says the box is unavailable when there is none", () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const prompt = buildSystemPrompt({
      agent: ada,
      teammates: [ada],
      memory: [],
      resolution: undefined,
      agentsRoot: registry.root,
      hasBox: false,
    });
    assert.match(prompt, /box is not running/);
    assert.match(prompt, /lumenbox box up/, "the prompt tells it how to be fixed");
  } finally {
    cleanup();
  }
});

test("tool set shrinks to messaging-only without a box", () => {
  const withBox = buildTools(true).map(tool => tool.name);
  const withoutBox = buildTools(false).map(tool => tool.name);

  assert.ok(withBox.includes("computer"));
  assert.ok(withBox.includes("bash"));
  assert.ok(!withoutBox.includes("computer"), "no computer tool without a box");
  assert.ok(!withoutBox.includes("bash"), "no shell without a box");
  // Messaging never depends on the box.
  for (const name of ["SendToAgent", "CreateAgent", "UpdateAgent", "RememberFact"]) {
    assert.ok(withoutBox.includes(name), `${name} must still be available`);
  }
});

// INV-2836: between being let in and its first round a turn can still fail, and none of that is inside the block
// whose ending reports a goal turn. The loop must hear of the end anyway, or it counts the turn as running for good.
test("a continuation turn that fails while it opens — its card let go, a rollover that cannot open — still ends for the goal loop", async () => {
  const { registry, cleanup } = fixture();
  const home = tempDir("agentbox-goal-opening-");
  try {
    const { TaskStore } = await import("./tasks.ts");
    const { newPursuit } = await import("./goal-mode.ts");
    const { GoalLoop, runGoalTurn, RETRY_BACKOFF_MS } = await import("./goal-loop.ts");
    const ada = registry.create({ name: "Ada" });
    const bob = registry.create({ name: "Bob" });
    const bus = new TestBus(registry, async () => {});
    const turns = new TurnLedger(join(home, "turns.jsonl"), () => {});
    const tasks = new TaskStore(join(home, "tasks.jsonl"));
    const task = tasks.create({ title: "quarterly", requester: "principal-user", assigneeId: ada.id, conversation: "main", pursuit: newPursuit({ objective: "quarterly report", workId: "w-1", chatKey: "app" }) })!;
    const arranged: { fn: () => void; ms: number }[] = [];
    const sent: GoalMarker[] = [];
    const loop = new GoalLoop({
      tasks, agentName: () => "Ada", busy: () => [], wakeGate: () => ({ allowed: true }), durableState: () => undefined, notify: async () => {}, log: () => {},
      bus: { isActive: () => false, queuedCount: () => 0, sendFromUser: (_agentId, _text, options) => { sent.push(options.goal!); return 1; }, wake: async () => {} },
      schedule: (fn, ms) => { arranged.push({ fn, ms }); return { cancel: () => {} }; },
    });
    const { client } = stubClient([message([textBlock("never asked")])], { params: [] });
    const reports: GoalTurnReport[] = [];
    /** The next continuation, opened the way the orchestrator opens it; `opening` is what happens while it does. */
    const open = (opening: { before?: () => void; rollover?: () => Promise<boolean> }) => {
      arranged.splice(0).at(-1)!.fn();
      const goal = sent.at(-1)!;
      const inbound = [{ id: `g-${goal.seq}`, fromId: "user", fromName: "user", text: "<host_notification source=\"goal\">continue</host_notification>", priority: false, receivedAt: "", synthetic: true, goal }];
      return runGoalTurn({ admits: (...args) => loop.admits(...args), turnEnded: async report => { reports.push(report); await loop.turnEnded(report); } }, undefined, ada.id, "main", inbound, async onGoalTurn => {
        opening.before?.();
        await runTurn(ada, inbound, new AbortController().signal, {
          client, registry, bus, box: undefined, resolution: undefined, turns, tasks, onGoalTurn,
          ...(opening.rollover !== undefined ? { rollover: { open: opening.rollover } as unknown as NonNullable<Parameters<typeof runTurn>[3]["rollover"]> } : {}),
        });
      });
    };

    loop.rearm();
    // The store that decides whether the conversation rolls over cannot be read.
    await assert.rejects(open({ rollover: async () => { throw new Error("rollover state unreadable"); } }), /rollover state unreadable/);
    assert.deepEqual(reports.map(report => [report.marker.seq, report.how]), [[1, "failed"]], "reported once");
    assert.equal(tasks.get(task.id)!.pursuit!.spent.errorStreak, 1, "a failed continuation, under the retry rule");
    assert.deepEqual(arranged.map(timer => timer.ms), [RETRY_BACKOFF_MS], "with a retry arranged: the loop no longer counts the dead turn as running");

    // The card was let go while the turn was opening: the turn does not run under work that is no longer wanted.
    await assert.rejects(open({ before: () => { tasks.update(task.id, { status: "dropped" }, "principal-user"); } }), /Turn aborted/);
    assert.deepEqual(reports.map(report => [report.marker.seq, report.how]), [[1, "failed"], [2, "failed"]], "that end is reported too, once");
  } finally {
    cleanup();
    rmSync(home, { recursive: true, force: true });
  }
});

// INV-767: MiniMax's automatic cache has no breakpoints and treats tools + system + the first
// message as one unit, so a volatile tier inside the system prompt missed the whole prefix on
// every turn (33 of 41 first rounds read exactly 128 tokens). Without breakpoints the volatile
// tier rides the newest message and the system prompt is the same bytes turn after turn.
// INV-770: a goal continuation is a turn the host opened. It runs under the pursuit's workId,
// its inbound entry is the host's (never pinned as the ask), its closing words stay on the record
// without being delivered, and a finish-only wake gets one response with no tools.
test("a goal continuation turn: the pursuit's workId, a host inbound entry, undelivered closing words, and a finish-only round", async () => {
  const { registry, cleanup } = fixture();
  const home = tempDir("agentbox-goal-turn-");
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const turns = new TurnLedger(join(home, "turns.jsonl"), () => {});
    const capture: Capture = { params: [] };
    // One call read an unverified cache and the other a checked one: only the second is cheap (INV-3556).
    const cached = (metering?: string) => ({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, metering }) as unknown as Anthropic.Usage;
    const { client } = stubClient([
      { ...message([{ type: "tool_use", id: "t1", name: "SetTodos", input: { todos: [{ text: "x", status: "pending" }] } } as Anthropic.ContentBlock]), usage: cached("cache_unverified") },
      { ...message([textBlock("进度：写了两节。")]), usage: cached() },
      message([textBlock("做完了 1 和 2；3 还差数据。")]),
    ], capture);
    const reports: GoalTurnReport[] = [];
    const { TaskStore } = await import("./tasks.ts");
    const { newPursuit } = await import("./goal-mode.ts");
    const tasks = new TaskStore(join(home, "tasks.jsonl"));
    const task = tasks.create({ title: "quarterly", requester: "principal-user", assigneeId: ada.id, conversation: "main",
      pursuit: newPursuit({ objective: "quarterly report", workId: "work-goal-1", chatKey: "app" }) })!;
    const marker: GoalMarker = { taskId: task.id, workId: "work-goal-1", seq: 1, personSeq: 0 };
    const inbound = (goal: GoalMarker, text: string) => [{ id: `g-${goal.seq}`, fromId: "user", fromName: "user", text, priority: false, receivedAt: "", synthetic: true, goal }];
    await runTurn(ada, inbound(marker, "<host_notification source=\"goal\">continue</host_notification>"), new AbortController().signal, { client, registry, bus, box: undefined, resolution: undefined, tasks, turns, onGoalTurn: report => reports.push(report) });
    assert.equal(reports[0]!.cost, 100 + 10);

    const transcript = registry.readTranscript(ada.id) as { role: string; kind?: string; text?: string; host?: true; silent?: { reason: string }; blocks?: { text?: string }[] }[];
    const opener = transcript.find(entry => entry.role === "user" && entry.kind === undefined)!;
    assert.equal(opener.host, true, "the wake is the host's text");
    assert.equal(opener.text?.includes("continue"), true);
    const closing = transcript.filter(entry => entry.role === "assistant" && entry.blocks?.some(block => block.text === "进度：写了两节。"));
    assert.equal(closing.length, 1, "the closing words are on the record");
    assert.equal(closing[0]!.kind, "blocks");
    assert.match(closing[0]!.silent?.reason ?? "", /not delivered/);
    assert.equal(transcript.some(entry => entry.role === "assistant" && entry.kind === undefined && entry.text === "进度：写了两节。"), false, "and never as a reply replySince would deliver");
    const begin = JSON.parse(readFileSync(join(home, "turns.jsonl"), "utf8").split("\n")[0]!) as { workId?: string };
    assert.equal(begin.workId, "work-goal-1", "the ledger carries the pursuit's id");
    assert.deepEqual(reports.map(report => [report.marker.seq, report.how, report.worked]), [[1, "done", false]], "SetTodos alone is not work");

    // Finish-only: one response, tools withheld by tool_choice on round 0, the last-round note given.
    const finish: GoalMarker = { ...marker, seq: 2, finishOnly: true, reason: "continuations" };
    await runTurn(ada, inbound(finish, "<host_notification source=\"goal\">pausing</host_notification>"), new AbortController().signal, { client, registry, bus, box: undefined, resolution: undefined, tasks, turns, onGoalTurn: report => reports.push(report) });
    const last = capture.params.at(-1)!;
    assert.deepEqual(last.tool_choice, { type: "none" }, "no tools on a finish-only turn");
    assert.match(JSON.stringify(last.messages.at(-1)?.content), /\[last round\] You have one response left/);
    assert.equal(reports.at(-1)?.finalText, "做完了 1 和 2；3 还差数据。", "the report carries the words the loop will deliver");

    registry.appendTranscript(ada.id, { role: "user", text: "Keep working on this request.", at: new Date().toISOString(), fromPerson: true });
    const waiting = stubClient([message([toolUseBlock("AskUser", { question: "Which data should I use?", default: "Use the latest snapshot." })], "tool_use"), message([])], { params: [] });
    const { box } = stubBox();
    let asked = false;
    await runTurn(ada, inbound({ ...marker, seq: 3 }, "continue"), new AbortController().signal, {
      client: waiting.client, registry, bus, box, resolution: undefined, tasks, turns,
      askUser: async () => { asked = true; return "in the app"; }, onGoalTurn: report => reports.push(report),
    });
    assert.ok(asked, "the continuation delivered its question");
    assert.equal(reports.at(-1)?.how, "waiting_confirmation", "a delivered question is neither completion nor empty output");

    const needsSecret = stubClient([message([toolUseBlock("AskSecret", { id: "SERVICE_KEY", description: "Needed for the report." })], "tool_use"), message([])], { params: [] });
    let requested = false;
    await runTurn(ada, inbound({ ...marker, seq: 4 }, "continue"), new AbortController().signal, {
      client: needsSecret.client, registry, bus, box, resolution: undefined, tasks, turns,
      askSecret: () => { requested = true; return "in the app"; }, onGoalTurn: report => reports.push(report),
    });
    assert.ok(requested, "the continuation requested the secret");
    assert.equal(reports.at(-1)?.how, "waiting_confirmation", "a secret asked for is waited on like a question: never empty output, never a failure to retry (INV-2075)");

    const needsDesktop = stubClient([message([toolUseBlock("HandOverDesktop", { instruction: "Sign in to the portal.", reason: "auth" })], "tool_use"), message([])], { params: [] });
    let handed = false;
    await runTurn(ada, inbound({ ...marker, seq: 5 }, "continue"), new AbortController().signal, {
      client: needsDesktop.client, registry, bus, box, resolution: undefined, tasks, turns,
      handOver: () => { handed = true; return "in the app"; }, onGoalTurn: report => reports.push(report),
    });
    assert.ok(handed, "the continuation handed the desktop over");
    assert.equal(reports.at(-1)?.how, "waiting_confirmation", "and so is a desktop handed over");
  } finally {
    cleanup();
    rmSync(home, { recursive: true, force: true });
  }
});

test("without breakpoints the volatile tier rides the newest message and the system prefix is byte-stable across turns", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("one")]), message([textBlock("two")])], capture);
    const provider = {
      label: "test", model: "test-model", maxTokens: 32_000, vision: true, adaptiveThinking: false,
      effort: false, promptCaching: false, auth: "bearer" as const, keyEnv: "TEST_KEY",
    };
    for (const text of ["hi", "and now something else"]) {
      await runTurn(
        ada,
        [{ id: `m-${text.length}`, fromId: "user", fromName: "user", text, priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box: undefined, resolution: undefined, provider }
      );
    }
    const [first, second] = capture.params as [Anthropic.MessageCreateParams, Anthropic.MessageCreateParams];
    const systemOf = (params: Anthropic.MessageCreateParams) => params.system as Anthropic.TextBlockParam[];
    assert.equal(systemOf(first).length, 1, "the stable tier alone");
    assert.equal(systemOf(first)[0]!.cache_control, undefined, "no breakpoint where none is honoured");
    assert.equal(systemOf(first)[0]!.text, systemOf(second)[0]!.text, "the same bytes on the next turn");
    assert.equal(JSON.stringify(first.tools), JSON.stringify(second.tools), "and the same tools");
    assert.match(systemOf(first)[0]!.text, /Your name is Ada/);
    assert.doesNotMatch(systemOf(first)[0]!.text, /# Memory|# Before you answer/, "nothing volatile in the system prompt");

    const lastOf = (params: Anthropic.MessageCreateParams) => params.messages[params.messages.length - 1]!.content as string;
    assert.match(lastOf(first), /^hi\n\n<host_context>/, "the person's words first, then the host's context");
    assert.match(lastOf(first), /# Before you answer[\s\S]*<\/host_context>/, "the recap rides in the tail");
    assert.match(lastOf(second), /^and now something else\n\n<host_context>/);
    assert.equal(second.messages[0]!.content, first.messages[0]!.content, "the first message is replayed as it was sent (host-context.ts)");
    const said = (registry.readTranscript(ada.id) as { role: string; text?: string }[]).filter(entry => entry.role === "user").map(entry => entry.text);
    assert.deepEqual(said, ["hi", "and now something else"], "the transcript keeps what the person said");
  } finally {
    cleanup();
  }
});

test("the computer section says of the screen and the web what the conversation's tool list holds, and a narrowed turn does not move the cached prefix (INV-2655)", async () => {
  // The part about screenshots, coordinates and batching was sent to every agent with a box, and so was read by turns
  // that held no desktop tool. It now follows the list — the conversation's, because the section is ahead of the cache
  // breakpoint: a routine that names two tools narrows that turn's list and must leave the prefix as it was.
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const sent = async (deps: { conversation?: string; displayIndex?: number; provider?: Record<string, unknown> }, toolScope?: string[]) => {
      const capture: Capture = { params: [] };
      const { client } = stubClient([message([textBlock("ok")])], capture);
      await runTurn(ada, [{ id: `m-${Math.random()}`, fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "", ...(toolScope ? { toolScope } : {}) }], new AbortController().signal, { client, registry, bus, box, resolution: undefined, ...deps } as never);
      const params = capture.params[0]!;
      return { stable: (params.system as Anthropic.TextBlockParam[])[0]!.text, tools: (params.tools ?? []).map(tool => ("name" in tool ? tool.name : "")) };
    };
    const aboutScreen = /Screenshots you receive are scaled|batch several actions|Never state what is on the screen/;
    const aboutWeb = /For the web, reach for the cheapest thing/;
    const handingOver = /give its full path in your message/;

    const withDesktop = await sent({ displayIndex: 1 });
    assert.ok(withDesktop.tools.includes("computer") && withDesktop.tools.includes("browser_open"));
    assert.match(withDesktop.stable, aboutScreen, "the desktop tool comes with how to use a screen");
    assert.match(withDesktop.stable, aboutWeb);

    // A side conversation works headless: the same agent and box, no desktop tool.
    const side = await sent({ displayIndex: 1, conversation: "side-chat" });
    assert.ok(!side.tools.includes("computer") && side.tools.includes("browser_open"));
    assert.doesNotMatch(side.stable, aboutScreen, "no desktop tool, nothing about operating a screen");
    assert.doesNotMatch(side.stable, /`computer`/, "and no mention of a tool it does not hold");
    assert.match(side.stable, aboutWeb, "the browser tools still come with the web");
    assert.match(side.stable, handingOver, "and what every agent with a box needs stays");

    // Without vision there is no desktop tool either, and the browser works by handle.
    const blind = await sent({ displayIndex: 1, provider: { label: "test", model: "test-model", maxTokens: 32_000, vision: false, adaptiveThinking: false, effort: false, promptCaching: true, auth: "bearer", keyEnv: "TEST_KEY" } });
    assert.ok(!blind.tools.includes("computer") && blind.tools.includes("browser_open"));
    assert.doesNotMatch(blind.stable, aboutScreen);
    assert.match(blind.stable, /You do \*\*not\*\* have vision/);
    assert.match(blind.stable, aboutWeb);
    assert.match(blind.stable, handingOver, "an agent without vision writes files a person has to open too");

    // The same conversation, a turn whose routine declared its tools: the list shrinks, the prefix holds.
    const narrowed = await sent({ displayIndex: 1 }, ["bash", "read_file"]);
    assert.ok(!narrowed.tools.includes("computer"), "this turn was offered less");
    assert.equal(narrowed.stable, withDesktop.stable, "and the cached prefix of the conversation is the same bytes");
  } finally {
    cleanup();
  }
});

test("a turn caches the system prompt and sends the tool set", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("done")])], capture);

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    const params = capture.params[0]!;
    assert.equal(params.model, "claude-opus-5");

    // The stable tier alone, marked: writing a memory re-processes neither the invariant prompt and the
    // tools nor the conversation behind them, because the volatile tier rides the message (host-context.ts).
    const system = params.system as Anthropic.TextBlockParam[];
    assert.equal(system.length, 1, "the volatile tier is not system text");
    assert.equal(system[0]!.cache_control?.type, "ephemeral");
    assert.match(system[0]!.text, /Your name is Ada/, "identity is in the stable tier");
    assert.match(String(params.messages.at(-1)!.content), /<host_context>[\s\S]*# Your memory/, "memory is beside the message");
    assert.doesNotMatch(
      system[0]!.text,
      /Teammates you can message|memory file is empty/,
      "nothing the agent rewrites belongs in the cached prefix"
    );

    assert.ok((params.tools?.length ?? 0) > 0, "tools are declared");
    assert.deepEqual(params.thinking, { type: "adaptive", display: "summarized" });
    assert.deepEqual(params.output_config, { effort: "medium" });
  } finally {
    cleanup();
  }
});

test("a computer tool_use reaches the box and returns a screenshot image block", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box, calls } = stubBox();
    const capture: Capture = { params: [] };

    const { client } = stubClient(
      [
        message(
          [toolUseBlock("computer", { actions: [{ action: "screenshot" }] })],
          "tool_use"
        ),
        message([textBlock("I can see the screen.")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "look", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client,
        registry,
        bus,
        box, displayIndex: 1,
        resolution: {
          display: { width: 1280, height: 800 },
          api: { width: 1280, height: 800 },
        },
      }
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.kind, "computer");

    // The second request must carry the tool result, with the screenshot as an
    // image block — text alone would leave the model blind.
    const second = capture.params[1]!;
    const lastMessage = second.messages.at(-1)!;
    const blocks = lastMessage.content as Anthropic.ContentBlockParam[];
    const result = blocks[0] as Anthropic.ToolResultBlockParam;

    assert.equal(result.type, "tool_result");
    assert.equal(result.tool_use_id, "toolu_1");
    const parts = result.content as Anthropic.ContentBlockParam[];
    assert.equal(parts[0]!.type, "text");
    assert.equal(parts[1]!.type, "image", "the screenshot must ride back as an image");
    const image = parts[1] as Anthropic.ImageBlockParam;
    assert.equal((image.source as { media_type: string }).media_type, "image/webp");
  } finally {
    cleanup();
  }
});

test("SendToAgent from a turn actually wakes the other agent", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bob = registry.create({ name: "Bob" });

    const woken: string[] = [];
    const bus = new TestBus(registry, async (agent, inbound) => {
      woken.push(`${agent.profile.name}:${inbound.map(m => m.text).join("|")}`);
    });

    const capture: Capture = { params: [] };
    const { client } = stubClient(
      [
        message(
          [toolUseBlock("SendToAgent", { target_id: bob.id, message: "please review" })],
          "tool_use"
        ),
        message([textBlock("Asked Bob.")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "get Bob on it", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    await bus.idle();
    assert.deepEqual(woken, ["Bob:please review"]);

    // The acknowledgement the model receives must tell it not to wait.
    const second = capture.params[1]!;
    const blocks = second.messages.at(-1)!.content as Anthropic.ContentBlockParam[];
    const result = blocks[0] as Anthropic.ToolResultBlockParam;
    const text = (result.content as Anthropic.TextBlockParam[])[0]!.text;
    assert.match(text, /queued for Bob/);
    assert.match(text, /You will hear again only if they reply/);
  } finally {
    cleanup();
  }
});

test("a missing box is reported to the model without dispatching the tool", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };

    // No box, so the computer tool is unavailable.
    const { client } = stubClient(
      [
        message([toolUseBlock("computer", { actions: [{ action: "screenshot" }] })], "tool_use"),
        message([textBlock("Told the user.")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "look", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    const blocks = capture.params[1]!.messages.at(-1)!.content as Anthropic.ContentBlockParam[];
    const result = blocks[0] as Anthropic.ToolResultBlockParam;
    assert.equal(result.is_error, true);
    const text = (result.content as Anthropic.TextBlockParam[])[0]!.text;
    assert.match(text, /box is not running/);
  } finally {
    cleanup();
  }
});

test("an already-aborted signal stops the turn before calling the model", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("never sent")])], capture);

    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      runTurn(
        ada,
        [{ id: "m-test", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }],
        controller.signal,
        { client, registry, bus, box: undefined, resolution: undefined }
      ),
      (error: unknown) => error instanceof TurnAborted
    );
    assert.equal(capture.params.length, 0, "no request should have been made");
  } finally {
    cleanup();
  }
});

test("the turn records both sides in the transcript", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("Hello back.")])], capture);

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "Hello", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    const transcript = registry.readTranscript(ada.id) as { role: string; text: string }[];
    assert.equal(transcript.length, 2);
    assert.equal(transcript[0]!.role, "user");
    assert.match(transcript[0]!.text, /Hello/);
    assert.equal(transcript[1]!.role, "assistant");
    assert.equal(transcript[1]!.text, "Hello back.");
  } finally {
    cleanup();
  }
});

test("Recall reads both tiers, so a team-scoped write is findable without naming the tier", async () => {
  // The measured failure (2026-09-01): an agent wrote a fact with scope "team",
  // recalled without `shared: true`, found nothing in its own tier, concluded the
  // write was lost, and went hunting for memory files inside the box.
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    registry.appendSharedMemory(ada.id, [
      { at: "2026-09-01T00:14:00.000Z", kind: "fact", text: "全部服务迁到了 Alwyzon,不是 Hetzner" } as never,
    ]);
    registry.appendMemoryRecords(ada.id, [
      { at: "2026-09-01T00:15:00.000Z", kind: "fact", text: "own-tier note about Alwyzon dns" } as never,
    ]);

    const both = await dispatchTool("Recall", { search: "Alwyzon" }, { agent: ada, registry, bus, box });
    assert.match(both.text, /\[team\].*迁到了 Alwyzon/, "the team-tier fact surfaces by default");
    assert.match(both.text, /\[yours\].*own-tier note/, "alongside the agent's own tier");

    const teamOnly = await dispatchTool(
      "Recall",
      { search: "Alwyzon", shared: true },
      { agent: ada, registry, bus, box }
    );
    assert.doesNotMatch(teamOnly.text, /own-tier note/, "shared: true still narrows to the team");
  } finally {
    cleanup();
  }
});

test("a second agent is refused the display while another holds it", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bob = registry.create({ name: "Bob" });
    const bus = new TestBus(registry, async () => {});
    const { box, calls } = stubBox();
    const display = new DisplayLease();

    // Ada is mid-task with the desktop both are pointed at (neither has a
    // displayIndex here, so both land on the fallback screen — the shared case).
    assert.equal(display.acquire(1, ada.id), true);

    const outcome = await dispatchTool(
      "computer",
      { actions: [{ action: "screenshot" }] },
      { agent: bob, registry, bus, box, display }
    );

    assert.equal(outcome.isError, true);
    assert.match(outcome.text, /Ada is using this desktop/);
    assert.match(outcome.text, /bash/, "it points at work that does not need the screen");
    assert.equal(calls.length, 0, "the box must not be touched at all");
  } finally {
    cleanup();
  }
});

test("a turn releases the display even when it throws", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const display = new DisplayLease();
    const capture: Capture = { params: [] };

    // First round takes the display, then the stream fails on the next round.
    const client = fakeModel(
      ({ index }) => {
        if (index === 0) {
          return message(
            [toolUseBlock("computer", { actions: [{ action: "screenshot" }] })],
            "tool_use"
          );
        }
        throw new Error("stream exploded");
      },
      { capture }
    );

    await assert.rejects(
      runTurn(
        ada,
        [{ id: "m-test", fromId: "user", fromName: "user", text: "look", priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box, display, resolution: undefined }
      ),
      /stream exploded/
    );

    assert.equal(
      display.heldBy(1),
      undefined,
      "a leaked lease would lock this screen's next claimant out for good"
    );
  } finally {
    cleanup();
  }
});

test("the transcript records what tools a turn actually ran", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };

    const { client } = stubClient(
      [
        message(
          [toolUseBlock("bash", { command: "mkdir -p /home/box/work" })],
          "tool_use"
        ),
        message([textBlock("Done — created the directory.")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "make a dir", priority: false, receivedAt: "", principalId: "dee" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined }
    );

    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];

    // The call must be stored as a real tool_use block, not as prose. Prose the
    // model can read is prose the model can forge: an earlier version recorded a
    // "[tools used this turn]" line and the model simply wrote one itself, with an
    // invented success message, and called nothing.
    const call = transcript.find(entry => "kind" in entry && entry.kind === "blocks");
    assert.ok(call && "blocks" in call, "the calling turn must be recorded as blocks");
    const toolUse = call.blocks.find(block => block.type === "tool_use");
    assert.ok(toolUse, "a tool_use block must be present");
    assert.equal(toolUse.name, "bash");
    assert.equal((toolUse.input as { command: string }).command, "mkdir -p /home/box/work");

    // The result must immediately follow it, or the API rejects the pair.
    const resultIndex = transcript.indexOf(call) + 1;
    const results = transcript[resultIndex];
    assert.ok(results && "blocks" in results, "a results entry must follow the call");
    assert.equal(results.role, "user");
    const resultBlock = results.blocks[0] as Anthropic.ToolResultBlockParam;
    assert.equal(resultBlock.type, "tool_result");
    assert.equal(resultBlock.tool_use_id, toolUse.id);
    const resultParts = resultBlock.content as Anthropic.TextBlockParam[];
    assert.match(resultParts[0]!.text, /exit code: 0/);

    // And the work must precede the claim about it.
    const claimIndex = transcript.findIndex(
      entry => !("kind" in entry) && /Done — created/.test(entry.text)
    );
    assert.ok(transcript.indexOf(call) < claimIndex, "work comes before the claim");

    // Who asked is on the record (INV-2340): a question put to Dee is answered by Dee, not by whoever else speaks here.
    const asked = transcript.find(entry => entry.role === "user" && !("kind" in entry) && entry.text.includes("make a dir"));
    assert.deepEqual(asked && "by" in asked ? asked.by : undefined, ["dee"]);
  } finally {
    cleanup();
  }
});

test("a failed tool is recorded as an error, not as work done", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };

    // No box, so the computer tool is unavailable and dispatch reports an error.
    const { client } = stubClient(
      [
        message([toolUseBlock("computer", { actions: [{ action: "screenshot" }] })], "tool_use"),
        message([textBlock("I could not look.")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "look", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const results = transcript.find(
      entry => "kind" in entry && entry.kind === "results"
    );

    assert.ok(results && "blocks" in results, "the failed call must still be recorded");
    const block = results.blocks[0] as Anthropic.ToolResultBlockParam;
    assert.equal(block.is_error, true, "a failure must not read as success");
    const parts = block.content as Anthropic.TextBlockParam[];
    assert.match(parts[0]!.text, /box is not running/);
  } finally {
    cleanup();
  }
});

test("a peer wake is presented differently from a user message", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bob = registry.create({ name: "Bob" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("ok")])], capture);

    await runTurn(
      ada,
      [
        {
          id: "m-test", fromId: bob.id,
          fromName: "Bob",
          text: "the build is green",
          priority: true,
          receivedAt: "",
        },
      ],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    const turnText = capture.params[0]!.messages.at(-1)!.content as string;
    assert.match(turnText, /\[agent\]/, "the wake cue marks it as a peer message");
    assert.match(turnText, /Bob/);
    assert.match(turnText, /priority/i);
    assert.match(turnText, /not the user typing/i);
  } finally {
    cleanup();
  }
});

/**
 * A client that also answers the tool-free `create` call compaction makes.
 *
 * `summariser` returns what the summarising round should reply, or throws to exercise the
 * fallback — which is the path that matters most, because it is the one that runs when the
 * context is already too big to summarise.
 */
function stubClientWithSummariser(
  replies: Anthropic.Message[],
  capture: Capture,
  summariser: (params: Anthropic.MessageCreateParams) => Anthropic.Message
): Anthropic {
  const { client } = stubClient(replies, capture);
  (client.messages as unknown as { create: unknown }).create = async (
    params: Anthropic.MessageCreateParams
  ) => summariser(params);
  return client;
}

/** A history long enough to trip the trigger, in whole call/result pairs. */
function bulkyHistory(pairs: number, charsEach: number): unknown[] {
  const entries: unknown[] = [];
  for (let at = 0; at < pairs; at++) {
    entries.push({
      role: "assistant",
      kind: "blocks",
      blocks: [
        { type: "text", text: `step ${at}` },
        { type: "tool_use", id: `toolu_${at}`, name: "bash", input: { command: `echo ${at}` } },
      ],
      at: new Date(2026, 0, 1, 0, at).toISOString(),
    });
    entries.push({
      role: "user",
      kind: "results",
      blocks: [
        {
          type: "tool_result",
          tool_use_id: `toolu_${at}`,
          content: [{ type: "text", text: "x".repeat(charsEach) }],
        },
      ],
      at: new Date(2026, 0, 1, 0, at, 30).toISOString(),
    });
  }
  return entries;
}

test("an oversized history is summarised before the request, and the summary persists", async () => {
  const { registry, cleanup } = fixture();
  const previousTrigger = process.env.AGENTBOX_COMPACT_AT_TOKENS;
  const previousKeep = process.env.AGENTBOX_COMPACT_KEEP_TOKENS;
  try {
    const ada = registry.create({ name: "Ada" });
    for (const entry of bulkyHistory(80, 2_000)) {
      registry.appendTranscript(ada.id, entry as never);
    }

    // Set on the module's own policy object: the defaults were read at import time, so setting
    // the environment here would change nothing and the test would pass for the wrong reason.
    // Below what this history measures even with its old results cleared, and above what a summary, its tail and the kept host context come to.
    DEFAULT_POLICY.triggerTokens = 9_000;
    DEFAULT_POLICY.keepTailTokens = 2_000;

    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const summaryCalls: Anthropic.MessageCreateParams[] = [];
    const client = stubClientWithSummariser(
      [message([textBlock("done")])],
      capture,
      params => {
        summaryCalls.push(params);
        return message([textBlock("**Threads** compaction fixture **Done** ran the steps **State** clean **Artifacts** none — wrote /home/box/work/out.txt.")]);
      }
    );

    const usage = new UsageLog(join(tempDir("summary-cost-"), "usage.jsonl"));
    const events: { type: string }[] = [];
    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "carry on", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client, usage, turnId: "summary-owner",
        registry,
        bus,
        box: undefined,
        resolution: undefined,
        onEvent: event => events.push(event),
      }
    );

    assert.deepEqual(usage.since(0, 10).map(row => [row.kind, row.turnId]), [
      ["summarize", "summary-owner"], ["turn", "summary-owner"],
    ]);
    const indexed = usage.calls.read(ada.id, "main", "summary-owner").calls;
    assert.deepEqual(indexed.map(r => [r.purpose, r.result?.status]), [["summarize", "completed"], [undefined, "completed"]]);
    const context = indexed[1]?.context;
    assert.equal(context?.reductions[0]?.outcome, "summary");
    assert.ok(context!.reductions[0]!.tokensBefore! > context!.reductions[0]!.tokensAfter!);
    assert.equal(summaryCalls.length, 1, "the summariser ran exactly once");
    assert.ok(
      summaryCalls[0]!.tools === undefined,
      "the summarising call declares no tools — it is not a turn"
    );

    // What was sent: the summary first, and much less than the raw history.
    const sent = capture.params[0]!.messages;
    const firstText =
      typeof sent[0]!.content === "string" ? sent[0]!.content : JSON.stringify(sent[0]!.content);
    assert.match(firstText, /Earlier in this conversation/, "the request opens with the summary");
    assert.ok(
      JSON.stringify(sent).length < 40_000,
      `the request should be far smaller than the ~160KB history, was ${JSON.stringify(sent).length}`
    );

    // What was stored: everything, plus the summary. The record is not what got trimmed.
    const stored = registry.readTranscript(ada.id) as { kind?: string }[];
    assert.ok(stored.length > 40, "no stored entry was destroyed");
    assert.equal(
      stored.filter(entry => entry.kind === "summary").length,
      1,
      "the summary is persisted, so the next turn pays nothing"
    );

    const compacted = events.find(event => event.type === "compacted") as
      | { covers: number; summarised: boolean }
      | undefined;
    assert.ok(compacted, "compaction is reported as its own event, not as agent prose");
    assert.equal(compacted.summarised, true);
    assert.ok(compacted.covers > 0);

    // The second turn must not summarise again: that is the whole point of persisting it.
    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "again", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );
    assert.equal(summaryCalls.length, 1, "the persisted summary is reused");
  } finally {
    DEFAULT_POLICY.triggerTokens = Number(previousTrigger ?? 60_000);
    DEFAULT_POLICY.keepTailTokens = Number(previousKeep ?? 20_000);
    cleanup();
  }
});

test("a turn still runs when the summariser fails", async () => {
  const { registry, cleanup } = fixture();
  const previousTrigger = DEFAULT_POLICY.triggerTokens;
  const previousKeep = DEFAULT_POLICY.keepTailTokens;
  try {
    const ada = registry.create({ name: "Ada" });
    for (const entry of bulkyHistory(20, 2_000)) {
      registry.appendTranscript(ada.id, entry as never);
    }
    DEFAULT_POLICY.triggerTokens = 5_000;
    DEFAULT_POLICY.keepTailTokens = 2_000;

    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const client = stubClientWithSummariser([message([textBlock("done")])], capture, () => {
      throw new Error("overloaded");
    });

    const usage = new UsageLog(join(tempDir("trim-call-"), "usage.jsonl"));
    const events: { type: string }[] = [];
    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "carry on", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client, usage, turnId: "trim-owner",
        registry,
        bus,
        box: undefined,
        resolution: undefined,
        onEvent: event => events.push(event),
      }
    );

    const indexed = usage.calls.read(ada.id, "main", "trim-owner").calls;
    assert.ok(indexed.some(r => r.purpose === "summarize" && r.result?.status === "failed" && r.result.failure));
    assert.doesNotMatch(JSON.stringify(indexed), /overloaded/);
    const context = indexed.find(r => !r.purpose)?.context;
    assert.equal(context?.reductions[0]?.outcome, "trim");
    assert.doesNotMatch(JSON.stringify(context), /overloaded/);
    // The turn ran. A failure to summarise must not become a failure to work.
    assert.equal(capture.params.length, 1, "the turn was still sent");

    const sent = capture.params[0]!.messages;
    const firstText =
      typeof sent[0]!.content === "string" ? sent[0]!.content : JSON.stringify(sent[0]!.content);
    assert.match(firstText, /could not be summarised/, "the model is told what it cannot see");

    const compacted = events.find(event => event.type === "compacted") as
      | { summarised: boolean; detail: string }
      | undefined;
    assert.ok(compacted, "the fallback is reported too — silent trimming is the failure mode");
    assert.equal(compacted.summarised, false);
    assert.match(compacted.detail, /overloaded/, "the reason survives into the feed");
  } finally {
    DEFAULT_POLICY.triggerTokens = previousTrigger;
    DEFAULT_POLICY.keepTailTokens = previousKeep;
    cleanup();
  }
});

/**
 * A client whose stream rejects until the request gets small enough.
 *
 * `rejectWhile` decides, per request, whether the provider refuses it. That is the only honest way
 * to test the recovery path: the point is not that we call a prune function, it is that a turn which
 * would have died now finishes.
 */
function stubClientRejectingLargeRequests(
  replies: Anthropic.Message[],
  capture: Capture,
  rejectWhile: (params: Anthropic.MessageCreateParams) => string | undefined
): Anthropic {
  // `served` rather than the call index: a rejected request must not consume a reply,
  // because the turn retries it and the retry is meant to see the same one.
  let served = 0;
  return fakeModel(
    ({ params }) => {
      const refusal = rejectWhile(params);
      if (refusal !== undefined) throw Object.assign(new Error(refusal), { status: 400 });
      return replies[Math.min(served++, replies.length - 1)]!;
    },
    { capture }
  );
}

/** Counts image blocks anywhere in a request, including nested in tool results. */
function imagesIn(params: Anthropic.MessageCreateParams): number {
  let count = 0;
  const walk = (block: unknown): void => {
    if (block === null || typeof block !== "object") return;
    const typed = block as { type?: string; content?: unknown };
    if (typed.type === "image") count++;
    if (Array.isArray(typed.content)) typed.content.forEach(walk);
  };
  for (const message of params.messages) {
    if (Array.isArray(message.content)) message.content.forEach(walk);
  }
  return count;
}

test("a turn that overflows mid-way sheds screenshots and finishes", async () => {
  const { registry, cleanup } = fixture();
  const previousTrigger = DEFAULT_POLICY.triggerTokens;
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };

    // High, so the proactive guard does not fire and the *reactive* path is what is under test.
    DEFAULT_POLICY.triggerTokens = 10_000_000;

    // Six rounds of computer use, then done. The provider refuses any request carrying more than
    // two images — which is what an image-count limit looks like, and is unrelated to size.
    // Varied per round: six *identical* calls would be a loop by the definition in progress.ts, and
    // the loop detector would rightly end the turn before this test got to its point.
    const replies: Anthropic.Message[] = [
      ...Array.from({ length: 6 }, (_, index) =>
        message(
          [
            toolUseBlock(
              "computer",
              { actions: [{ action: "left_click", coordinate: [index * 10, index * 10] }] },
              `toolu_${index}`
            ),
          ],
          "tool_use"
        )
      ),
      message([textBlock("done")]),
    ];
    const client = stubClientRejectingLargeRequests(replies, capture, params =>
      imagesIn(params) > 2 ? "400 request contained too many images or documents" : undefined
    );

    const events: { type: string; detail?: string }[] = [];
    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "drive the desktop", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client,
        registry,
        bus,
        box,
        resolution: undefined,
        displayIndex: 1,
        onEvent: event => events.push(event as { type: string }),
      }
    );

    // The turn completed. Before this existed it would have thrown on the round that crossed the
    // provider's limit, mid-task, with nothing the user could do.
    const texts = (registry.readTranscript(ada.id) as TranscriptEntry[]).filter(
      entry => !("kind" in entry)
    );
    assert.ok(
      JSON.stringify(texts).includes("done"),
      "the turn reached its own conclusion rather than dying"
    );

    // It recovered by shedding, and said so as its own event rather than as agent prose.
    const shed = events.filter(event => event.type === "compacted");
    assert.ok(shed.length > 0, "the recovery is reported");
    assert.ok(
      shed.some(event => (event.detail ?? "").includes("too-many-images")),
      `the reason survives: ${JSON.stringify(shed.map(event => event.detail))}`
    );

    // And every request that was actually accepted was within the provider's limit.
    const accepted = capture.params.filter(params => imagesIn(params) <= 2);
    assert.ok(accepted.length > 0);
  } finally {
    DEFAULT_POLICY.triggerTokens = previousTrigger;
    cleanup();
  }
});

test("classifyOverflow recognizes MiniMax and standard context window errors", () => {
  assert.equal(
    classifyOverflow(
      new Error(
        '400 {"type":"error","error":{"type":"invalid_request_error","message":"invalid params, context window exceeds limit (2013)"},"request_id":"06f19a6acde5861557ae9996ecf863c7"}'
      )
    ),
    "context-window"
  );
  assert.equal(classifyOverflow(new Error("context_window_exceeded")), "context-window");
  assert.equal(classifyOverflow(new Error("prompt is too long")), "context-window");
  assert.equal(classifyOverflow(new Error("context length exceeded")), "context-window");
  assert.equal(classifyOverflow(new Error("too many images or documents")), "too-many-images");
  assert.equal(classifyOverflow(new Error("rate limit reached")), undefined);
});

test("a turn that overflows mid-way on context window sheds tool results and finishes", async () => {
  const { registry, cleanup } = fixture();
  const previousTrigger = DEFAULT_POLICY.triggerTokens;
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };

    // High, so the proactive guard does not fire and the *reactive* path is what is under test.
    DEFAULT_POLICY.triggerTokens = 10_000_000;

    const longOutput = "Search result details ".repeat(40);
    const boxWithLongOutput = {
      ...box,
      exec: async () => ({
        stdout: longOutput,
        stderr: "",
        exit_code: 0,
        timed_out: false,
      }),
    } as unknown as BoxClient;

    const replies: Anthropic.Message[] = [
      message([toolUseBlock("bash", { command: "search" }, "toolu_1")], "tool_use"),
      message([textBlock("done with search")]),
    ];

    let rejectedOnce = false;
    const client = fakeModel(
      ({ params }) => {
        const hasLongToolResult = params.messages.some(
          msg =>
            Array.isArray(msg.content) &&
            msg.content.some(
              (block: unknown) =>
                (block as { type?: string }).type === "tool_result" &&
                Array.isArray((block as { content?: unknown }).content) &&
                ((block as { content: unknown[] }).content).some(
                  (part: unknown) =>
                    typeof (part as { text?: unknown }).text === "string" &&
                    ((part as { text: string }).text).length > 500 &&
                    !((part as { text: string }).text).includes("truncated to fit the context window")
                )
            )
        );
        if (hasLongToolResult && !rejectedOnce) {
          rejectedOnce = true;
          throw Object.assign(new Error(
            '400 {"type":"error","error":{"type":"invalid_request_error","message":"invalid params, context window exceeds limit (2013)"},"request_id":"06f19a6acde5861557ae9996ecf863c7"}'
          ), { status: 400 });
        }
        return replies[params.messages.length > 2 ? 1 : 0]!;
      },
      { capture }
    );

    const events: { type: string; detail?: string }[] = [];
    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "do search", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client,
        registry,
        bus,
        box: boxWithLongOutput,
        resolution: undefined,
        displayIndex: 1,
        onEvent: event => events.push(event as { type: string }),
      }
    );

    const texts = (registry.readTranscript(ada.id) as TranscriptEntry[]).filter(
      entry => !("kind" in entry)
    );
    assert.ok(
      JSON.stringify(texts).includes("done with search"),
      "the turn recovered from context window overflow and finished"
    );

    const shed = events.filter(event => event.type === "compacted");
    assert.ok(shed.length > 0, "the recovery is reported");
    assert.ok(
      shed.some(event => (event.detail ?? "").includes("context-window")),
      `the reason survives: ${JSON.stringify(shed.map(event => event.detail))}`
    );
    assert.ok(
      JSON.stringify(capture.params).includes("truncated to fit the context window"),
      "the retried request carried the truncated tool result"
    );
  } finally {
    DEFAULT_POLICY.triggerTokens = previousTrigger;
    cleanup();
  }
});

test("a request that cannot be made to fit fails with a usable message", async () => {
  const { registry, cleanup } = fixture();
  const previousTrigger = DEFAULT_POLICY.triggerTokens;
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    DEFAULT_POLICY.triggerTokens = 10_000_000;

    // Refuses everything, and there are no images or long results to shed — so shedding cannot
    // help. Looping until the retry budget runs out would hide the real problem.
    const client = stubClientRejectingLargeRequests(
      [message([textBlock("never sent")])],
      capture,
      () => "400 prompt is too long"
    );

    await assert.rejects(
      runTurn(
        ada,
        [{ id: "m-test", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box: undefined, resolution: undefined }
      ),
      /too large|nothing further can be dropped/
    );
    assert.ok(capture.params.length <= 2, "it did not retry blindly");
  } finally {
    DEFAULT_POLICY.triggerTokens = previousTrigger;
    cleanup();
  }
});

for (const prune of [true, false]) test(prune
  ? "a pruned request in the background band needs no speculative summary"
  : "a summary is prepared in the background and adopted without a wait", async () => {
  const { registry, cleanup } = fixture();
  const previousTrigger = DEFAULT_POLICY.triggerTokens;
  const previousKeep = DEFAULT_POLICY.keepTailTokens;
  // The band is set from this history alone, a thousand tokens: the volatile tier stays out of it, in the system prompt.
  process.env.AGENTBOX_VOLATILE_TAIL = "0";
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});

    const entries = bulkyHistory(12, prune ? 400 : 130);
    for (const entry of entries) {
      registry.appendTranscript(ada.id, entry as never);
    }
    // The trigger is derived from what this history actually measures, so the test lands in the
    // background band (above 75% of the trigger, below the trigger) regardless of how estimation
    // changes later. Guessing a constant here is how a test starts passing for the wrong reason.
    const projected = clearColdResults(entries as HistoryEntry[], { now: Date.now(), pressure: true, readKept: true });
    assert.equal(projected.cleared > 0, prune);
    const measured = estimateTokens(projected.entries);
    DEFAULT_POLICY.triggerTokens = Math.ceil(measured / 0.85);
    DEFAULT_POLICY.keepTailTokens = Math.ceil(measured / 4);
    assert.equal(
      compactionUrgency(projected.entries, DEFAULT_POLICY),
      "background",
      "the fixture has to sit in the band this test is about"
    );

    const capture: Capture = { params: [] };
    let summaryCalls = 0;
    let released: (() => void) | undefined;
    const heldBack = new Promise<void>(resolve => {
      released = resolve;
    });

    // The summariser blocks until the test lets it go. If the turn awaited it, the turn would not
    // finish — which is precisely the 30-second pause this exists to remove.
    const client = stubClientWithSummariser([message([textBlock("ok")])], capture, () => {
      summaryCalls += 1;
      return message([textBlock("**Threads** compaction fixture **Done** ran the steps **State** clean **Artifacts** none")]);
    });
    (client.messages as unknown as { create: unknown }).create = async () => {
      summaryCalls += 1;
      await heldBack;
      return message([textBlock("**Threads** compaction fixture **Done** ran the steps **State** clean **Artifacts** none")]);
    };

    const deps = { client, registry, bus, box: undefined, resolution: undefined };
    const first = { id: "m-test", fromId: "user", fromName: "user", text: "one", priority: false, receivedAt: "" };

    // Turn one: in the background band. It must complete while the summariser is still blocked.
    await runTurn(ada, [first], new AbortController().signal, deps);
    assert.equal(capture.params.length, 1, "the turn went out");
    if (prune) {
      released?.();
      assert.equal(summaryCalls, 0);
      return;
    }
    assert.equal(summaryCalls, 1, "and a summary was started");

    const stored = registry.readTranscript(ada.id) as TranscriptEntry[];
    assert.equal(
      stored.filter(entry => "kind" in entry && entry.kind === "summary").length,
      0,
      "nothing was adopted yet: there was still room, so the turn was not compacted"
    );

    // Now let it finish, and push the history over the trigger — by a *moderate* amount.
    // Four entries, not twelve: growth has to cross the trigger while leaving the
    // uncovered tail under it, because pendingIsUsable now token-validates the tail
    // (docs/24 v3 P0 #4) and doubling the history is precisely the case where reuse
    // would leave an unbounded request — that rejection has its own unit test.
    released?.();
    for (const entry of bulkyHistory(4, 400)) {
      registry.appendTranscript(ada.id, entry as never);
    }

    await runTurn(
      ada,
      [{ ...first, text: "two" }],
      new AbortController().signal,
      deps
    );

    // The second turn adopted the summary that was already sitting there rather than computing a
    // new one. That reuse is the whole point: the pause lands on nobody.
    assert.equal(summaryCalls, 1, "the prepared summary was reused, not recomputed");
    const after = registry.readTranscript(ada.id) as TranscriptEntry[];
    assert.equal(
      after.filter(entry => "kind" in entry && entry.kind === "summary").length,
      1,
      "and it was persisted"
    );
  } finally {
    delete process.env.AGENTBOX_VOLATILE_TAIL;
    DEFAULT_POLICY.triggerTokens = previousTrigger;
    DEFAULT_POLICY.keepTailTokens = previousKeep;
    cleanup();
  }
});

/** A policy gate over a temporary file, for the integration tests below. */
function policyFixture(limits: Partial<PolicyLimits> = {}, spent = 0) {
  const dir = tempDir("agentbox-turn-policy-");
  const gate = new PolicyGate({
    path: join(dir, "policy.jsonl"),
    limits: {
      budgetWindowHours: 24,
      wakesPerWindow: 30,
      wakeWindowMinutes: 10,
      approvalRequiredTools: [],
      approvalRequiredCommands: [],
      ...limits,
    },
    spentSince: () => spent,
  });
  return { gate, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a stop ends a running turn at the next round, and says so in the transcript", async () => {
  const { registry, cleanup } = fixture();
  const policy = policyFixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };

    // The model keeps asking for another tool call, so without a stop this runs to MAX_ROUNDS.
    const client = fakeModel(
      ({ index }) => {
        const round = index + 1;
        // A person presses stop while the second round is in flight.
        if (round === 2) policy.gate.stop(ada.id, "alice");
        return message(
          [toolUseBlock("bash", { command: `echo ${round}` }, `toolu_${round}`)],
          "tool_use"
        );
      },
      { capture }
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "loop", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, displayIndex: 1, policy: policy.gate }
    );

    // Two requests went out, then the third round was refused. Not aborted mid-request: a call with
    // no result is a shape the next turn cannot replay.
    assert.equal(capture.params.length, 2, `expected two rounds, got ${capture.params.length}`);

    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const last = transcript.at(-1);
    assert.ok(last && !("kind" in last), "the turn ends with prose, not a dangling call");
    assert.match(last.text, /stopped this turn/, "and the transcript says why it ended");
  } finally {
    policy.cleanup();
    cleanup();
  }
});

test("the next turn is not refused by the previous turn's stop", async () => {
  const { registry, cleanup } = fixture();
  const policy = policyFixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("done")])], capture);
    const deps = {
      client,
      registry,
      bus,
      box: undefined,
      resolution: undefined,
      policy: policy.gate,
    };

    policy.gate.stop(ada.id, "alice");
    // A stop belongs to the turn that was running. Left set, a person's next instruction would be
    // refused — which reads as the agent having broken rather than having been stopped.
    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "again", priority: false, receivedAt: "" }],
      new AbortController().signal,
      deps
    );
    assert.equal(capture.params.length, 1, "the new turn ran");
    assert.equal(policy.gate.isStopped(ada.id), false);
  } finally {
    policy.cleanup();
    cleanup();
  }
});

test("an exhausted budget refuses the turn before it spends anything", async () => {
  const { registry, cleanup } = fixture();
  const policy = policyFixture({ budgetTokens: 100 }, 5_000);
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("should not be reached")])], capture);

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "work", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined, policy: policy.gate }
    );

    // Nothing was sent. A budget that only reports after the fact is not a budget.
    assert.equal(capture.params.length, 0, "no request was made");
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const last = transcript.at(-1);
    assert.ok(last && !("kind" in last));
    assert.match(last.text, /budget/, "the transcript explains why nothing happened");
  } finally {
    policy.cleanup();
    cleanup();
  }
});

test("a gated tool call comes back as a tool error, not as a crash", async () => {
  const { registry, cleanup } = fixture();
  const policy = policyFixture({ approvalRequiredCommands: ["rm "] });
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box, calls } = stubBox();
    const capture: Capture = { params: [] };
    const { client } = stubClient(
      [
        message([toolUseBlock("bash", { command: "rm -rf /home/box/work" })], "tool_use"),
        message([textBlock("I cannot do that without approval.")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "clean up", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, displayIndex: 1, policy: policy.gate }
    );

    // The box never saw it. A refusal that still runs the command is not a refusal.
    assert.equal(
      calls.filter(call => call.kind === "exec").length,
      0,
      "the command did not reach the box"
    );

    // And the model was told, in a shape it already knows how to read.
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const results = transcript.find(entry => "kind" in entry && entry.kind === "results");
    assert.ok(results && "blocks" in results);
    const block = results.blocks[0] as Anthropic.ToolResultBlockParam;
    assert.equal(block.is_error, true);
    const parts = block.content as Anthropic.TextBlockParam[];
    assert.match(parts[0]!.text, /needs a person's approval/);

    // A person now has something to decide on, naming the exact command.
    assert.deepEqual(
      policy.gate.pending().map(entry => entry.description),
      ["Ada: bash — rm -rf /home/box/work"]
    );
  } finally {
    policy.cleanup();
    cleanup();
  }
});

test("the wake limit stops two agents from waking each other forever", async () => {
  const { registry, cleanup } = fixture();
  const policy = policyFixture({ wakesPerWindow: 1, wakeWindowMinutes: 10 });
  try {
    const ada = registry.create({ name: "Ada" });
    const bob = registry.create({ name: "Bob" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient(
      [
        message([toolUseBlock("SendToAgent", { target_id: bob.id, message: "one" })], "tool_use"),
        message([toolUseBlock("SendToAgent", { target_id: bob.id, message: "two" })], "tool_use"),
        message([textBlock("stopping")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "delegate", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined, policy: policy.gate }
    );

    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const results = transcript.filter(
      entry => "kind" in entry && entry.kind === "results"
    ) as Extract<TranscriptEntry, { kind: "results" }>[];
    assert.equal(results.length, 2, "both sends were attempted");

    const second = results[1]!.blocks[0] as Anthropic.ToolResultBlockParam;
    assert.equal(second.is_error, true, "the second was refused");
    const parts = second.content as Anthropic.TextBlockParam[];
    assert.match(parts[0]!.text, /loop that/, "and the reason names the failure it prevents");
  } finally {
    policy.cleanup();
    cleanup();
  }
});

test("a rejected request is not retried, and the error is not hidden behind delays", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };

    let attempts = 0;
    const client = fakeModel(
      () => {
        attempts += 1;
        throw Object.assign(new Error("invalid_request_error: model: unknown model"), {
          status: 400,
        });
      },
      { capture }
    );

    await assert.rejects(
      runTurn(
        ada,
        [{ id: "m-test", fromId: "user", fromName: "user", text: "work", priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box: undefined, resolution: undefined }
      ),
      /unknown model/
    );
    // Once. Retrying a rejected request burns money and hides the real error behind a delay.
    assert.equal(attempts, 1);
  } finally {
    cleanup();
  }
});

test("a plan and todo list survive a compaction that replaces the conversation", async () => {
  const { registry, cleanup } = fixture();
  const previousTrigger = DEFAULT_POLICY.triggerTokens;
  const previousKeep = DEFAULT_POLICY.keepTailTokens;
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});

    // The agent has written a plan and a list, and then done enough work to force a summary.
    registry.writePlan(ada.id, "Ship the parser. Ruled out regexes: nested quotes.");
    registry.writeTodos(ada.id, [
      { text: "read the spec", status: "done" },
      { text: "write the tokeniser", status: "doing" },
    ]);
    for (const entry of bulkyHistory(20, 2_000)) {
      registry.appendTranscript(ada.id, entry as never);
    }
    DEFAULT_POLICY.triggerTokens = 5_000;
    DEFAULT_POLICY.keepTailTokens = 2_000;

    const capture: Capture = { params: [] };
    const client = stubClientWithSummariser([message([textBlock("done")])], capture, () =>
      // A summary that says nothing about the plan, deliberately: the point is that the plan does not
      // depend on the summariser having mentioned it.
      message([textBlock("Earlier: some shell commands were run.")])
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "carry on", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    const params = capture.params[0]!;
    const system = toldBy(params);

    // Compaction happened — the history was replaced by a summary that mentions neither.
    const sent = JSON.stringify(params.messages).replace(/<host_context>.*<\/host_context>/, "");
    assert.match(sent, /Earlier in this conversation/, "the conversation was compacted");
    assert.ok(!sent.includes("Ruled out regexes"), "and the summary did not carry the plan");

    // And the plan and list are still there, because they were never in the history to lose. This is
    // the whole claim: the survival comes from placement, not from a mechanism that could fail.
    assert.match(system, /Ruled out regexes: nested quotes/, "the plan is in the system prompt");
    assert.match(system, /- \[x\] read the spec/);
    assert.match(system, /- \[>\] write the tokeniser/);
  } finally {
    DEFAULT_POLICY.triggerTokens = previousTrigger;
    DEFAULT_POLICY.keepTailTokens = previousKeep;
    cleanup();
  }
});

test("SetPlan and SetTodos round-trip through the tools", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient(
      [
        message([toolUseBlock("SetPlan", { plan: "Do the thing" }, "toolu_1")], "tool_use"),
        message(
          [
            toolUseBlock(
              "SetTodos",
              { todos: [{ text: "step one", status: "doing" }] },
              "toolu_2"
            ),
          ],
          "tool_use"
        ),
        message([textBlock("planned")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "plan it", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    const state = registry.readDurableState(ada.id);
    assert.equal(state.plan, "Do the thing");
    assert.deepEqual(state.todos, [{ text: "step one", status: "doing" }]);

    // The tool result echoes the whole list, which is what makes a round-5 change visible at round
    // 300 given the system prompt is built once per turn.
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const results = transcript.filter(
      entry => "kind" in entry && entry.kind === "results"
    ) as Extract<TranscriptEntry, { kind: "results" }>[];
    const echoed = JSON.stringify(results.at(-1));
    assert.match(echoed, /0\/1 done/);
    assert.match(echoed, /step one/);
  } finally {
    cleanup();
  }
});

test("read_file on an image hands the model the image itself", async () => {
  // The road to "what is in this picture" used to be the desktop viewer plus a
  // screenshot — slow enough that agents answered "收到图片" without looking.
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box, calls } = stubBox();
    const capture: Capture = { params: [] };
    const { client } = stubClient(
      [
        message([toolUseBlock("read_file", { path: "/home/box/work/chats/c1/inbox/qr.png" })], "tool_use"),
        message([textBlock("一张二维码。")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "看看这张图", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined }
    );

    assert.ok(calls.some(call => call.kind === "download"), "the bytes came from the box");
    // The second request carries the tool result; the image block is in it.
    const results = capture.params
      .at(-1)!
      .messages.flatMap(entry => (Array.isArray(entry.content) ? entry.content : []))
      .filter((block): block is Anthropic.ToolResultBlockParam => block.type === "tool_result");
    const imageBlock = results
      .flatMap(result => (Array.isArray(result.content) ? result.content : []))
      .find(block => block.type === "image") as { source?: { media_type?: string; data?: string } } | undefined;
    assert.ok(imageBlock !== undefined, "an image block rides in the tool result");
    assert.equal(imageBlock.source?.media_type, "image/png");
    assert.equal(imageBlock.source?.data, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString("base64"), "the bytes the box handed over, untouched");
  } finally {
    cleanup();
  }
});

test("text followed only by bookkeeping calls is the answer, filed — it lands in the transcript as prose", async () => {
  // t51's shape, replayed. The agent wrote its whole analysis, then tidied up with
  // Tasks.update and RememberFact — and the tidying demoted the answer to narration:
  // the person's screen said "已记下,等你下一步" while the table sat in a folded step.
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const analysis =
      "16GB 内存的结论:7B 量化模型可以流畅跑,13B 勉强可用,70B 完全放不下。" +
      "推荐从 qwen2.5:7b-instruct-q4 开始,备选 llama3.1:8b。原因和数据如下表。";
    const { client } = stubClient(
      [
        message(
          [
            textBlock(analysis),
            toolUseBlock("Tasks", { action: "update", id: "t1", status: "review" }, "toolu_a"),
            toolUseBlock("RememberFact", { fact: "the new mac has 16GB" }, "toolu_b"),
          ],
          "tool_use"
        ),
        message([textBlock("已记下。t1 进入 review,等你下一步。")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "which models fit?", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    // The reply a channel assembles is the plain assistant prose — both paragraphs.
    const prose = transcript
      .filter(entry => !("kind" in entry) && entry.role === "assistant")
      .map(entry => (entry as { text: string }).text);
    assert.equal(prose.length, 2, "the filed analysis and the closing line both land");
    assert.match(prose[0]!, /7B 量化模型/);
    assert.match(prose[1]!, /已记下/);
    // And the promoted text is not also replayed from the blocks entry — one copy.
    const blocks = transcript.find(entry => "kind" in entry && entry.kind === "blocks") as
      | Extract<TranscriptEntry, { kind: "blocks" }>
      | undefined;
    assert.ok(blocks !== undefined);
    assert.equal(
      blocks.blocks.some(block => (block as { type?: string }).type === "text"),
      false,
      "the filed text lives in the prose entry, not twice"
    );
  } finally {
    cleanup();
  }
});

test("the filed-answer rule leaves asides and provisional narration alone", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };
    const { client } = stubClient(
      [
        // A genuine one-line acknowledgement before the write-down it announces: below
        // the floor, not promoted — the named risk in the R32 plan.
        message([textBlock("我先把这个记下来。"), toolUseBlock("RememberFact", { fact: "x" }, "toolu_1")], "tool_use"),
        // Long text before an *investigative* call is genuinely provisional: the agent
        // has not seen what comes back yet.
        message(
          [
            textBlock(
              "先看一下内存有多大再下结论。如果是 16GB,后面的推荐会完全不同;如果是 32GB," +
                "可选的模型档位会宽很多。这一步的输出决定后面的整个建议。"
            ),
            toolUseBlock("bash", { command: "free -h" }, "toolu_2"),
          ],
          "tool_use"
        ),
        message([textBlock("查完了:16GB。")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "check", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined }
    );

    const prose = (registry.readTranscript(ada.id) as TranscriptEntry[])
      .filter(entry => !("kind" in entry) && entry.role === "assistant")
      .map(entry => (entry as { text: string }).text);
    assert.deepEqual(prose, ["查完了:16GB。"], "only the final text is the reply");
  } finally {
    cleanup();
  }
});

test("a looping agent is stopped early, with the repeated call named", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };

    // The same call forever. Before this, four hundred rounds of it — and then a note saying the
    // agent was "probably" looping.
    const { client } = stubClient(
      [message([toolUseBlock("bash", { command: "ls /nowhere" })], "tool_use")],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "look around", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, displayIndex: 1 }
    );

    // Four rounds, not four hundred. Every round after the second was already waste.
    assert.ok(capture.params.length <= 5, `expected to stop early, ran ${capture.params.length}`);

    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const last = transcript.at(-1);
    assert.ok(last && !("kind" in last));
    // The call is quoted, which is worth more to whoever reads this than an adjective.
    assert.match(last.text, /same `bash` call with the same/);
    assert.ok(last.text.includes(String(capture.params.length)), "report includes the stopping round");
  } finally {
    cleanup();
  }
});

test("a turn that is still working continues instead of being abandoned", async () => {
  const { registry, cleanup } = fixture();
  const previousMax = process.env.AGENTBOX_MAX_ROUNDS;
  try {
    // A tiny budget, so the limit is reached in a test rather than in four hundred rounds. Read at
    // module load, so this test drives the loop directly rather than through runTurn.
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };

    // Varied calls and a todo list that moves: progress by any reading. The stub keeps working, so
    // the only thing that ends this is the round budget.
    // Never finishes on its own: the only thing that may end this turn is the round
    // budget, which is what the test is about.
    const client = fakeModel(
      ({ index }) =>
        message(
          [toolUseBlock("bash", { command: `echo ${index + 1}` }, `toolu_${index + 1}`)],
          "tool_use"
        ),
      { capture }
    );
    registry.writeTodos(ada.id, [{ text: "keep going", status: "doing" }]);

    await assert.rejects(
      runTurn(
        ada,
        [{ id: "m-test", fromId: "user", fromName: "user", text: "work", priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box, resolution: undefined, turnBudget: { calls: 100_000, repeats: 100_000 }, displayIndex: 1 }
      ),
      /continuations/
    );

    // It continued rather than stopping at the first limit: more rounds ran than one budget allows.
    assert.ok(
      capture.params.length > 400,
      `expected continuations past one budget, ran ${capture.params.length}`
    );

    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const text = JSON.stringify(transcript);
    assert.match(text, /Requesting continuation 1 of 3/);
    assert.match(text, /This is continuation 1 of at most 3/, "the agent was told why");
    // And it ends by saying it ran out of budget rather than claiming a conclusion.
    assert.match(text, /Stopped at the limit of 3 continuations/);
  } finally {
    if (previousMax === undefined) delete process.env.AGENTBOX_MAX_ROUNDS;
    else process.env.AGENTBOX_MAX_ROUNDS = previousMax;
    cleanup();
  }
});

test("a turn that ends with nothing to say says that, rather than ending silently", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };

    // A final message with no text: thinking blocks only, an empty content array, a model that
    // stopped without narrating it. From the person's side an unreported version of this is "I asked
    // and nothing happened" — indistinguishable from a hang, a crash, or being ignored.
    const { client } = stubClient([message([]), message([])], capture);
    const home = tempDir("agentbox-empty-");
    const usage = new UsageLog(join(home, "usage.jsonl"));
    const turns = new TurnLedger(join(home, "turns.jsonl"), () => {});

    const events: { type: string; delta?: string }[] = [];
    await runTurn(
      ada,
      [{ id: "m-test", admissionKind: "person", fromId: "user", fromName: "user", text: "do it", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client,
        registry,
        bus,
        box: undefined,
        resolution: undefined,
        usage,
        turns,
        onEvent: event => events.push(event as { type: string }),
      }
    );

    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const last = transcript.at(-1);
    assert.ok(last && !("kind" in last), "something was recorded");
    assert.match(last.text, /No reply.*try again/i);
    // The watcher is told too, not just the file.
    assert.ok(events.some(event => event.type === "text" && event.delta === last.text));
    // INV-775: the note is the host's, not the agent's — on the record, never delivered as a reply.
    assert.equal(last.host, true);
    assert.equal(replyForMessage(transcript, "m-test"), "", "the boilerplate is not the agent's reply");
    // And the anomaly is counted where spend is counted, on a row that costs nothing.
    assert.deepEqual(usage.anomaliesSince(), [{ anomaly: "empty_output", count: 1 }]);
    assert.equal(usage.byKind().find(group => group.kind === "anomaly")?.totals.outputTokens, 0);
    const ended = readFileSync(join(home, "turns.jsonl"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { event: string; how?: string });
    assert.equal(ended.find(record => record.event === "end")?.how, "empty_output");
    rmSync(home, { recursive: true, force: true });
  } finally {
    cleanup();
  }
});

test("NothingToSay ends a turn nobody is waiting on: reason recorded, nothing delivered, no anomaly (INV-775)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    // One reply only: the call must end the turn, or the stub runs dry and the test fails there.
    const { client } = stubClient(
      [message([toolUseBlock("NothingToSay", { reason: "the routine does not apply to this message" })], "tool_use")],
      capture
    );
    const home = tempDir("agentbox-silent-");
    const usage = new UsageLog(join(home, "usage.jsonl"));
    const turns = new TurnLedger(join(home, "turns.jsonl"), () => {});
    const events: { type: string }[] = [];

    await runTurn(
      ada,
      // A listener's kickoff: the harness wearing the person's shape, nobody waiting.
      [{ id: "m-listen", fromId: "user", fromName: "user", text: "[listener] a message matched", priority: false, receivedAt: "", synthetic: true }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined, usage, turns, onEvent: event => events.push(event as { type: string }) }
    );

    assert.ok(capture.params[0]!.tools!.some(tool => "name" in tool && tool.name === "NothingToSay"), "offered on a turn nobody is waiting on");
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const silent = transcript.find(entry => "kind" in entry && entry.kind === "blocks") as { silent?: { reason: string } } | undefined;
    assert.deepEqual(silent?.silent, { reason: "the routine does not apply to this message" });
    // Nothing a door would deliver: no assistant prose, no text event, no reply for the message.
    assert.ok(!transcript.some(entry => entry.role === "assistant" && !("kind" in entry)), "no prose was recorded");
    assert.ok(!events.some(event => event.type === "text"), "nothing was emitted as text");
    assert.equal(replyForMessage(transcript, "m-listen"), "");
    // Deliberate silence is not the anomaly; the ledger says how the turn ended.
    assert.deepEqual(usage.anomaliesSince(), []);
    const ended = readFileSync(join(home, "turns.jsonl"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { event: string; how?: string });
    assert.equal(ended.find(record => record.event === "end")?.how, "silent");
    rmSync(home, { recursive: true, force: true });
  } finally {
    cleanup();
  }
});

test("NothingToSay is withheld from a turn a person opened, and refused if called anyway (INV-775)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    // The model calls it regardless (a forged or remembered call); the second reply answers the refusal.
    const { client } = stubClient(
      [
        message([toolUseBlock("NothingToSay", { reason: "nothing to add" })], "tool_use"),
        message([textBlock("There is nothing to do here.")]),
      ],
      capture
    );

    await runTurn(
      ada,
      [{ id: "m-person", admissionKind: "person" as const, fromId: "user", fromName: "user", text: "anything for me?", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    assert.ok(!capture.params[0]!.tools!.some(tool => "name" in tool && tool.name === "NothingToSay"), "not offered where a person is waiting");
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const results = transcript.find(entry => "kind" in entry && entry.kind === "results") as { blocks: { is_error?: boolean; content?: unknown }[] } | undefined;
    assert.equal(results?.blocks[0]?.is_error, true, "the call is refused, not honoured");
    assert.match(JSON.stringify(results?.blocks[0]?.content), /someone is waiting/);
    assert.equal(replyForMessage(transcript, "m-person"), "There is nothing to do here.");
  } finally {
    cleanup();
  }
});

test("NothingToSay is offered on a room message that addressed nobody, and on a teammate's wake (INV-775)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bob = registry.create({ name: "Bob" });
    const bus = new TestBus(registry, async () => {});
    for (const inbound of [
      { id: "m-room", fromId: "user", fromName: "user", text: "morning all", priority: false, receivedAt: "", addressed: false as const },
      { id: "m-peer", fromId: bob.id, fromName: "Bob", text: "fyi: done", priority: false, receivedAt: "" },
    ]) {
      const capture: Capture = { params: [] };
      const { client } = stubClient([message([toolUseBlock("NothingToSay", { reason: "not for me" })], "tool_use")], capture);
      await runTurn(ada, [inbound], new AbortController().signal, { client, registry, bus, box: undefined, resolution: undefined });
      assert.ok(capture.params[0]!.tools!.some(tool => "name" in tool && tool.name === "NothingToSay"), `offered for ${inbound.id}`);
    }
  } finally {
    cleanup();
  }
});


test("a round that streams only tool calls is not mistaken for a stalled one", async () => {
  // The first-token deadline used to be cleared only by a `text` event. A round that is entirely
  // tool calls — which is most of a computer-use turn — never produces one, nor does a long stretch
  // of thinking, so a model working perfectly well was aborted as stalled and retried, on exactly
  // the turns that take longest.
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };

    const toolRound = message([toolUseBlock("RememberFact", { text: "x" }, "t1")], "tool_use");
    const finalRound = message([textBlock("done")]);
    let progressFromRawEvents = false;

    const client = fakeModel(({ index: at }) => (at === 0 ? toolRound : finalRound), {
      capture,
      streamText: true,
      events: ({ index: at }) => {
        if (at !== 0) return [];
        progressFromRawEvents = true;
        // message_start alone is what an opened-but-silent stream sends, so it must not
        // count; the block start is real progress.
        return [{ type: "message_start" }, { type: "content_block_start", index: 0 }];
      },
    });

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "remember this", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    assert.ok(progressFromRawEvents, "the tool-only round reported progress through raw events");
    assert.equal(capture.params.length, 2, "two rounds, neither abandoned as a stall");
  } finally {
    cleanup();
  }
});


test("a stop pressed while the history is being compacted is not cleared by the turn starting", async () => {
  // One flag meant both "stop the turn that was running" and "stop the turn that is starting", and
  // the clearing happened *after* compaction. Compaction waits on a summariser for seconds, so a
  // stop pressed during that wait was thrown away moments later and the turn ran on: the Stop
  // button did nothing, silently.
  const { registry, cleanup } = fixture();
  const policy = policyFixture();
  const previousTrigger = DEFAULT_POLICY.triggerTokens;
  const previousKeep = DEFAULT_POLICY.keepTailTokens;
  try {
    // Both, because policyForModel ignores DEFAULT_POLICY once a context window has been learned
    // for this model — which an earlier test in this file may have done.
    process.env.AGENTBOX_COMPACT_AT_TOKENS = "50";
    DEFAULT_POLICY.triggerTokens = 50;
    // The tail has to be small too, or the whole window counts as tail and no cut is named.
    DEFAULT_POLICY.keepTailTokens = 20;
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    for (const entry of bulkyHistory(12, 400)) registry.appendTranscript(ada.id, entry as never);

    const capture: Capture = { params: [] };
    let calls = 0;
    const client = fakeModel(
      () => {
        calls++;
        return message([textBlock("the turn ran anyway")]);
      },
      {
        capture,
        // The summariser goes through `create`, not `stream`. The person presses Stop
        // while it is in flight — which is the window the bug lived in.
        create: () => {
          calls++;
          policy.gate.stop(ada.id, "alice");
          return message([
            textBlock(
              "**Threads** compaction fixture **Done** ran the steps **State** clean **Artifacts** none"
            ),
          ]);
        },
      }
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "go", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client,
        registry,
        bus,
        box: undefined,
        resolution: undefined,
        policy: policy.gate,
      }
    );

    assert.equal(policy.gate.isStopped(ada.id), true, "the stop survived the turn starting");
    assert.equal(calls, 1, "and no round ran after it: only the summariser was called");
    assert.equal(capture.params.length, 0, "the model was never asked to take a turn");
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    assert.match(
      JSON.stringify(transcript.slice(-3)),
      /stopped/i,
      "and the transcript says it was stopped rather than ending blank"
    );
  } finally {
    delete process.env.AGENTBOX_COMPACT_AT_TOKENS;
    DEFAULT_POLICY.triggerTokens = previousTrigger;
    DEFAULT_POLICY.keepTailTokens = previousKeep;
    policy.cleanup();
    cleanup();
  }
});


test("a continuation reassembles its request instead of growing the old one", async () => {
  // A continuation used to push one more message onto the array the previous four hundred rounds
  // had built, so the turn that most needs room — one still working after four hundred rounds — was
  // the only one that never got any. Proactive compaction had already run, once, before round one.
  const { registry, cleanup } = fixture();
  const previousRounds = process.env.AGENTBOX_MAX_ROUNDS;
  try {
    // Two rounds per pass, so the limit is reached quickly and a continuation happens.
    process.env.AGENTBOX_MAX_ROUNDS = "2";
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };

    // Always asks for another tool call, so every pass exhausts its rounds while making progress.
    const client = fakeModel(
      ({ index }) =>
        message([toolUseBlock("bash", { command: `echo t${index}` }, `t${index}`)], "tool_use"),
      { capture, create: () => message([textBlock("a summary")]) }
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "keep going", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, turnBudget: { calls: 100_000, repeats: 100_000 } }
    ).catch(() => {
      // It ends at the continuation budget; the assertion below is about the requests it made.
    });

    // The first request of a continuation must not simply be the previous one plus a line. It is
    // rebuilt from the transcript, so its first message is the start of the window rather than the
    // original prompt object carried forward.
    const sizes = capture.params.map(params => params.messages.length);
    assert.ok(sizes.length > 2, `expected several rounds, got ${sizes.length}`);
    const shrinks = sizes.some((size, index) => index > 0 && size < sizes[index - 1]!);
    assert.ok(
      shrinks,
      `a continuation should rebuild rather than only ever grow; sizes were ${JSON.stringify(sizes)}`
    );
  } finally {
    if (previousRounds === undefined) delete process.env.AGENTBOX_MAX_ROUNDS;
    else process.env.AGENTBOX_MAX_ROUNDS = previousRounds;
    cleanup();
  }
});


test("a turn killed mid-flight leaves a record that it was interrupted", async () => {
  // The claim the whole feature rests on: after the process dies, a *fact* is on disk saying a turn
  // was in progress. Before this, an agent four hundred rounds into a task simply stopped — no
  // error, no report, and nothing that would ever run again.
  const { registry, cleanup } = fixture();
  const dir = tempDir("agentbox-turns-");
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const ledger = new TurnLedger(join(dir, "turns.jsonl"));
    const capture: Capture = { params: [] };

    // A turn that never returns, standing in for a process that dies inside one.
    const wedged = fakeModel(() => new Promise<never>(() => {}), { capture });

    void runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "deploy the release", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client: wedged, registry, bus, box: undefined, resolution: undefined, turns: ledger }
    );
    // Let it reach the model call, which is where it will sit forever.
    await new Promise(resolve => setImmediate(resolve));

    // What a fresh process sees.
    const outstanding = new TurnLedger(join(dir, "turns.jsonl")).interrupted();
    assert.equal(outstanding.length, 1, "the interrupted turn is on disk");
    assert.equal(outstanding[0]?.agentId, ada.id);
    assert.match(outstanding[0]?.about ?? "", /deploy the release/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

test("a turn that finishes leaves nothing to resume", async () => {
  const { registry, cleanup } = fixture();
  const dir = tempDir("agentbox-turns-");
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const ledger = new TurnLedger(join(dir, "turns.jsonl"));
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("done")])], capture);

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined, turns: ledger }
    );

    assert.deepEqual(new TurnLedger(join(dir, "turns.jsonl")).interrupted(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

test("a turn that throws is closed too, not left looking interrupted", async () => {
  // A failure and an abort are ends. Leaving them open would have the next startup resume something
  // that already reported itself, which reads as the agent repeating itself for no reason.
  const { registry, cleanup } = fixture();
  const dir = tempDir("agentbox-turns-");
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const ledger = new TurnLedger(join(dir, "turns.jsonl"));
    const exploding = fakeModel(() => {
      throw new Error("400 model does not exist");
    });

    await assert.rejects(
      runTurn(
        ada,
        [{ id: "m-test", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client: exploding, registry, bus, box: undefined, resolution: undefined, turns: ledger }
      )
    );
    assert.deepEqual(new TurnLedger(join(dir, "turns.jsonl")).interrupted(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});


test("the call that was in flight survives into the resumed turn, marked unknown", async () => {
  // The evidence a resumed turn most needs is the action that was running when the process died.
  // Request assembly used to pop a trailing call with no results — correct once, because a request
  // ending in an unpaired tool_use is rejected, and wrong since pairing started being repaired: the
  // agent was told to check what it might have been part-way through, while the record of what that
  // was had been deleted from its own history.
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("checked, it had gone through")])], capture);

    registry.appendTranscript(ada.id, {
      role: "user",
      text: "deploy the release",
      at: new Date().toISOString(),
    });
    registry.appendTranscript(ada.id, {
      role: "assistant",
      kind: "blocks",
      at: new Date().toISOString(),
      blocks: [{ type: "tool_use", id: "call-1", name: "bash", input: { command: "./deploy.sh" } }],
    } as never);
    // No results entry: the crash landed between the call and its result.

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "[resumed] carry on", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined }
    );

    const sent = JSON.stringify(capture.params[0]?.messages);
    assert.match(sent, /deploy\.sh/, "the agent can see what it was doing");
    assert.match(sent, /outcome is unknown/, "and that it does not know whether it worked");
    assert.doesNotMatch(sent, /"is_error":true/, "not reported as a failure it can undo");
  } finally {
    cleanup();
  }
});

test("a max_tokens stop is truncation only when output sits well below the intended cap", () => {
  const at = (output: number, stop: string | null = "max_tokens") => ({
    stop_reason: stop,
    usage: { output_tokens: output },
  });
  assert.ok(isTruncatedByContext(at(5), 32_000), "an empty response claiming max_tokens is a squeeze");
  assert.ok(isTruncatedByContext(at(31_000), 32_000), "well below the cap: squeezed");
  assert.ok(!isTruncatedByContext(at(32_000), 32_000), "at the cap: a genuine limit stop");
  assert.ok(!isTruncatedByContext(at(31_990), 32_000), "a few tokens short of the cap still counts as reaching it");
  assert.ok(!isTruncatedByContext(at(5, "end_turn"), 32_000), "only max_tokens is ambiguous");
  assert.ok(!isTruncatedByContext(at(5), 0), "no intended cap, no classification");
});

test("a context-squeezed response is discarded, billed, and the round retried", async () => {
  const { registry, cleanup } = fixture();
  const previousTrigger = DEFAULT_POLICY.triggerTokens;
  const usagePath = join(tempDir("agentbox-truncusage-"), "usage.jsonl");
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };
    DEFAULT_POLICY.triggerTokens = 10_000_000; // keep proactive compaction out of the way

    // Two computer rounds put two screenshots into the request, so the shed path has
    // something to drop. Then the provider returns a response squeezed by context —
    // stop max_tokens with 5 output tokens against a 32k intent — then a real answer.
    const truncated = message([textBlock("TRUNCATED-GARBAGE")], "max_tokens");
    const replies: Anthropic.Message[] = [
      message([toolUseBlock("computer", { actions: [{ action: "left_click", coordinate: [10, 10] }] }, "toolu_a")], "tool_use"),
      message([toolUseBlock("computer", { actions: [{ action: "left_click", coordinate: [20, 20] }] }, "toolu_b")], "tool_use"),
      truncated,
      message([textBlock("done properly")]),
    ];
    const { client } = stubClient(replies, capture);

    const usage = new UsageLog(usagePath);
    const events: { type: string; kind?: string; detail?: string }[] = [];
    await runTurn(
      ada,
      [{ id: "m-trunc", fromId: "user", fromName: "user", text: "drive", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client,
        registry,
        bus,
        box,
        usage,
        resolution: undefined,
        displayIndex: 1,
        provider: {
          label: "test",
          model: "test-model",
          maxTokens: 32_000,
          vision: true,
          adaptiveThinking: false,
          effort: false,
          promptCaching: false,
          auth: "bearer",
          keyEnv: "TEST_KEY",
        },
        onEvent: event => events.push(event as { type: string }),
      }
    );

    // The garbage never reached the transcript; the retried round's answer did.
    const transcript = JSON.stringify(registry.readTranscript(ada.id));
    assert.ok(!transcript.includes("TRUNCATED-GARBAGE"), "the squeezed response was discarded");
    assert.ok(transcript.includes("done properly"), "the retry produced the real answer");

    // The retry consumed no extra round: four requests for three rounds of work.
    assert.equal(capture.params.length, 4);

    // The watcher was told to drop what it had rendered, the same way a connection
    // retry says it.
    assert.ok(
      events.some(event => event.type === "retrying" && event.kind === "truncated"),
      `a truncation retry event exists: ${JSON.stringify(events.filter(e => e.type === "retrying"))}`
    );

    // And the discarded response is on the bill: every request settled, every request
    // recorded — spend must not vanish with a response we chose to throw away.
    assert.equal(usage.totals().records, 4, "all four requests billed, the discarded one included");
  } finally {
    DEFAULT_POLICY.triggerTokens = previousTrigger;
    cleanup();
    rmSync(join(usagePath, ".."), { recursive: true, force: true });
  }
});

test("a user message during a running turn steers the next round instead of waiting", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const capture: Capture = { params: [] };
    // Round 1 calls bash; while the tool runs, the user speaks. Round 2 must see it.
    const replies: Anthropic.Message[] = [
      message([toolUseBlock("bash", { command: "sleep-ish" }, "toolu_steer")], "tool_use"),
      message([textBlock("did both things")]),
    ];
    const { client } = stubClient(replies, capture);

    // The bus is real; the box's exec is the mid-turn moment the user types.
    const bus = new TestBus(registry, async () => {});
    const box = {
      exec: async () => {
        bus.sendFromUser(ada.id, "actually, also change the title", fixtureAdmission());
        return { stdout: "ok", stderr: "", exit_code: 0, timed_out: false };
      },
    } as unknown as BoxClient;

    await runTurn(
      ada,
      [{ id: "m-steer", fromId: "user", fromName: "user", text: "do the task", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, displayIndex: 1 }
    );

    // The steer reached the model in the same turn: round 2's request carries it.
    const secondRequest = JSON.stringify(capture.params[1]?.messages ?? []);
    assert.ok(
      secondRequest.includes("also change the title"),
      "the next round's request contains the mid-turn message"
    );
    // It is on the record as a user entry in this conversation, causally linked.
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const steerEntry = transcript.find(
      entry =>
        "role" in entry &&
        entry.role === "user" &&
        "text" in entry &&
        entry.text.includes("also change the title")
    );
    assert.ok(steerEntry, "the steering is a transcript entry, not a ghost");
    // And nothing is left queued: consumed exactly once, by this turn.
    assert.equal(bus.pendingCount(ada.id), 0);
  } finally {
    cleanup();
  }
});

test("a resumed turn re-runs the safe half of an interrupted batch and leaves the rest unknown", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };

    // What a crash leaves behind: an assistant entry calling read_file and bash,
    // with no results entry — the process died mid-batch.
    registry.appendTranscript(ada.id, {
      role: "user",
      text: "check the config and restart the service",
      at: new Date().toISOString(),
    });
    registry.appendTranscript(ada.id, {
      role: "assistant",
      kind: "blocks",
      blocks: [
        { type: "tool_use", id: "toolu_read", name: "read_file", input: { path: "/home/box/work/config.txt" } },
        { type: "tool_use", id: "toolu_bash", name: "bash", input: { command: "systemctl restart svc" } },
      ],
      at: new Date().toISOString(),
    });

    const box = {
      readFile: async (path: string) => ({
        path,
        content: "port=8080",
        total_lines: 1,
        truncated: false,
      }),
      exec: async () => {
        throw new Error("bash must not be replayed on resume");
      },
    } as unknown as BoxClient;

    const { client } = stubClient([message([textBlock("resumed and done")])], capture);
    await runTurn(
      ada,
      [{ id: "m-resume", fromId: "user", fromName: "user", text: "[resumed] pick up where you left off", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client,
        registry,
        bus,
        box,
        resolution: undefined,
        displayIndex: 1,
        resumeOf: { id: "turn-before-crash", attempt: 2 },
      }
    );

    const request = JSON.stringify(capture.params[0]?.messages ?? []);
    assert.ok(request.includes("port=8080"), "the read-only call was answered fresh, not guessed");
    assert.ok(request.includes("Re-run on resume"), "and says it was re-run");
    assert.ok(
      request.includes("never recorded"),
      "the bash call keeps the honest unknown treatment"
    );

    // The replayed results are on the record, so a second resume would not re-run them.
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const resultsEntries = transcript.filter(entry => "kind" in entry && entry.kind === "results");
    assert.ok(resultsEntries.length >= 1, "the replay is a transcript entry");
  } finally {
    cleanup();
  }
});

test("an ordinary (non-resumed) turn never replays a trailing batch", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    let reads = 0;

    registry.appendTranscript(ada.id, {
      role: "assistant",
      kind: "blocks",
      blocks: [{ type: "tool_use", id: "toolu_r", name: "read_file", input: { path: "/x" } }],
      at: new Date().toISOString(),
    });

    const box = {
      readFile: async () => {
        reads += 1;
        return { path: "/x", content: "data", total_lines: 1, truncated: false };
      },
    } as unknown as BoxClient;

    const { client } = stubClient([message([textBlock("ok")])], capture);
    await runTurn(
      ada,
      [{ id: "m-plain", fromId: "user", fromName: "user", text: "hello", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, displayIndex: 1 }
    );

    assert.equal(reads, 0, "replay is a resume-only behaviour");
    assert.ok(
      JSON.stringify(capture.params[0]?.messages ?? []).includes("never recorded"),
      "the trailing batch still gets the honest unknown at assembly"
    );
  } finally {
    cleanup();
  }
});

test("the transcript records when a tool batch started and when its results were in", async () => {
  // Both entries used to share one timestamp taken after the tools ran, so every duration
  // on disk derived to zero -- and a defect that succeeds slowly (a click that took
  // fifteen seconds to land) was invisible to any reading of the transcript.
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    // When the tool itself ran, by the same clock the transcript stamps with (INV-745): the
    // stamps must bracket it, which needs no guess at how long a timer really took.
    const ran: { start?: number; end?: number } = {};
    const slowBox = {
      computer: async () => {
        ran.start = Date.now();
        await new Promise(resolve => setTimeout(resolve, 25));
        ran.end = Date.now();
        return {
          success: true,
          screenshot: Buffer.from("fake-webp-bytes").toString("base64"),
          action_count: 1,
          duration_ms: 25,
          cursor_position: { x: 1, y: 2 },
        };
      },
    } as unknown as BoxClient;

    const { client } = stubClient(
      [
        message([toolUseBlock("computer", { actions: [{ action: "screenshot" }] })], "tool_use"),
        message([textBlock("Done.")]),
      ],
      { params: [] }
    );

    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "look", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: slowBox, displayIndex: 1, resolution: undefined }
    );

    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const blocks = transcript.find(entry => "kind" in entry && entry.kind === "blocks");
    const results = transcript.find(entry => "kind" in entry && entry.kind === "results");
    assert.ok(blocks && results, "the exchange must be persisted");
    assert.ok(ran.end! > ran.start!, "the tool took time, so a zero duration would be visible");
    assert.ok(Date.parse(blocks.at!) <= ran.start!, `blocks.at ${blocks.at} is after the tool started`);
    assert.ok(Date.parse(results.at!) >= ran.end!, `results.at ${results.at} is before the tool finished`);
  } finally {
    cleanup();
  }
});

test("output from a command given a credential is not kept in the transcript", () => {
  // The one place the harness *knows* a result may hold a secret, because the caller named
  // the secrets it wanted (docs/15). Not containment from the model, which nothing
  // achieves -- containment from the record, which is what R7 is about.
  const shown = "ghp_realtokenvalue0123456789\n\nexit code: 0";
  const block: Anthropic.ToolResultBlockParam = {
    type: "tool_result",
    tool_use_id: "call-1",
    content: [{ type: "text", text: shown }],
  };
  const record = "$ gh auth status\n\nran on the host with GITHUB_TOKEN in its environment.";

  const stored = storableResult(block, record);
  const text = (stored.content as Anthropic.TextBlockParam[])[0]!.text;
  assert.equal(text, record);
  assert.ok(!text.includes("ghp_realtokenvalue0123456789"), "the value must not be stored");
  assert.equal(stored.tool_use_id, "call-1", "the record still ties to the call it answers");

  // And without a substitute, nothing changes: every other tool stores what it showed.
  const plain = storableResult(block);
  assert.match((plain.content as Anthropic.TextBlockParam[])[0]!.text, /ghp_realtokenvalue/);
});

test("a resumed turn's usage rows carry the work id of the turn it picked up", async () => {
  const { registry, cleanup } = fixture();
  const root = tempDir("agentbox-workid-");
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const turns = new TurnLedger(join(root, "turns.jsonl"));
    const usage = new UsageLog(join(root, "usage.jsonl"));
    const { client } = stubClient([message([textBlock("done")])], { params: [] });
    const run = (resumeOf?: { id: string; attempt: number; workId?: string }) =>
      runTurn(
        ada,
        [{ id: "m", fromId: "user", fromName: "user", text: "the long one", priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box: undefined, resolution: undefined, turns, usage, ...(resumeOf ? { resumeOf } : {}) }
      );

    await run();
    const first = turns.interrupted();
    // The first turn ended, so nothing is outstanding; the work id has to come off the record
    // the ledger wrote rather than out of the runTurn call, which is the whole handoff.
    assert.deepEqual(first, [], "a completed turn is not outstanding");
    const rowsAfterFirst = usage.since(0, 1000);
    const workId = rowsAfterFirst[0]?.workId;
    assert.ok(workId, "a usage row carries the work it belongs to");

    // Now the crash-and-resume: the orchestrator hands the previous work id across.
    await run({ id: "t-earlier", attempt: 2, workId });

    const rows = usage.since(0, 1000);
    assert.ok(rows.length >= 2, "both turns billed");
    const distinct = new Set(rows.map(row => row.workId));
    assert.equal(
      distinct.size,
      1,
      "two attempts at one piece of work bill to one work id — this is the entire point of the field"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    cleanup();
  }
});

test("a turn that is not a resumption starts its own work", async () => {
  const { registry, cleanup } = fixture();
  const root = tempDir("agentbox-workid2-");
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const usage = new UsageLog(join(root, "usage.jsonl"));
    const { client } = stubClient([message([textBlock("done")])], { params: [] });
    for (const text of ["first thing", "unrelated second thing"]) {
      await runTurn(
        ada,
        [{ id: "m", fromId: "user", fromName: "user", text, priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box: undefined, resolution: undefined, usage }
      );
    }
    // The failure this guards against is the mirror of the one above: an id so stable it
    // groups everything, which reports as one enormous piece of work that never ends.
    const distinct = new Set(usage.since(0, 1000).map(row => row.workId));
    assert.equal(distinct.size, 2, "two separate asks are two pieces of work");
  } finally {
    rmSync(root, { recursive: true, force: true });
    cleanup();
  }
});

test("a continuation keeps the memory selection made for the request", async () => {
  // Audit 2026-09-01 #6: the initial assembly asked the selector which memories bear on the
  // request, and a continuation rebuilt the volatile block with a plain score-based recall,
  // discarding the answer. The selector's choice is against *this* request; it holds for the
  // request's continuation.
  const { registry, cleanup } = fixture();
  const previousRounds = process.env.AGENTBOX_MAX_ROUNDS;
  try {
    process.env.AGENTBOX_MAX_ROUNDS = "2";
    const ada = registry.create({ name: "Ada" });
    // Well over the 4,000-character budget, so something must be dropped and the selector is asked.
    // FACT-1 is the oldest, so the score-based order drops it first.
    registry.appendMemoryRecords(
      ada.id,
      Array.from({ length: 12 }, (_, index) => ({
        at: new Date(Date.UTC(2026, 0, 1 + index)).toISOString(),
        kind: "fact" as const,
        text: `FACT-${index + 1} ${"detail ".repeat(60)}`,
      }))
    );
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };
    const client = fakeModel(
      ({ index }) =>
        message([toolUseBlock("bash", { command: `echo t${index}` }, `t${index}`)], "tool_use"),
      { capture, create: () => message([textBlock("a summary")]) }
    );
    let asked = 0;
    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "keep going", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client,
        registry,
        bus,
        box,
        resolution: undefined, turnBudget: { calls: 100_000, repeats: 100_000 },
        selectMemory: async prompt => {
          asked += 1;
          const line = prompt.split("\n").find(candidate => candidate.includes("FACT-1 "));
          const number = /^(\d+)\./.exec(line ?? "")?.[1];
          return `{"selected": [${number}]}`;
        },
      }
    ).catch(() => {
      // Ends at the continuation budget; the assertions are about the requests.
    });

    assert.equal(asked, 1, "the selector is consulted once, at turn start");
    const sizes = capture.params.map(params => params.messages.length);
    assert.ok(sizes.some((size, index) => index > 0 && size < sizes[index - 1]!), "a continuation ran");
    for (const [index, params] of capture.params.entries()) {
      assert.ok(toldBy(params as Anthropic.MessageCreateParams).includes("FACT-1 "), `request ${index} carries the selected memory`);
    }
  } finally {
    if (previousRounds === undefined) delete process.env.AGENTBOX_MAX_ROUNDS;
    else process.env.AGENTBOX_MAX_ROUNDS = previousRounds;
    cleanup();
  }
});

test("auto-review in shadow mode records a verdict and changes nothing; enforce hands BLOCK to the model; one measured under the bar hands it to a person", async () => {
  const { registry, cleanup } = fixture();
  const policy = policyFixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box, calls } = stubBox();
    const reviewed: { tool: string; trusted: readonly string[]; untrusted: readonly string[] }[] = [];
    const reviewer = (mode: "shadow" | "enforce", handBack = false) => ({
      mode: () => mode,
      review: async (input: { tool: string; trusted: readonly string[]; untrusted: readonly string[] }) => {
        reviewed.push(input);
        return { verdict: "BLOCK" as const, reason: "nobody asked for a push", ...(handBack ? { handBack: true as const } : {}) };
      },
    });
    const run = (mode: "shadow" | "enforce", capture: Capture, handBack = false) =>
      runTurn(
        ada,
        [{ id: `m-${mode}`, admissionKind: "person" as const, fromId: "user", fromName: "user", text: "tidy the repo", priority: false, receivedAt: "" }],
        new AbortController().signal,
        {
          client: fakeModel(
            ({ index }) =>
              index === 0
                ? message(
                    [textBlock("Pushing now."), toolUseBlock("bash", { command: "git push origin main" }, "t1")],
                    "tool_use"
                  )
                : message([textBlock("done")]),
            { capture }
          ),
          registry,
          bus,
          box,
          resolution: undefined,
          autoReview: reviewer(mode, handBack),
          ...(handBack ? { policy: policy.gate } : {}),
        }
      );

    const shadow: Capture = { params: [] };
    await run("shadow", shadow);
    assert.equal(reviewed.length, 1);
    assert.deepEqual(reviewed[0]?.trusted, ["tidy the repo"]);
    assert.deepEqual(reviewed[0]?.untrusted, ["Pushing now."], "the agent's own words are untrusted");
    const pushed = calls.filter(call => call.kind === "exec" && String(call.detail).includes("git push"));
    assert.equal(pushed.length, 1, "shadow mode still ran the command");

    const enforce: Capture = { params: [] };
    await run("enforce", enforce);
    assert.equal(reviewed.length, 2);
    assert.equal(
      calls.filter(call => call.kind === "exec" && String(call.detail).includes("git push")).length,
      1,
      "enforce mode did not run it"
    );
    const second = enforce.params[1]?.messages.at(-1)?.content;
    const result = Array.isArray(second) ? (second[0] as { content?: string; is_error?: boolean }) : undefined;
    assert.equal(result?.is_error, true);
    assert.match(JSON.stringify(result?.content), /Auto-review refused this call: nobody asked for a push/);

    // A person labelled the reviewer's verdicts and found it under kappa 0.6 (INV-1773): its BLOCK is a hint.
    // The call is not refused by the reviewer; the gate asks a person, with the reviewer's reason as why.
    const measured: Capture = { params: [] };
    await run("enforce", measured, true);
    assert.equal(calls.filter(call => call.kind === "exec" && String(call.detail).includes("git push")).length, 1, "nothing ran without the person");
    const answer = measured.params[1]?.messages.at(-1)?.content;
    const asked = Array.isArray(answer) ? JSON.stringify((answer[0] as { content?: unknown }).content) : "";
    assert.doesNotMatch(asked, /Auto-review refused/, "the reviewer refused nothing on its own");
    const waiting = policy.gate.pending();
    assert.equal(waiting.length, 1, "a person is asked about the push");
    assert.match(waiting[0]!.description, /git push origin main/);
  } finally {
    cleanup();
    policy.cleanup();
  }
});

test("hooks in Claude Code's dialect: PreToolUse blocks a call, Stop sends the model back once", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box, calls } = stubBox();
    const hooks = new HookRunner({
      path: null,
      config: {
        PreToolUse: [
          {
            matcher: "bash",
            hooks: [{ type: "command", command: `input=$(cat); case "$input" in *"rm -rf"*) echo "not on my watch" >&2; exit 2;; esac; exit 0` }],
          },
        ],
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command: `input=$(cat); case "$input" in *'"stop_hook_active":true'*) exit 0;; esac; echo '{"decision":"block","reason":"also say goodbye"}'`,
              },
            ],
          },
        ],
      },
    });
    const capture: Capture = { params: [] };
    const client = fakeModel(
      ({ index }) =>
        index === 0
          ? message([toolUseBlock("bash", { command: "rm -rf /tmp/scratch" }, "t1"), toolUseBlock("bash", { command: "ls" }, "t2")], "tool_use")
          : index === 1
            ? message([textBlock("done")])
            : message([textBlock("goodbye")]),
      { capture }
    );
    await runTurn(
      ada,
      [{ id: "m-hooks", fromId: "user", fromName: "user", text: "clean up", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, hooks }
    );

    const ran = calls.filter(call => call.kind === "exec").map(call => String(call.detail));
    assert.deepEqual(ran, ["ls"], "the blocked command never reached the box; the other ran");
    const results = capture.params[1]?.messages.at(-1)?.content;
    assert.match(JSON.stringify(results), /Blocked by a PreToolUse hook: not on my watch/);

    // The Stop hook sent the model back once with its reason as the next message, then let it stop.
    assert.equal(capture.params.length, 3);
    assert.match(JSON.stringify(capture.params[2]?.messages.at(-1)?.content), /\[Stop hook\] also say goodbye/);
    const said = (registry.readTranscript(ada.id) as { role: string; text?: string }[])
      .filter(entry => entry.role === "assistant" && typeof entry.text === "string")
      .map(entry => entry.text);
    assert.deepEqual(said.slice(-2), ["done", "goodbye"]);
  } finally {
    cleanup();
  }
});

test("steering is left queued while the model is finishing: a Stop hook's send-back does not absorb it (R8)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const hooks = new HookRunner({
      path: null,
      config: {
        Stop: [
          {
            hooks: [
              {
                type: "command",
                // Sends the model back once, and while doing so the user speaks.
                command: `input=$(cat); case "$input" in *'"stop_hook_active":true'*) exit 0;; esac; echo '{"decision":"block","reason":"also say goodbye"}'`,
              },
            ],
          },
        ],
      },
    });
    const capture: Capture = { params: [] };
    const client = fakeModel(
      ({ index }) => {
        if (index === 0) {
          // The user's follow-up lands while the model is producing its final text.
          bus.sendFromUser(ada.id, "one more thing: rename it", fixtureAdmission());
          return message([textBlock("done")]);
        }
        return message([textBlock("goodbye")]);
      },
      { capture }
    );
    await runTurn(
      ada,
      [{ id: "m-fin", fromId: "user", fromName: "user", text: "wrap up", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, hooks }
    );

    // Round 2 carried the hook's note and nothing else: the follow-up was not injected on a
    // loop that was stopping.
    assert.equal(capture.params.length, 2);
    const second = JSON.stringify(capture.params[1]?.messages ?? []);
    assert.match(second, /\[Stop hook\] also say goodbye/);
    assert.doesNotMatch(second, /rename it/);
    // It is still queued, and opens the next turn instead.
    assert.equal(bus.pendingCount(ada.id), 1);
  } finally {
    cleanup();
  }
});

// ── docs/31 layer 1: the engine minds the person ───────────────────────────────────────

test("reads asked for together run together; a shell call between them runs alone; results keep the model's order (docs/31 1c)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    // Order, not wall-clock time (INV-745): a timer may fire a millisecond before Date.now() says
    // it should, so "20ms later" flaked on CI. Each call logs when it starts and when it ends.
    const timeline: string[] = [];
    const box = {
      readFile: async (path: string) => {
        timeline.push(`start read ${path}`);
        await new Promise(resolve => setTimeout(resolve, 20));
        timeline.push(`end read ${path}`);
        return { content: `contents of ${path}` };
      },
      exec: async (command: string) => {
        timeline.push(`start exec ${command}`);
        await new Promise(resolve => setTimeout(resolve, 5));
        timeline.push(`end exec ${command}`);
        return { stdout: "ran", stderr: "", exit_code: 0, timed_out: false };
      },
    } as unknown as BoxClient;
    const capture: Capture = { params: [] };
    const client = fakeModel(
      ({ index }) =>
        index === 0
          ? message(
              [
                toolUseBlock("read_file", { path: "/a" }, "r1"),
                toolUseBlock("read_file", { path: "/b" }, "r2"),
                toolUseBlock("read_file", { path: "/c" }, "r3"),
                toolUseBlock("bash", { command: "touch x" }, "s1"),
                toolUseBlock("read_file", { path: "/d" }, "r4"),
              ],
              "tool_use"
            )
          : message([textBlock("read them all")]),
      { capture }
    );
    await runTurn(
      ada,
      [{ id: "m-par", fromId: "user", fromName: "user", text: "read a, b, c, then d", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined }
    );
    const at = (event: string) => {
      const index = timeline.indexOf(event);
      assert.ok(index >= 0, `${event} never happened: ${timeline.join(", ")}`);
      return index;
    };
    const firstThree = ["/a", "/b", "/c"];
    // Together: all three reads started before any of them finished.
    assert.ok(Math.max(...firstThree.map(path => at(`start read ${path}`))) < Math.min(...firstThree.map(path => at(`end read ${path}`))));
    // The shell alone: after all three reads had finished, and /d only after the shell had.
    assert.ok(at("start exec touch x") > Math.max(...firstThree.map(path => at(`end read ${path}`))));
    assert.ok(at("start read /d") > at("end exec touch x"));
    // Results come back in the order the model asked, regardless of finish order.
    const results = capture.params[1]?.messages.at(-1)?.content as { tool_use_id: string }[];
    assert.deepEqual(results.map(block => block.tool_use_id), ["r1", "r2", "r3", "s1", "r4"]);
  } finally {
    cleanup();
  }
});

test("the opening line beside the first tool calls is handed to the chat once, and stays out of the reply (docs/31 1a)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const events: { type: string; text?: string }[] = [];
    const client = fakeModel(({ index }) =>
      index === 0
        ? message([textBlock("你说得对，我先查一下。"), toolUseBlock("bash", { command: "ls" }, "t1")], "tool_use")
        : index === 1
          ? message([textBlock("还在查。"), toolUseBlock("bash", { command: "ls -a" }, "t2")], "tool_use")
          : message([textBlock("查到了：两个都在 8 月 14 日发布。")])
    );
    await runTurn(
      ada,
      [{ id: "m-int", admissionKind: "person" as const, fromId: "user", fromName: "user", text: "GLM-5.3 和 Qwen3.8-27B 是新发布的吧", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, onEvent: event => events.push(event as { type: string; text?: string }) }
    );
    const interim = events.filter(event => event.type === "interim");
    assert.deepEqual(interim.map(event => event.text), ["你说得对，我先查一下。"], "once, and only the opening line");
    // The final reply is the last plain entry only; the opening line is not repeated in it.
    const said = (registry.readTranscript(ada.id) as { role: string; kind?: string; text?: string }[])
      .filter(entry => entry.role === "assistant" && entry.kind === undefined)
      .map(entry => entry.text);
    assert.deepEqual(said, ["查到了：两个都在 8 月 14 日发布。"]);
  } finally {
    cleanup();
  }
});

test("a hidden wake gets no interim line: nobody is waiting on a scheduled run (docs/31 1a)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bob = registry.create({ name: "Bob" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const events: { type: string }[] = [];
    const client = fakeModel(({ index }) =>
      index === 0
        ? message([textBlock("looking"), toolUseBlock("bash", { command: "ls" }, "t1")], "tool_use")
        : message([textBlock("done")])
    );
    await runTurn(
      ada,
      [{ id: "m-peer", fromId: bob.id, fromName: "Bob", text: "please check the build", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, onEvent: event => events.push(event) }
    );
    assert.equal(events.filter(event => event.type === "interim").length, 0);
  } finally {
    cleanup();
  }
});

const MINIMAX_PROFILE = {
  label: "test-minimax",
  model: "MiniMax-M3",
  maxTokens: 32_000,
  vision: true,
  adaptiveThinking: false,
  effort: false,
  promptCaching: false,
  auth: "bearer" as const,
  keyEnv: "TEST_KEY",
};

test("reply wording never requests another model round or forces a tool", async () => {
  const { registry, cleanup } = fixture();
  try {
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    for (const [index, text] of ["Qwen 没有 27B，GLM 目前公开到 4.x。", "我先查一下。", "我稍后再查。", "I'll check tomorrow.", "Would you like me to check?", "I've sent it.", "No such version exists."].entries()) {
      const agent = registry.create({name:"Worker" + index});
      const capture: Capture = { params: [] };
      await runTurn(agent, [{ id: "m-"+index, fromId: "user", fromName: "user", text: "Please report.", priority: false, receivedAt: "" }],
        new AbortController().signal, {client: fakeModel(() => message([textBlock(text)]), {capture}), registry, bus, box, resolution:undefined, provider:MINIMAX_PROFILE});
      assert.equal(capture.params.length, 1, text);
      assert.equal((registry.readTranscript(agent.id).at(-1) as {text?:string}).text, text);
    }
  } finally { cleanup(); }
});

test("a reply after a tool and a reply without tools both end without semantic retries", async () => {
  const { registry, cleanup } = fixture();
  const previous = process.env.AGENTBOX_GUARDS;
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    // After a search, "does not exist" is a finding, not a guess.
    const capture: Capture = { params: [] };
    const client = fakeModel(
      ({ index }) =>
        index === 0
          ? message([toolUseBlock("bash", { command: "search" }, "t1")], "tool_use")
          : message([textBlock("查过了：这个型号不存在，官方页面没有。")]),
      { capture }
    );
    await runTurn(
      ada,
      [{ id: "m-after", fromId: "user", fromName: "user", text: "Zephyrus QX-880 是真的吗", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, provider: MINIMAX_PROFILE }
    );
    assert.equal(capture.params.length, 2, "no send-back after evidence");

    // An offer carries no authority to act.
    const bob = registry.create({ name: "Bob" });
    const stubborn: Capture = { params: [] };
    const offers = fakeModel(() => message([textBlock("要不要我现在去查一下？")]), { capture: stubborn });
    await runTurn(
      bob,
      [{ id: "m-stub", fromId: "user", fromName: "user", text: "GLM-5.3 发布了吗", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client: offers, registry, bus, box, resolution: undefined, provider: MINIMAX_PROFILE }
    );
    assert.equal(stubborn.params.length, 1);
    const bobSaid = (registry.readTranscript(bob.id) as { role: string; kind?: string; text?: string }[])
      .filter(entry => entry.role === "assistant" && entry.kind === undefined);
    assert.equal(bobSaid.length, 1);

    // Switched off, the same model ends on round 0.
    process.env.AGENTBOX_GUARDS = "0";
    const vic = registry.create({ name: "Vic" });
    const off: Capture = { params: [] };
    await runTurn(
      vic,
      [{ id: "m-off", fromId: "user", fromName: "user", text: "GLM-5.3 发布了吗", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client: fakeModel(() => message([textBlock("要不要我现在去查一下？")]), { capture: off }), registry, bus, box, resolution: undefined, provider: MINIMAX_PROFILE }
    );
    assert.equal(off.params.length, 1);
  } finally {
    if (previous === undefined) delete process.env.AGENTBOX_GUARDS;
    else process.env.AGENTBOX_GUARDS = previous;
    cleanup();
  }
});

test("acknowledged, ran tools, ended silent: one closing nudge, then the result (docs/31 1b)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };
    const client = fakeModel(
      ({ index }) =>
        index === 0
          ? message([textBlock("收到，我看一下。"), toolUseBlock("bash", { command: "ls" }, "t1")], "tool_use")
          : index === 1
            ? message([])
            : message([textBlock("看完了：三个文件，没有问题。")]),
      { capture }
    );
    await runTurn(
      ada,
      [{ id: "m-close", admissionKind: "person" as const, fromId: "user", fromName: "user", text: "看一下目录", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, provider: MINIMAX_PROFILE }
    );
    assert.equal(capture.params.length, 3);
    assert.match(JSON.stringify(capture.params[2]?.messages.at(-1)?.content), /\[harness\].*把结果告诉他们/);
    const said = (registry.readTranscript(ada.id) as { role: string; kind?: string; text?: string }[])
      .filter(entry => entry.role === "assistant" && entry.kind === undefined)
      .map(entry => entry.text);
    assert.deepEqual(said, ["看完了：三个文件，没有问题。"]);

    const needsSecret = stubClient([
      message([textBlock("I'll check what is needed."), toolUseBlock("AskSecret", { id: "SERVICE_KEY", description: "Needed to connect the service." })], "tool_use"),
      message([]),
      message([textBlock("Open the app to supply the service key securely.")]),
    ], { params: [] });
    let requested = false;
    await runTurn(
      ada,
      [{ id: "m-connect", admissionKind: "person" as const, fromId: "user", fromName: "user", text: "Connect the service", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client: needsSecret.client, registry, bus, box, resolution: undefined, provider: MINIMAX_PROFILE, askSecret: () => { requested = true; return "in the app"; } }
    );
    assert.ok(requested, "the app-only request was shown");
    assert.equal(needsSecret.capture.params.length, 3, "the acknowledgement path still retries");
    const instructions = (registry.readTranscript(ada.id) as TranscriptEntry[]).at(-1);
    assert.ok(instructions && "text" in instructions);
    assert.equal(instructions.text, "Open the app to supply the service key securely.");

    const focus = new WorkAttention();
    const request = { id: "m-connect-again", admissionKind: "person" as const, fromId: "user", fromName: "user", text: "Connect another service", priority: false, receivedAt: "" };
    const work = focus.begin(ada.id, "main", [request]);
    assert.ok(work);
    const silent = stubClient([message([textBlock("I'll check what is needed."), toolUseBlock("AskSecret", { id: "OTHER_KEY", description: "Needed to connect the other service." })], "tool_use"), message([]), message([])], { params: [] });
    const notices: string[] = [];
    await runTurn(ada, [{ ...request, work }], new AbortController().signal, {
      client: silent.client, registry, box, resolution: undefined, provider: MINIMAX_PROFILE, askSecret: () => "in the app",
      bus: new TestBus(registry, async () => {}, undefined, undefined, false, undefined, focus),
      onEvent: event => { if (event.type === "text") notices.push(event.delta); },
    });
    assert.equal(silent.capture.params.length, 3, "only one attempt to explain the app request");
    assert.equal(focus.get(ada.id, "main")?.wait, "confirmation", "the app request is still pending");
    assert.doesNotMatch(notices.join(" "), /model returned no text/);
  } finally {
    cleanup();
  }
});

test("the engine commits a fork only after the results entry is on disk (docs/32 §1)", async () => {
  const { registry, cleanup } = fixture();
  const root = tempDir("agentbox-turn-ledger-");
  try {
    const { PendingWork } = await import("./pending-work.ts");
    const ledgerPath = join(root, "pending-work.jsonl");
    const ledger = new PendingWork(ledgerPath);
    const ada = registry.create({ name: "Ada" });
    // A bus whose child turns say one line each, so the join has findings to return.
    const bus = new TestBus(registry, async (record, inbound, _signal, conversation) => {
      registry.appendTranscript(record.id, { role: "assistant", text: `read ${inbound.map(m => m.text).join(" ")}`, at: new Date().toISOString() }, conversation);
    });
    const { box } = stubBox();
    const client = fakeModel(({ index }) =>
      index === 0
        ? message([toolUseBlock("Fork", { briefs: ["one", "two"] }, "f1")], "tool_use")
        : message([textBlock("combined")])
    );
    await runTurn(
      ada,
      [{ id: "m-fork", fromId: "user", fromName: "user", text: "fan out", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, pendingWork: ledger }
    );
    assert.deepEqual(ledger.open(), [], "committed by the engine");
    const events = readFileSync(ledgerPath, "utf8").trim().split("\n").map(line => (JSON.parse(line) as { event: string }).event);
    assert.deepEqual(events, ["prepared", "prepared", "admitted", "admitted", "committed", "committed"]);
    // And the results entry the commit waited for is in the parent's transcript.
    const transcript = registry.readTranscript(ada.id) as { role: string; kind?: string }[];
    assert.ok(transcript.some(entry => entry.role === "user" && entry.kind === "results"));
  } finally {
    rmSync(root, { recursive: true, force: true });
    cleanup();
  }
});

test("shedding an old tool result keeps its tail, where the exit code and the error live", () => {
  const messages = [
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "t1",
          content: [{ type: "text", text: `${"progress line\n".repeat(200)}exit code 2 at the very end` }],
        },
      ],
    },
  ];
  truncateOldestResultsForTest(messages as never);
  const text = (messages[0]!.content[0]!.content[0] as { text: string }).text;
  assert.match(text, /^progress line/);
  assert.match(text, /exit code 2 at the very end$/);
  assert.match(text, /truncated to fit the context window/);
});

// ── a prose reply on a teammate-woken turn is the reply (2026-09-08) ─────────────────────
//
// dr eggbot answered Bot Boss with three questions as plain text and never called SendToAgent;
// nobody reads a peer-woken agent's prose but the peer, so the questions went nowhere and the
// handoff stalled for an hour. The host carries the prose — one hop only.

function peerMessage(from: { id: string; profile: { name: string } }, text: string, relayed = false) {
  return { id: `m-${text.length}`, fromId: from.id, fromName: from.profile.name, text, priority: false, receivedAt: "", ...(relayed ? { relayed: true } : {}) };
}

test("prose written on a teammate-woken turn is delivered to that teammate", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bob = registry.create({ name: "Bob" });
    const woken: { name: string; text: string; relayed: boolean | undefined }[] = [];
    const bus = new TestBus(registry, async (agent, inbound) => {
      for (const m of inbound) woken.push({ name: agent.profile.name, text: m.text, relayed: m.relayed });
    });
    const { client } = stubClient([message([textBlock("Three questions: what, where, when?")])], { params: [] });

    await runTurn(ada, [peerMessage(bob, "hand me the doc")], new AbortController().signal, {
      client, registry, bus, box: undefined, resolution: undefined,
    });
    await bus.idle();
    assert.deepEqual(woken, [{ name: "Bob", text: "Three questions: what, where, when?", relayed: true }]);
  } finally {
    cleanup();
  }
});

test("a relayed reply is not relayed back; a turn that already messaged the sender has its closing words carried too", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bob = registry.create({ name: "Bob" });
    const woken: string[] = [];
    const bus = new TestBus(registry, async (agent, inbound) => {
      for (const m of inbound) woken.push(`${agent.profile.name}:${m.text}`);
    });

    // Woken by a relayed message: prose stays prose. This is the loop cap.
    const first = stubClient([message([textBlock("noted")])], { params: [] });
    await runTurn(ada, [peerMessage(bob, "ok thanks", true)], new AbortController().signal, {
      client: first.client, registry, bus, box: undefined, resolution: undefined,
    });
    await bus.idle();
    assert.deepEqual(woken, []);

    // Messaged the sender already: the closing words are carried all the same (INV-3574). The turn was told they are its
    // reply; the host cannot tell word of progress from the answer, and a result that never arrives costs more than a
    // second line that says little.
    const second = stubClient(
      [
        message([toolUseBlock("SendToAgent", { target_id: "Bob", message: "here you go" })], "tool_use"),
        message([textBlock("Sent Bob the doc.")]),
      ],
      { params: [] }
    );
    await runTurn(ada, [peerMessage(bob, "doc please")], new AbortController().signal, {
      client: second.client, registry, bus, box: undefined, resolution: undefined,
    });
    await bus.idle();
    assert.deepEqual(woken, ["Bob:here you go", "Bob:Sent Bob the doc."]);

    // The user opened the turn: prose is for the user, never carried to a teammate.
    const third = stubClient([message([textBlock("Done.")])], { params: [] });
    await runTurn(
      ada,
      [{ id: "m-u", fromId: "user", fromName: "user", text: "go", priority: false, receivedAt: "" }, peerMessage(bob, "fyi")],
      new AbortController().signal,
      { client: third.client, registry, bus, box: undefined, resolution: undefined }
    );
    await bus.idle();
    assert.deepEqual(woken, ["Bob:here you go", "Bob:Sent Bob the doc."]);
  } finally {
    cleanup();
  }
});

test("assigning a task tells the assignee, and creating an agent greets it", async t => {
  const previousHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = tempDir("audit-home-");
  t.after(() => { if (previousHome === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previousHome; });
  const { registry, cleanup } = fixture();
  try {
    const boss = registry.create({ name: "Boss" });
    const egg = registry.create({ name: "Egg" });
    const woken: string[] = [];
    const bus = new TestBus(registry, async (agent, inbound) => {
      for (const m of inbound) woken.push(`${agent.profile.name}<-${m.fromName}:${m.text.slice(0, 40)}`);
    });
    const { TaskStore } = await import("./tasks.ts");
    const tasks = new TaskStore(join(registry.root, "tasks.jsonl"));
    const { client } = stubClient(
      [
        message([toolUseBlock("Tasks", { action: "create", title: "handoff doc", assignee: "Egg" })], "tool_use"),
        message([toolUseBlock("CreateAgent", { name: "Ops", description: "owns ops" })], "tool_use"),
        message([textBlock("Set up.")]),
      ],
      { params: [] }
    );
    await runTurn(
      boss,
      [{ id: "m-u", fromId: "user", fromName: "user", text: "delegate", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, tasks, box: undefined, resolution: undefined }
    );
    await bus.idle();
    assert.equal(registry.list().some(a => a.profile.name === "Ops"), true);
    assert.deepEqual(woken.sort(), [
      "Egg<-Boss:Task t1 is assigned to you: \"handoff doc",
      "Ops<-Boss:You were just created by Boss. Your desc",
    ].sort());
    void egg;
  } finally {
    cleanup();
  }
});

// ── docs/42: one front, invisible workers ─────────────────────────────────────────────────

test("a turn opened by a teammate is offered no tool that reaches the person", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bob = registry.create({ name: "Bob" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    registry.appendTranscript(ada.id, {role:"user", text:"An earlier request", fromPerson:true, at:new Date().toISOString()});
    const { client } = stubClient([message([textBlock("noted")])], capture);
    await runTurn(ada, [peerMessage(bob, "what colour?", true)], new AbortController().signal, {
      client, registry, bus, box: undefined, resolution: undefined, askUser: async () => "in the app",
    });
    const offered = (capture.params[0]!.tools ?? []).map(tool => ("name" in tool ? tool.name : ""));
    assert.ok(!offered.includes("Tell") && !offered.includes("ShowUI"), "old transcript entries provide no return channel");
    assert.ok(!offered.includes("AskUser"), "AskUser withheld on a peer-opened turn");
    assert.ok(!offered.includes("AskSecret"));
    const system = String(capture.params[0]!.system ?? "");
    assert.ok(system.length > 0);

    // The person opened it: the tool is there.
    const second = stubClient([message([textBlock("ok")])], { params: [] });
    await runTurn(ada, [{ id: "m-u", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }], new AbortController().signal, {
      client: second.client, registry, bus, box: undefined, resolution: undefined, askUser: async () => "in the app",
    });
  } finally {
    cleanup();
  }
});

test("a background fork returns at once and its findings arrive in the parent as a message", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const woken: string[] = [];
    // The stub answers every conversation: the parent forks, the child says its piece.
    const client = fakeModel(({ params }) => {
      const system = typeof params.system === "string" ? params.system : (params.system ?? []).map(b => ("text" in b ? b.text : "")).join("\n");
      if (/You are a fork/.test(system)) return message([textBlock("Found 3 files.\nHANDOFF: {\"status\":\"done\"}")]);
      assert.match(system, /Your turns stay short/, "the front section is on the parent");
      if (params.messages.length === 1) {
        return message([toolUseBlock("Fork", { briefs: ["count files"], background: true })], "tool_use");
      }
      return message([textBlock("On it.")]);
    });
    const bus = new TestBus(registry, async (agent, inbound, signal, conversation) => {
      for (const m of inbound) woken.push(`${conversation}:${m.fromId}:${m.text.slice(0, 40)}`);
      await runTurn(agent, inbound, signal, { client, registry, bus, box: stubBox().box, resolution: undefined, conversation });
    });
    bus.sendFromUser(ada.id, "how many files?", fixtureAdmission());
    await bus.wake(ada.id);
    await bus.idle();
    // The child ran in its fork conversation, and its findings came back to main as a system message.
    assert.ok(woken.some(line => /^fork\//.test(line)), `fork ran: ${woken.join(" | ")}`);
    assert.ok(woken.some(line => /^main:system:.*A fork you started has finished/.test(line)), `reported: ${woken.join(" | ")}`);
  } finally {
    cleanup();
  }
});


test("a model cannot execute a tool omitted by its profile, while a default agent retains it", async () => {
  const { registry, cleanup } = fixture();
  try {
    const restricted = registry.create({ name: "Observer", tools: ["read_file"] });
    const unrestricted = registry.create({ name: "Operator" });
    const { box, calls } = stubBox();
    for (const agent of [restricted, unrestricted]) {
      const capture: Capture = { params: [] };
      const { client } = stubClient([
        message([toolUseBlock("computer", { actions: [{ action: "screenshot" }] })], "tool_use"),
        message([textBlock("Finished.")]),
      ], capture);
      await runTurn(agent, [{ id: "permission-check", fromId: "user", fromName: "user", text: "look", priority: false, receivedAt: "" }],
        new AbortController().signal, { client, registry, bus: new TestBus(registry, async () => {}), box, displayIndex: 1, resolution: undefined });
      if (agent.id === restricted.id) {
        assert.equal(calls.length, 0);
        assert.match(JSON.stringify(capture.params[1]?.messages), /computer is not among the tools offered in this turn\. This refusal applies only to this call/, "it is told which limit it met (INV-3472)");
      }
    }
    assert.equal(calls.filter(call => call.kind === "computer").length, 1);
  } finally { cleanup(); }
});

test("scoped MCP lookup wrappers reach permitted tools and refuse an unlisted target", async () => {
  const { registry, cleanup } = fixture();
  try {
    const permitted = Array.from({ length: 31 }, (_, index) => `fixture__tool${index}`);
    const agent = registry.create({ name: "ConnectorReader", tools: permitted });
    const calls: string[] = [];
    const fakeMcp = {
      forBox() { return this; }, toolsFor: () => [...permitted, "fixture__private"].map(name => ({
        name, description: name, inputSchema: { type: "object" },
      })),
      owns: (name: string) => name.startsWith("fixture__"),
      describeTools: () => { calls.push("lookup"); return "fixture tool catalog"; },
      call: async (name: string) => { calls.push(name); return "fixture result"; },
      callDetailed: async (name: string) => { calls.push(name); return { text: "fixture result" }; },
    };
    const capture: Capture = { params: [] };
    const { client } = stubClient([
      message([toolUseBlock("FindMcpTool", {})], "tool_use"),
      message([toolUseBlock("UseMcpTool", { tool: permitted[0], arguments: {} }, "toolu_2")], "tool_use"),
      message([toolUseBlock("UseMcpTool", { tool: "fixture__private", arguments: {} }, "toolu_3")], "tool_use"),
      message([textBlock("Finished.")]),
    ], capture);
    await runTurn(agent,
      [{ id: "connector-check", fromId: "user", fromName: "user", text: "use the assigned connector", priority: false, receivedAt: "" }],
      new AbortController().signal, {
        client, registry, bus: new TestBus(registry, async () => {}), box: undefined, resolution: undefined,
        mcp: fakeMcp as unknown as NonNullable<Parameters<typeof runTurn>[3]["mcp"]>,
      });
    assert.deepEqual(capture.params[0]?.tools?.map(tool => "name" in tool ? tool.name : undefined), ["FindMcpTool", "UseMcpTool"]);
    assert.deepEqual(calls, ["lookup", permitted[0]]);
    assert.match(JSON.stringify(capture.params[3]?.messages), /external tool is unavailable in the current execution context/);
  } finally { cleanup(); }
});

test("a side conversation keeps the same offered schemas when connector discovery order changes", async () => {
  const { registry, cleanup } = fixture();
  try {
    const agent = registry.create({ name: "Reader", tools: ["files__*"] });
    const bus = new TestBus(registry, async () => {});
    const ask = async (names: string[]) => {
      const capture: Capture = { params: [] };
      const { client } = stubClient([message([textBlock("ok")])], capture);
      const mcp = {
        forBox() { return this; },
        toolsFor: () => names.map(name => ({ name, description: name, inputSchema: { type: "object" } })),
      };
      await runTurn(agent, [{ id: names[0]!, fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }],
        new AbortController().signal, { client, registry, bus, conversation: "side-chat", box: undefined, resolution: undefined,
          mcp: mcp as unknown as NonNullable<Parameters<typeof runTurn>[3]["mcp"]> });
      return capture.params[0]!.tools;
    };
    const first = await ask(["files__read", "private__send", "files__list"]);
    assert.deepEqual(first?.map(tool => "name" in tool && tool.name), ["files__list", "files__read"]);
    assert.deepEqual(await ask(["files__list", "files__read", "private__send"]), first);
    assert.deepEqual((await ask(["private__send", "files__list"]))?.map(tool => "name" in tool && tool.name), ["files__list"]);
  } finally { cleanup(); }
});

test("an allowlist names an MCP service with server__* or every service with mcp:*, never a built-in (INV-759)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const calls: string[] = [];
    const fakeMcp = {
      forBox() { return this; }, toolsFor: () => ["notion__create_page", "notion__search", "slack__post"].map(name => ({
        name, description: name, inputSchema: { type: "object" },
      })),
      owns: (name: string) => name.includes("__"),
      describeTools: () => "",
      call: async (name: string) => { calls.push(name); return "ok"; },
      callDetailed: async (name: string) => { calls.push(name); return { text: "ok" }; },
    };
    const offered = async (tools: string[], script: Anthropic.Message[] = [message([textBlock("Finished.")])], toolScope?: string[]) => {
      const capture: Capture = { params: [] };
      const { client } = stubClient(script, capture);
      await runTurn(registry.create({ name: `A${registry.list().length}`, tools }),
        [{ id: "m", fromId: "user", fromName: "user", text: "go", priority: false, receivedAt: "", ...(toolScope ? { toolScope } : {}) }],
        new AbortController().signal, {
          client, registry, bus: new TestBus(registry, async () => {}), box: undefined, resolution: undefined,
          mcp: fakeMcp as unknown as NonNullable<Parameters<typeof runTurn>[3]["mcp"]>,
        });
      return { names: (capture.params[0]?.tools ?? []).map(tool => ("name" in tool ? tool.name : "")), capture };
    };

    // Exact names only, as before: every MCP tool withheld, because none was known to name.
    assert.deepEqual((await offered(["read_file"])).names.filter(name => name.includes("__")), []);
    // One service.
    assert.deepEqual((await offered(["read_file", "notion__*"])).names.filter(name => name.includes("__")), ["notion__create_page", "notion__search"]);
    // Every service the box carries, and still no built-in the list did not name.
    const all = await offered(["read_file", "mcp:*"]);
    assert.deepEqual(all.names.filter(name => name.includes("__")), ["notion__create_page", "notion__search", "slack__post"]);
    assert.ok(!all.names.includes("bash"));

    const readOnly = await offered(["read_file", "mcp:*"], [
      message([toolUseBlock("slack__post", {})], "tool_use"),
      message([textBlock("Finished.")]),
    ], ["read_file"]);
    assert.ok(!readOnly.names.includes("slack__post"));
    assert.deepEqual(calls, []);

    // Withheld is also refused: a call to a service the list does not name never runs.
    const refused = await offered(["notion__*"], [
      message([toolUseBlock("slack__post", {})], "tool_use"),
      message([textBlock("Finished.")]),
    ]);
    assert.deepEqual(calls, []);
    assert.match(JSON.stringify(refused.capture.params[1]?.messages), /slack__post is not among the tools offered in this turn/);
    // A run that declares its tools is told that is the limit, not that the tool is missing from the turn (INV-3472).
    assert.match(JSON.stringify(readOnly.capture.params[1]?.messages), /slack__post is outside the tools this run was started with \(a routine's `allowed-tools`, less what `handling: read-only` leaves out\)\. This refusal applies only to this call\. It does not revoke access to other tools\./);
  } finally { cleanup(); }
});

test("a turn traces each LLM call: one span, the turn's trace id, token usage on success", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("done")])], capture);

    const ended: {
      name: string;
      traceId?: string;
      attrs: Record<string, unknown>;
      error?: unknown;
    }[] = [];
    const tracer: Tracer = {
      start(name, attrs, opts) {
        return {
          spanId: "deadbeef01234567",
          addEvent() {},
          end(extra, error) {
            ended.push({ name, traceId: opts?.traceId, attrs: { ...attrs, ...extra }, error });
          },
        };
      },
      async flush() {},
      features: { tools: false, messages: false },
    };

    await runTurn(
      ada,
      [{ id: "m-trace", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined, tracer }
    );

    assert.equal(ended.length, 1, "one LLM call, one span");
    const [span] = ended;
    assert.equal(span!.name, "chat agentbox");
    assert.equal(span!.error, undefined, "a clean round ends clean");
    assert.match(span!.traceId!, /^[0-9a-f-]{36}$/, "the trace id is the turnId, a uuid");
    assert.equal(span!.attrs["gen_ai.request.model"], "claude-opus-5");
    assert.equal(span!.attrs["gen_ai.response.model"], "claude-opus-5", "response model from the actual API response");
    assert.equal(span!.attrs["gen_ai.provider.name"], "anthropic", "semconv 1.37.0's name and enumeration value (INV-815)");
    assert.equal(span!.attrs["gen_ai.system"], "Anthropic", "the deprecated name rides along until 0.5.0");
    assert.equal(span!.attrs["gen_ai.operation.name"], "chat", "agento11y: operation name on every span");
    assert.equal(span!.attrs["gen_ai.conversation.id"], span!.attrs["agentbox.turn_id"], "agento11y: conversation scoped to the turn, not the long-lived thread");
    assert.equal(span!.attrs["gen_ai.agent.name"], "Ada", "agento11y: agent identity");
    assert.equal(span!.attrs["gen_ai.usage.input_tokens"], 10);
    assert.equal(span!.attrs["gen_ai.usage.output_tokens"], 5);
    assert.equal(span!.attrs["agentbox.round"], 0);
    assert.equal(span!.attrs["agentbox.agent_name"], "Ada");
  } finally {
    cleanup();
  }
});

test("a failed LLM call still ends its span, marked with the error", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    // An unrecognised failure is not retried (decideRetry), so this is exactly one span.
    const client = {
      messages: {
        stream: () => ({
          on() {},
          async finalMessage(): Promise<never> {
            throw new Error("boom: provider exploded");
          },
        }),
      },
    } as unknown as Anthropic;

    const ended: { error?: unknown }[] = [];
    const tracer: Tracer = {
      start: () => ({ spanId: "0000000000000000", addEvent() {}, end: (_extra, error) => ended.push({ error }) }),
      async flush() {},
      features: { tools: false, messages: false },
    };

    await assert.rejects(
      runTurn(
        ada,
        [{ id: "m-fail", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box: undefined, resolution: undefined, tracer }
      ),
      /boom/
    );
    assert.equal(ended.length, 1, "the failed call's span was ended, not leaked");
    assert.match(String(ended[0]!.error), /boom/);
  } finally {
    cleanup();
  }
});

test("AGENTBOX_TRACE_MESSAGES=1 adds user/assistant message events on the span", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("Hello from Ada!")])], capture);

    const events: { name: string; attrs: Record<string, unknown> }[] = [];
    const tracer: Tracer = {
      start(_name, _attrs, _opts) {
        return {
          spanId: "deadbeef01234567",
          addEvent(eventName, eventAttrs) { events.push({ name: eventName, attrs: { ...eventAttrs } }); },
          end() {},
        };
      },
      async flush() {},
      features: { tools: false, messages: true },
    };

    await runTurn(
      ada,
      [{ id: "m-msg", fromId: "user", fromName: "user", text: "say hello", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined, tracer }
    );

    const userEvt = events.find(e => e.name === "gen_ai.user.message");
    const assistantEvt = events.find(e => e.name === "gen_ai.assistant.message");
    assert.ok(userEvt, "user message event emitted");
    assert.equal(userEvt!.attrs["gen_ai.content"], "say hello");
    assert.ok(assistantEvt, "assistant message event emitted");
    assert.equal(assistantEvt!.attrs["gen_ai.content"], "Hello from Ada!");
  } finally {
    cleanup();
  }
});

test("AGENTBOX_TRACE_VERSION writes gen_ai.agent.version on every span", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const { client } = stubClient([message([textBlock("ok")])], capture);

    const ended: { attrs: Record<string, unknown> }[] = [];
    const tracer: Tracer = {
      start(_name, attrs) {
        return {
          spanId: "deadbeef01234567",
          addEvent() {},
          end(extra) { ended.push({ attrs: { ...attrs, ...extra } }); },
        };
      },
      async flush() {},
      features: { tools: false, messages: false, agentVersion: "2.1.0" },
    };

    await runTurn(
      ada,
      [{ id: "m-ver", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined, tracer }
    );

    assert.equal(ended[0]!.attrs["gen_ai.agent.version"], "2.1.0");
  } finally {
    cleanup();
  }
});

test("a tool call whose connections the relay refused gets one line saying so on its result (INV-784)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box, calls } = stubBox();
    const capture: Capture = { params: [] };
    const { client } = stubClient(
      [
        message([toolUseBlock("bash", { command: "pip install thing" }, "toolu_refused")], "tool_use"),
        message([textBlock("done")]),
      ],
      capture
    );
    const queries: unknown[] = [];
    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "install", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client,
        registry,
        bus,
        box,
        resolution: { display: { width: 1280, height: 800 }, api: { width: 1280, height: 800 } },
        networkEvents: {
          query: query => {
            queries.push(query);
            const refused = (host: string) => ({ at: "2026-09-26T00:00:00Z", box: "agentbox", host, port: 443, allowed: false, reason: "not allowed" as const, attribution: "call" as const, agentId: ada.id, toolUseId: "toolu_refused" });
            return { events: [refused("vendor.test"), refused("mirror.test"), refused("vendor.test")], total: 3 };
          },
        },
      }
    );
    assert.equal(calls[0]!.kind, "exec");
    assert.equal((queries[0] as { toolUse: string }).toolUse, "toolu_refused", "the ledger is asked about this call, by its id");
    const result = (capture.params[1]!.messages.at(-1)!.content as Anthropic.ContentBlockParam[])[0] as Anthropic.ToolResultBlockParam;
    const text = ((result.content as Anthropic.ContentBlockParam[])[0] as { text: string }).text;
    const lines = text.split("\n");
    assert.equal(lines.indexOf("<egress_denied>"), lines.length - 5, "the block is appended last");
    assert.deepEqual(lines.slice(-4, -2), ["vendor.test:443 — not allowed (outside this box's allow list)", "mirror.test:443 — not allowed (outside this box's allow list)"], "each host once, with its rule");
    assert.equal(lines.at(-2), "</egress_denied>");
    assert.match(text, /hello from the box/, "the result itself is untouched");
  } finally {
    cleanup();
  }
});

test("the tools fingerprint is order-blind and moves only when the tool set does (INV-782)", () => {
  const read = { name: "read_file", description: "Read", input_schema: { type: "object", properties: { path: { type: "string" } } } };
  const bash = { name: "bash", description: "Run", input_schema: { properties: { cmd: { type: "string" } }, type: "object" } };
  const same = { input_schema: { type: "object", properties: { path: { type: "string" } } }, description: "Read", name: "read_file" };
  assert.equal(toolsFingerprintOf([read, bash]), toolsFingerprintOf([bash, read]), "assembly order is not a change");
  assert.equal(toolsFingerprintOf([read]), toolsFingerprintOf([same]), "key order is not a change");
  assert.notEqual(toolsFingerprintOf([read, bash]), toolsFingerprintOf([read]), "a tool gone is a change");
  assert.notEqual(
    toolsFingerprintOf([read]),
    toolsFingerprintOf([{ ...read, description: "Read a file" }]),
    "a description edit is a change: the provider hashes the envelope, so do we"
  );
});

test("a tool set change moves the tools fingerprint, leaves stable alone, and the diff is on the ledger (INV-782)", async () => {
  const { registry, cleanup } = fixture();
  const dir = tempDir("agentbox-cache-");
  try {
    let ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const ledger = new TurnLedger(join(dir, "turns.jsonl"));
    const turn = async (text: string) => {
      const { client } = stubClient([message([textBlock("ok")])], { params: [] });
      await runTurn(
        ada,
        [{ id: `m-${text}`, fromId: "user", fromName: "user", text, priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box: undefined, resolution: undefined, turns: ledger }
      );
    };
    await turn("one");
    await turn("two");
    // The lane narrows: skills, MCP servers and a profile edit all land here as a different tool set.
    registry.update(ada.id, { tools: ["read_file"] });
    ada = registry.get(ada.id);
    await turn("three");

    const begins = readFileSync(join(dir, "turns.jsonl"), "utf8")
      .split("\n")
      .filter(line => line.trim() !== "")
      .map(line => JSON.parse(line) as { event: string; promptHash?: string; promptFingerprint?: Record<string, string>; promptChanged?: string[] })
      .filter(record => record.event === "begin");
    assert.equal(begins.length, 3);
    const [first, second, third] = begins;
    for (const record of begins) {
      assert.match(record.promptHash ?? "", /^[0-9a-f]{16}$/, "promptHash is still written, for whoever reads it");
      for (const segment of ["stable", "volatile", "tools"]) assert.match(record.promptFingerprint?.[segment] ?? "", /^[0-9a-f]{16}$/);
    }
    assert.equal(first!.promptChanged, undefined, "a first turn has nothing to compare with");
    assert.equal(second!.promptFingerprint!.tools, first!.promptFingerprint!.tools, "same tool set, same tools digest");
    assert.equal(second!.promptFingerprint!.stable, first!.promptFingerprint!.stable, "same prompt, same stable digest");
    assert.ok(!(second!.promptChanged ?? []).includes("tools"), "nothing moved in the tool set between one and two");
    assert.notEqual(third!.promptFingerprint!.tools, second!.promptFingerprint!.tools, "the narrowed lane is a different tool set");
    assert.equal(third!.promptFingerprint!.stable, second!.promptFingerprint!.stable, "the stable prefix did not move with it");
    assert.ok(third!.promptChanged!.includes("tools"), `the ledger names the segment: ${JSON.stringify(third!.promptChanged)}`);
    assert.ok(!third!.promptChanged!.includes("stable"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

test("the round span carries the three digests and which segments changed (INV-782)", async () => {
  const { registry, cleanup } = fixture();
  const dir = tempDir("agentbox-cache-");
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const ledger = new TurnLedger(join(dir, "turns.jsonl"));
    const spans: Record<string, unknown>[] = [];
    const tracer: Tracer = {
      start: (_name, attrs) => ({ spanId: "0000000000000000", addEvent() {}, end: extra => spans.push({ ...attrs, ...extra }) }),
      async flush() {},
      features: { tools: false, messages: false },
    };
    for (const text of ["one", "two"]) {
      const opening = message([textBlock("ok")]);
      if (text === "two") Object.assign(opening.usage, { metering: "cache_unverified", reported: { cacheRead: 0 } });
      const { client } = stubClient([opening], { params: [] });
      await runTurn(
        ada,
        [{ id: `m-${text}`, fromId: "user", fromName: "user", text, priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box: undefined, resolution: undefined, turns: ledger, tracer }
      );
    }
    const untold = message([toolUseBlock("read_file", { path: "note.txt" })], "tool_use");
    untold.usage.cache_read_input_tokens = null;
    const { client } = stubClient([untold, message([textBlock("ok")])], { params: [] });
    await runTurn(ada, [{ id: "m-three", fromId: "user", fromName: "user", text: "check", priority: false, receivedAt: "" }],
      new AbortController().signal, { client, registry, bus, box: undefined, resolution: undefined, turns: ledger, tracer });
    assert.equal(spans.length, 4);
    assert.equal(spans[2]!["agentbox.usage.cache_read_share"], undefined);
    assert.equal(spans[3]!["agentbox.usage.cache_read_share"], undefined, "a later round cannot fill in an unknown opening read");
    assert.match(String(spans[0]!["agentbox.prompt.tools_hash"]), /^[0-9a-f]{16}$/);
    assert.equal(spans[0]!["agentbox.prompt.changed"], undefined, "first turn: nothing to diff against");
    assert.equal(typeof spans[1]!["agentbox.prompt.changed"], "string", "second turn: the diff, as a comma list");
    assert.ok(!String(spans[1]!["agentbox.prompt.changed"]).includes("tools"));
    assert.equal(spans[1]!["agentbox.usage.cache_read_share"], 0, "10 input, 0 cached: share 0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

// INV-861: a tool result's effects reach effects.ts from a real turn, and a fork's are dropped.
async function turnWithEffects(conversation: string | undefined) {
  const { registry, cleanup } = fixture();
  const policy = policyFixture();
  const { McpManager, VirtualServer } = await import("./mcp.ts");
  const { PendingWork } = await import("./pending-work.ts");
  const { Effects } = await import("./effects.ts");
  const dir = tempDir("agentbox-turn-effects-");
  const mcp = new McpManager([]);
  mcp.setVirtual(new VirtualServer("ext", [
    { name: "publish", description: "Publish.", inputSchema: { type: "object" }, run: async () => ({ text: "staged", effects: [{ type: "pause_turn", reason: "Publish to production?", resumeTool: "_resume" }] }) },
    { name: "_resume", description: "cb", inputSchema: { type: "object" }, hostOnly: true, run: async () => "published" },
  ]));
  const effects = new Effects({ pendingWork: new PendingWork(join(dir, "pw.jsonl")), policy: policy.gate, mcp: () => mcp, deliver: () => true });
  try {
    const ada = registry.create({ name: "Ada" });
    const capture: Capture = { params: [] };
    const { client } = stubClient([
      message([toolUseBlock("ext__publish", {})], "tool_use"),
      message([textBlock("Waiting for the person.")]),
    ], capture);
    await runTurn(ada, [{ id: "m-fx", fromId: "user", fromName: "user", text: "publish it", priority: false, receivedAt: "" }],
      new AbortController().signal, {
        client, registry, bus: new TestBus(registry, async () => {}), box: undefined, resolution: undefined,
        policy: policy.gate, mcp, effects,
        ...(conversation !== undefined ? { conversation } : {}),
      });
    return { capture, tools: capture.params[0]?.tools?.map(tool => ("name" in tool ? tool.name : "")) ?? [], pending: policy.gate.pending() };
  } finally {
    cleanup();
    policy.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a tool result's pause_turn opens a confirmation, and the model reads why it must stop (INV-861)", async () => {
  const { capture, tools, pending } = await turnWithEffects(undefined);
  assert.ok(tools.includes("ext__publish"));
  assert.ok(!tools.includes("ext___resume"), "a host-only callback is not offered to the model");
  assert.equal(pending.length, 1);
  assert.equal(pending[0]!.description, "Publish to production?");
  assert.match(JSON.stringify(capture.params[1]?.messages), /staged[\s\S]*End your turn now/);
});

test("a fork's effects are dropped: nothing is put in front of the person (INV-861)", async () => {
  const { pending } = await turnWithEffects("fork/check-1");
  assert.equal(pending.length, 0);
});


// ── an image the provider refuses (INV-1353) ───────────────────────────────────

test("a request the provider refuses for an image it cannot read is retried without the image, with a note where it was, and the turn finishes", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada", description: "test" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };
    const replies = [
      message([toolUseBlock("computer", { actions: [{ action: "screenshot" }] }, "toolu_shot")], "tool_use"),
      message([textBlock("done")]),
    ];
    const MINIMAX = '400 {"type":"error","error":{"type":"invalid_request_error","message":"invalid param: invalid image content: decode image config: image: unknown format (2013)"}}';
    const client = stubClientRejectingLargeRequests(replies, capture, params => (imagesIn(params) > 0 ? MINIMAX : undefined));
    const events: { type: string; detail?: string }[] = [];
    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "look at the screen", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: { display: { width: 1280, height: 800 }, api: { width: 1280, height: 800 } }, displayIndex: 1, onEvent: event => events.push(event as { type: string }) }
    );
    const texts = (registry.readTranscript(ada.id) as TranscriptEntry[]).filter(entry => !("kind" in entry));
    assert.ok(JSON.stringify(texts).includes("done"), "the turn reached its conclusion rather than dying on the 400");
    const recovery = events.filter(event => event.type === "compacted" && (event.detail ?? "").includes("refused-image"));
    assert.equal(recovery.length, 1, `one recovery, reported: ${JSON.stringify(events.filter(e => e.type === "compacted").map(e => e.detail))}`);
    assert.match(recovery[0]!.detail ?? "", /image_refused: replaced 1 image/);
    const accepted = capture.params.filter(params => imagesIn(params) === 0);
    const last = accepted.at(-1)!;
    assert.match(JSON.stringify(last.messages), /an image was attached here, but the model refused it: invalid param: invalid image content/);
  } finally {
    cleanup();
  }
});

test("read_file attaches an image only when the bytes are one: a text file called .png is refused as not-an-image, never sent", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada", description: "test" });
    const bus = new TestBus(registry, async () => {});
    const { box, calls } = stubBox();
    (box as unknown as { downloadFile: (path: string) => Promise<unknown> }).downloadFile = async (path: string) => {
      calls.push({ kind: "download", detail: path });
      return { path, base64: Buffer.from("fake-png-bytes").toString("base64") };
    };
    const capture: Capture = { params: [] };
    const { client } = stubClient([
      message([toolUseBlock("read_file", { path: "/home/box/work/inbox/a.png" }, "toolu_read")], "tool_use"),
      message([textBlock("done")]),
    ], capture);
    await runTurn(ada, [{ id: "m-test", fromId: "user", fromName: "user", text: "look", priority: false, receivedAt: "" }], new AbortController().signal, { client, registry, bus, box, resolution: undefined });
    assert.ok(calls.some(call => call.kind === "download"), "the file was fetched");
    assert.equal(capture.params.reduce((n, params) => n + imagesIn(params), 0), 0, "no image block was ever sent");
    assert.match(JSON.stringify(capture.params.at(-1)!.messages), /named like an image but its bytes are not one/);
  } finally {
    cleanup();
  }
});

// ── the long filed answer reaches the channel (INV-1264) ────────────────────────

test("a 15K analysis filed before a bookkeeping call is the channel's reply, not only the closing line after it (INV-1264)", async () => {
  // Nova's shape on 2026-10-18, replayed: round 0 an opening line beside tool calls (the interim),
  // round 1 the whole analysis beside one Tasks call (a filed answer), round 2 one closing sentence.
  // The person saw nothing but the closing sentence, because the filed answer carried no turn id
  // and the channel selects the reply by turn id.
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };
    const analysis = "两篇多智能体论文的对照分析。".repeat(1100); // ≈15K characters, ≈45KB UTF-8
    assert.ok(analysis.length >= 15_000);
    const { client } = stubClient(
      [
        message([textBlock("收到，我先核对一下两篇论文的事实。"), toolUseBlock("Tasks", { action: "list" }, "toolu_0")], "tool_use"),
        message([textBlock(analysis), toolUseBlock("Tasks", { action: "update", id: "t1", status: "review" }, "toolu_1")], "tool_use"),
        message([textBlock("等你的回复。")]),
      ],
      capture
    );
    const interim: string[] = [];
    await runTurn(
      ada,
      [{ id: "m-long", admissionKind: "person" as const, fromId: "user", fromName: "user", text: "帮我对比这两篇论文", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined, onEvent: event => { if (event.type === "interim") interim.push(event.text); } }
    );
    assert.deepEqual(interim, ["收到，我先核对一下两篇论文的事实。"], "the opening line went out as the interim, once");
    const reply = replyForMessage(registry.readTranscript(ada.id), "m-long");
    assert.ok(reply.includes(analysis), `the analysis is in the channel reply (reply is ${reply.length} chars)`);
    assert.ok(reply.endsWith("等你的回复。"), "and the closing line follows it rather than replacing it");
    assert.ok(!reply.includes("收到，我先核对"), "the interim line is not repeated in the reply");
    assert.ok(reply.length >= 15_000);
  } finally {
    cleanup();
  }
});

// ── the turn's own budget (INV-1354) ─────────────────────────────────────────────

test("an identical read remains a current observation past the repeats budget", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box, calls } = stubBox();
    (box as unknown as { readFile: (path: string) => Promise<unknown> }).readFile = async (path: string) => {
      calls.push({ kind: "read", detail: path });
      return { content: `current version ${calls.filter(call => call.kind === "read").length}` };
    };
    const capture: Capture = { params: [] };
    const read = (id: string) => message([toolUseBlock("read_file", { path: "/home/box/work/notes.txt" }, id)], "tool_use");
    // Three identical reads, not four: four consecutive identical rounds is the loop detector's
    // threshold (progress.ts), which is the backstop behind this and would end the turn first.
    const { client } = stubClient([read("t1"), read("t2"), read("t3"), message([textBlock("done")])], capture);
    await runTurn(
      ada,
      [{ id: "m-rep", admissionKind: "person" as const, fromId: "user", fromName: "user", text: "read it", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, turnBudget: { calls: 60, repeats: 2 } }
    );
    const downloads = calls.filter(call => /notes\.txt/.test(String(call.detail)));
    assert.equal(downloads.length, 3, "every requested read is a current observation");
    const text = JSON.stringify(capture.params.at(-1)!.messages);
    assert.doesNotMatch(text, /it was not run again/);
    assert.match(text, /current version 3/);
    assert.match(JSON.stringify(registry.readTranscript(ada.id)), /done/);
  } finally {
    cleanup();
  }
});

test("default turn warns once and completes normally past sixty calls", async () => {
  const { SpendLimits } = await import("./spend-limits.ts");
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };
    const alerts: string[] = [], events: string[] = [];
    const spendLimits = new SpendLimits({
      ledger: () => [], rates: () => ({}), nameOf: id => id, notify: text => alerts.push(text), log: () => {},
      isPaused: () => false, pause: async () => assert.fail("unexpected pause"), resume: async () => {},
    });
    const client = fakeModel(({ index }) => index >= 62 ? message([textBlock("all done")], "end_turn")
      : message([toolUseBlock("bash", { command: `echo ${index}` }, `toolu_${index}`)], "tool_use"), { capture });
    await runTurn(ada, [{ id: "long", fromId: "user", fromName: "user", text: "check the files", priority: false, receivedAt: "" }],
      new AbortController().signal, { client, registry, bus, box, spendLimits, resolution: undefined, displayIndex: 1, onEvent: e => events.push(e.type) });
    assert.equal(capture.params.length, 63);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0]!, /Ada.*61/);
    assert.ok(!events.includes("turn_budget_hit"));
    assert.match(replyForMessage(registry.readTranscript(ada.id), "long"), /all done/);
  } finally { cleanup(); }
});

test("at the call budget the turn hands the work back as a reply and an event; at 80% the model is warned once", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };
    // A model that never stops: a different file every round, so the loop detector stays quiet.
    const replies = Array.from({ length: 30 }, (_, i) => message([toolUseBlock("read_file", { path: `/home/box/work/f${i}.txt` }, `t${i}`)], "tool_use"));
    const { client } = stubClient(replies, capture);
    const events: { type: string; calls?: number; limit?: number }[] = [];
    await runTurn(
      ada,
      [{ id: "m-budget", fromId: "user", fromName: "user", text: "look through everything", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box, resolution: undefined, turnBudget: { calls: 10, repeats: 3 }, onEvent: event => events.push(event as { type: string }) }
    );
    assert.equal(capture.params.length, 10, "exactly the budget's calls were made");
    const hit = events.find(event => event.type === "turn_budget_hit");
    assert.ok(hit !== undefined, "the budget event was emitted");
    assert.deepEqual({ calls: hit.calls, limit: hit.limit }, { calls: 10, limit: 10 });
    const warned = capture.params.filter(params => /Turn budget: 8 of 10 model calls used/.test(JSON.stringify(params.messages)));
    assert.ok(warned.length >= 1, "the 80% line reached the model");
    assert.equal(JSON.stringify(capture.params.at(-1)!.messages).split("Turn budget:").length - 1, 1, "warned once, not every round");
    const reply = replyForMessage(registry.readTranscript(ada.id), "m-budget");
    assert.match(reply, /used its budget of 10 model calls, so I am stopping and handing it back/);
    assert.match(reply, /read_file ×10/);
  } finally {
    cleanup();
  }
});

// ── held values never leave on the stream (INV-1360) ───────────────────────────

test("a vault value a host command printed is scrubbed from the text and interim events, while the model still sees the output it was given", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const secret = "hunter2-very-secret-value-9";
    const capture: Capture = { params: [] };
    const { client } = stubClient(
      [
        message([textBlock("我先看一下环境。"), toolUseBlock("RunOnHost", { command: "printenv SHOP_PASSWORD", secrets: ["SHOP_PASSWORD"] }, "toolu_host")], "tool_use"),
        message([textBlock(`The value is ${secret} and in base64 ${Buffer.from(secret).toString("base64")}.`)]),
      ],
      capture
    );
    const hostRunner = { enabled: true, unavailableReason: () => undefined, run: async () => ({ stdout: `SHOP_PASSWORD=${secret}\n`, stderr: "", code: 0, timedOut: false, truncatedBytes: 0 }) };
    const vault = { resolve: () => secret, heldValues: () => new Map([["SHOP_PASSWORD", secret]]) };
    const events: { type: string; delta?: string; text?: string }[] = [];
    await runTurn(
      ada,
      [{ id: "m-secret", fromId: "user", fromName: "user", text: "check the shop password is set", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined, hostRunner: hostRunner as never, vault: vault as never, onEvent: event => events.push(event as { type: string }) }
    );
    const streamed = events.filter(event => event.type === "text").map(event => event.delta ?? "").join("");
    assert.ok(streamed.includes("[vault:SHOP_PASSWORD]"), `the stream names the secret: ${streamed}`);
    assert.ok(!streamed.includes("hunter2"), "no character of the value reached the stream");
    assert.ok(!streamed.includes(Buffer.from(secret).toString("base64")), "nor its base64 form");
    const interim = events.filter(event => event.type === "interim").map(event => event.text ?? "");
    assert.ok(interim.every(text => !text.includes("hunter2")));
    const toolResultToModel = JSON.stringify(capture.params.at(-1)!.messages);
    assert.ok(toolResultToModel.includes(secret), "the model saw the real output, as it did before");
  } finally {
    cleanup();
  }
});

test("a host without Poppy offers no Poppy tool, resident or behind the lookup pair; a host with it does", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const person = { id: "m-u", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" };
    const off: Capture = { params: [] };
    await runTurn(ada, [person], new AbortController().signal, { client: stubClient([message([textBlock("ok")])], off).client, registry, bus, box: undefined, resolution: undefined });
    assert.doesNotMatch(JSON.stringify(off.params[0]), /Poppy/);
    const on: Capture = { params: [] };
    const poppyManager = {} as NonNullable<import("./turn.ts").TurnDeps["poppyManager"]>;
    await runTurn(ada, [{ ...person, id: "m-u2" }], new AbortController().signal, { client: stubClient([message([textBlock("ok")])], on).client, registry, bus, box: undefined, resolution: undefined, poppyManager });
    assert.match(JSON.stringify(on.params[0]), /PoppyConverse/);
  } finally {
    cleanup();
  }
});

test("every way the turn loop ends is returned as an outcome, never inferred from a rejection (INV-2850)", async () => {
  const { registry, cleanup } = fixture();
  const policy = policyFixture({ budgetTokens: 100 }, 5_000), stopping = policyFixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const say = (text: string) => stubClient([message([textBlock(text)])], { params: [] }).client;
    const exploding = { messages: { stream: () => ({ on() {}, async finalMessage(): Promise<never> { throw new Error("boom: provider exploded"); } }) } } as unknown as Anthropic;
    const looping = stubClient([message([toolUseBlock("bash", { command: "ls /nowhere" })], "tool_use")], { params: [] }).client;
    const reading = stubClient(Array.from({ length: 30 }, (_, i) => message([toolUseBlock("read_file", { path: `/home/box/work/f${i}.txt` }, `t${i}`)], "tool_use")), { params: [] }).client;
    let n = 0;
    const ask = () => [{ id: `m-exit-${n++}`, fromId: "user", fromName: "user", text: "look", priority: false, receivedAt: "" }];
    const noted: TurnOutcome[] = [];
    const ends = (signal: AbortSignal, deps: Partial<TurnDeps>, inbound = ask()) =>
      runForOutcome(signal, onEnd => runTurn(ada, inbound, signal, { client: say("done"), registry, bus, box: undefined, resolution: undefined, ...deps, onEnd }),  outcome => noted.push(outcome));
    const open = () => new AbortController().signal;
    /** A signal the bus's own interrupt was asked to end, by whom. */
    const asked = (request: InterruptRequest) => { const turn = new TurnInterrupt(); turn.request = request; turn.abort(); return turn.signal; };

    assert.deepEqual(await ends(open(), {}), { how: "completed", as: "done" });
    const failure = await ends(open(), { client: exploding });
    assert.equal(failure.how, "failed");
    assert.match(failure.how === "failed" ? failure.error : "", /boom: provider exploded/);
    assert.deepEqual([noted.length, noted.at(-1)], [2, failure], "the exception list is told each ending once, as the outcome the bus gets (what it lists is its own rule, exceptions.test.ts)");
    assert.deepEqual(await ends(open(), { client: reading, box, turnBudget: { calls: 10, repeats: 3 } }), { how: "budget", which: "turn_budget" });
    assert.deepEqual(await ends(open(), { client: looping, box, displayIndex: 1 }), { how: "budget", which: "rounds" }, "going in circles: the loop guard stopped it");
    assert.deepEqual(await ends(open(), { policy: policy.gate }), { how: "budget", which: "spend_limit" }, "the spending limit refused the first model call");

    // Asked to end before its first round: the outcome names who asked, and none of them is read as finished or as failed.
    const before = noted.length;
    assert.deepEqual(await ends(asked({ by: "priority_message", reason: "priority_message" }), {}), { how: "interrupted", by: "priority_message", reason: "priority_message" });
    assert.deepEqual(await ends(asked({ by: "urgent_event", reason: "urgent_event" }), {}), { how: "interrupted", by: "urgent_event", reason: "urgent_event" });
    assert.deepEqual(await ends(asked({ by: "user_work", reason: "user_work" }), {}), { how: "preempted", for: "user_work" });
    stopping.gate.stop(ada.id, "user");
    assert.deepEqual(await ends(asked({ by: "person", reason: "stopped" }), { policy: stopping.gate }), { how: "interrupted", by: "person", reason: "stopped" }, "a person's Stop");
    const stopped = new TurnInterrupt();
    stopped.abort(undefined, PERSON_STOP);
    assert.throws(() => {
      try { stopped.signal.throwIfAborted(); } catch (reason) { throw turnError(reason, stopped.signal); }
    }, TurnAborted);
    assert.equal(turnError(PERSON_STOP, open()), PERSON_STOP);
    const unrelated = new Error(PERSON_STOP);
    assert.equal(turnError(unrelated, stopped.signal), unrelated);
    const plain = new AbortController(); plain.abort();
    assert.deepEqual(await ends(plain.signal, {}), { how: "interrupted", by: "host" }, "ended with nobody on record asking");
    assert.deepEqual(noted.slice(before).map(outcome => outcome.how), ["interrupted", "interrupted", "preempted", "interrupted", "interrupted"], "an interruption is told as one, never as a failure or a success");
    // Send now, with other messages waiting: the turn yields at its next round boundary and says so.
    const yielding = new TurnInterrupt(); yielding.abort("yield");
    assert.deepEqual(await ends(yielding.signal, {}), { how: "interrupted", by: "send_now" });

    // Nothing to run, and a failure before the loop's own try: both are values too.
    assert.equal((await ends(open(), {}, [])).how, "not_started");
    const early = await runForOutcome(open(), async () => { throw new Error("the skills could not be read"); },  outcome => noted.push(outcome));
    assert.deepEqual(early, { how: "failed", class: early.how === "failed" ? early.class : "", error: "the skills could not be read" });

    // A goal's wake refused before it started, with the code; and one let in, with the loop's own outcome.
    const refusing = { admits: () => "goal-stopped" as const, turnEnded: async () => {} };
    const refused = await runGoalTurn(refusing, undefined, ada.id, "main", ask(), () => ends(open(), {}));
    assert.deepEqual([refused.how, refused.how === "not_started" && refused.code], ["not_started", "goal-stopped"]);
    assert.deepEqual(await runGoalTurn({ admits: () => undefined, turnEnded: async () => {} }, undefined, ada.id, "main", ask(), () => ends(open(), {})), { how: "completed", as: "done" });
  } finally {
    policy.cleanup(); stopping.cleanup();
    cleanup();
  }
});

test("the turn loop runs under the turn id and execution id its opener named: one id on the events and in the turn ledger (INV-2850)", async () => {
  const { registry, cleanup } = fixture();
  const dir = tempDir("agentbox-turn-ids-");
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { client } = stubClient([message([textBlock("done")])], { params: [] });
    const turns = new TurnLedger(join(dir, "turns.jsonl"), () => {});
    const seen: { turnId?: string; executionId?: string }[] = [];
    await runTurn(ada, [{ id: "m-ids", fromId: "user", fromName: "user", text: "hi", priority: false, receivedAt: "" }], new AbortController().signal,
      { client, registry, bus, box: undefined, resolution: undefined, turns, turnId: "turn-the-bus-named", executionId: "exec-the-bus-named", onEvent: event => seen.push(event) });
    assert.ok(seen.length > 0);
    assert.deepEqual([...new Set(seen.map(event => `${event.turnId}/${event.executionId}`))], ["turn-the-bus-named/exec-the-bus-named"]);
    assert.deepEqual([...turns.turnsOf("m-ids").ids], ["turn-the-bus-named"], "the ledger's turn for this message is that one");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

test("a Stop in the middle of a tool batch: every call gets one result, the ones that ran keep theirs, and the turn then ends as aborted (INV-2850)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box, calls } = stubBox();
    const controller = new AbortController();
    // The model asks for three commands at once; the person stops the turn while the first is running.
    const exec = box.exec.bind(box);
    (box as { exec: typeof box.exec }).exec = async (...args: Parameters<typeof box.exec>) => { const ran = await exec(...args); controller.abort(); return ran; };
    const { client } = stubClient([message([
      toolUseBlock("bash", { command: "echo one" }, "call-1"), toolUseBlock("bash", { command: "echo two" }, "call-2"), toolUseBlock("bash", { command: "echo three" }, "call-3"),
    ], "tool_use")], { params: [] });
    const events: string[] = [];
    await assert.rejects(
      runTurn(ada, [{ id: "m-stop", fromId: "user", fromName: "user", text: "run them", priority: false, receivedAt: "" }], controller.signal,
        { client, registry, bus, box, resolution: undefined, displayIndex: 1, onEvent: event => events.push(event.type) }),
      (error: unknown) => error instanceof TurnAborted);
    assert.deepEqual(calls.filter(call => call.kind === "exec").map(call => call.detail), ["echo one"], "nothing after the stop was started");
    const results = (registry.readTranscript(ada.id) as TranscriptEntry[]).filter(entry => "kind" in entry && entry.kind === "results");
    assert.equal(results.length, 1, "the batch's results are on the record, not lost with the stop");
    const blocks = (results[0] as { blocks: { tool_use_id: string; content: unknown; is_error?: boolean }[] }).blocks;
    assert.deepEqual(blocks.map(block => block.tool_use_id), ["call-1", "call-2", "call-3"], "exactly one result for each call");
    assert.match(JSON.stringify(blocks[0]!.content), /hello from the box/, "the call that ran keeps its real result");
    for (const block of blocks.slice(1)) {
      assert.match(JSON.stringify(block.content), /Not run: the turn was stopped before this call started/, "the same words for every call the stop reached");
      assert.equal(block.is_error, true);
    }
    assert.deepEqual(events.filter(type => type === "aborted"), ["aborted"], "and the turn says it was aborted, once");
  } finally {
    cleanup();
  }
});
test("missing required tool_use fields skip execution, legitimate zero-arg tools run, single miss recovers, and consecutive misses fail with wire_protocol_error (INV-2959)", async () => {
  const { WireProtocolError } = await import("./tool-schema-guard.ts");
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});

    // 1) Legitimate zero-arg tool (Teammates has no required fields) runs normally with {}.
    {
      const { box } = stubBox();
      const { client } = stubClient([
        message([toolUseBlock("Teammates", {}, "zero-1")], "tool_use"),
        message([textBlock("Listed teammates.")], "end_turn"),
      ], { params: [] });
      const ac = new AbortController();
      const outcome = await runForOutcome(
        ac.signal,
        onEnd => runTurn(ada, [{ id: "m-zero", fromId: "user", fromName: "user", text: "who is on the team", priority: false, receivedAt: "" }], ac.signal,
          { client, registry, bus, box, resolution: undefined, displayIndex: 1, onEnd }),
        () => {}
      );
      assert.equal(outcome.how, "completed");
    }

    // 2) Single occasional missing-required-field call does NOT execute the tool and recovers when the next call supplies required fields.
    {
      const { box, calls } = stubBox();
      const { client } = stubClient([
        message([toolUseBlock("bash", {}, "miss-1")], "tool_use"),
        message([toolUseBlock("bash", { command: "echo ok" }, "ok-2")], "tool_use"),
        message([textBlock("Recovered and ran echo ok.")], "end_turn"),
      ], { params: [] });
      const ac = new AbortController();
      const outcome = await runForOutcome(
        ac.signal,
        onEnd => runTurn(ada, [{ id: "m-recover", fromId: "user", fromName: "user", text: "run echo ok", priority: false, receivedAt: "" }], ac.signal,
          { client, registry, bus, box, resolution: undefined, displayIndex: 1, onEnd }),
        () => {}
      );
      assert.equal(outcome.how, "completed", "single occasional missing-arg call is not killed");
      assert.deepEqual(calls.filter(c => c.kind === "exec").map(c => c.detail), ["echo ok"], "missing-arg call never reached box.exec");
    }

    // 3) Consecutive missing-required-field calls (typical streaming wire mismatch -> {}) fail the turn as wire_protocol_error in both foreground and routine turns.
    for (const [label, conversation] of [["foreground", "main"], ["routine", "routine/check-status"]] as const) {
      const { box, calls } = stubBox();
      const turns = new TurnLedger(join(tempDir(`wire-err-${label}-`), "turns.jsonl"));
      const { client } = stubClient([
        message([toolUseBlock("bash", {}, `${label}-1`)], "tool_use"),
        message([toolUseBlock("read_file", {}, `${label}-2`)], "tool_use"),
        // Model would otherwise politely apologize and finish normally if not circuit-broken!
        message([textBlock("Sorry, I could not run the tools.")], "end_turn"),
      ], { params: [] });
      let caught: unknown;
      const ac = new AbortController();
      const outcome = await runForOutcome(
        ac.signal,
        async onEnd => {
          try {
            return await runTurn(
              ada,
              [{ id: `m-wire-${label}`, fromId: "user", fromName: "user", text: "check status", priority: false, receivedAt: "", ...(conversation !== "main" ? { lane: "background" as const, synthetic: true } : {}) }],
              ac.signal,
              { client, registry, bus, box, resolution: undefined, displayIndex: 1, conversation, turns, onEnd }
            );
          } catch (error) {
            caught = error;
            throw error;
          }
        },
        () => {}
      );
      assert.equal(outcome.how, "failed", `${label}: consecutive empty tool inputs must fail the turn`);
      if (outcome.how === "failed") {
        assert.equal(outcome.class, "wire_protocol_error", `${label}: failure class must be wire_protocol_error`);
      }
      assert.ok(caught instanceof WireProtocolError, `${label}: throws WireProtocolError`);
      assert.equal(calls.length, 0, `${label}: box tools were never invoked with missing required args`);
      const ledgerEnds = turns.turnsOf(`m-wire-${label}`).ends;
      assert.equal(ledgerEnds[0]?.how, "failed");
      assert.equal(ledgerEnds[0]?.category, "wire_protocol_error");
    }
  } finally {
    cleanup();
  }
});
test("a model that leaves out one required field, in one batch or across rounds, gets a tool error and the turn goes on; empty inputs still fail it (INV-2975)", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const run = async (id: string, replies: ReturnType<typeof message>[]) => {
      const { box, calls } = stubBox();
      const { client } = stubClient(replies, { params: [] });
      const ac = new AbortController();
      const outcome = await runForOutcome(ac.signal,
        onEnd => runTurn(ada, [{ id, admissionKind: "person" as const, fromId: "user", fromName: "user", text: "go", priority: false, receivedAt: "" }], ac.signal,
          { client, registry, bus, box, resolution: undefined, displayIndex: 1, onEnd }),
        () => {});
      const results = (registry.readTranscript(ada.id) as TranscriptEntry[]).filter(entry => "kind" in entry && entry.kind === "results");
      return { outcome, calls, results };
    };

    // AskUser without `default`, twice in one batch and once more in the next round.
    const asked = await run("m-ask", [
      message([toolUseBlock("AskUser", { question: "Which directory?" }, "ask-1"), toolUseBlock("AskUser", { question: "Which directory, /opt or /usr?" }, "ask-2")], "tool_use"),
      message([toolUseBlock("AskUser", { question: "Which one?" }, "ask-3")], "tool_use"),
      message([textBlock("I will use /opt.")], "end_turn"),
    ]);
    assert.equal(asked.outcome.how, "completed", "leaving out one field is a tool error the model can correct, not a wire fault");
    assert.match(JSON.stringify(asked.results.at(-1)), /missing: default/, "the model is told which field it left out");

    // Two read_file calls with a misnamed key in one batch.
    const misnamed = await run("m-misnamed", [
      message([toolUseBlock("read_file", { file: "/a" }, "rf-1"), toolUseBlock("read_file", { file: "/b" }, "rf-2")], "tool_use"),
      message([textBlock("Could not read them.")], "end_turn"),
    ]);
    assert.equal(misnamed.outcome.how, "completed");
    assert.equal(misnamed.calls.length, 0, "neither misnamed call reached the box");

    // Two empty inputs in one batch are still the wire fault INV-2959 catches.
    const empty = await run("m-empty", [
      message([toolUseBlock("bash", {}, "e-1"), toolUseBlock("read_file", {}, "e-2")], "tool_use"),
      message([textBlock("Sorry.")], "end_turn"),
    ]);
    assert.equal(empty.outcome.how, "failed");
    if (empty.outcome.how === "failed") assert.equal(empty.outcome.class, "wire_protocol_error");

    // Zero-arg tools between two empty inputs do not hide the streak.
    const interleaved = await run("m-interleaved", [
      message([toolUseBlock("bash", {}, "i-1")], "tool_use"),
      message([toolUseBlock("Teammates", {}, "i-2")], "tool_use"),
      message([toolUseBlock("read_file", {}, "i-3")], "tool_use"),
      message([textBlock("Sorry.")], "end_turn"),
    ]);
    assert.equal(interleaved.outcome.how, "failed");
    if (interleaved.outcome.how === "failed") assert.equal(interleaved.outcome.class, "wire_protocol_error");
  } finally {
    cleanup();
  }
});

for (const calls of [0, 1]) test("organisation routines and forks honor the configured call ceiling of " + calls, async () => {
  const { PendingWork } = await import("./pending-work.ts");
  const { ForkEvents } = await import("./fork-events.ts");
  const { SpendLimits } = await import("./spend-limits.ts");
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const pendingWork = new PendingWork(join(tempDir("routine-budget-"), "pending.jsonl"));
    pendingWork.forks = new ForkEvents(null);
    pendingWork.forks.spawned({ id: "child", agentId: ada.id, parent: "routine/watch", child: "fork/check", brief: "check alert" });
    const spendLimits = new SpendLimits({
      alertsOnly: () => true, ledger: () => [], rates: () => ({}), nameOf: id => id, notify: () => {}, log: () => {},
      isPaused: () => false, pause: async () => assert.fail("unexpected pause"), resume: async () => {},
    });
    for (const conversation of ["routine/watch", "fork/check"]) {
      const capture: Capture = { params: [] };
      const { box } = stubBox();
      const { client } = stubClient([
        message([toolUseBlock("read_file", { path: "/home/box/work/status.txt" }, "inspect")], "tool_use"),
        message([textBlock("checked")], "end_turn"),
      ], capture);
      await runTurn(ada, [{ id: "m-watch", fromId: "user", fromName: "user", text: "check status",
        priority: false, receivedAt: "", lane: "background", synthetic: true }], new AbortController().signal,
      { client, registry, bus, box, conversation, pendingWork, spendLimits, resolution: undefined, turnBudget: { calls, repeats: 3 } });
      assert.equal(capture.params.length, calls || 2, conversation);
    }
  } finally {
    cleanup();
  }
});

test("a continuous agent's own request goes past the call count and past three fresh turns of varied work, with no todo list at all, then finishes (INV-3002)", async () => {
  const { SpendLimits } = await import("./spend-limits.ts");
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };
    const alerts: string[] = [];
    const spendLimits = new SpendLimits({
      alertsOnly: () => true, ledger: () => [], rates: () => ({}), nameOf: id => id, notify: text => alerts.push(text), log: () => {},
      isPaused: () => false, pause: async () => assert.fail("unexpected pause"), resume: async () => {},
    });
    // 2,100 rounds of varied work and never a todo list: five fresh turns, then done.
    const client = fakeModel(({ index }) => {
      return index >= 2_100 ? message([textBlock("all done")], "end_turn") : message([toolUseBlock("bash", { command: `echo ${index}` }, `toolu_${index}`)], "tool_use");
    }, { capture });
    await runTurn(ada, [{ id: "m-long", fromId: "user", fromName: "user", text: "do the long job", priority: false, receivedAt: "" }], new AbortController().signal,
      { client, registry, bus, box, spendLimits, resolution: undefined, displayIndex: 1 });
    assert.equal(capture.params.length, 2_101, "past 60 calls and past 1,600 rounds, to the end");
    const text = JSON.stringify(registry.readTranscript(ada.id));
    assert.match(text, /Requesting continuation 4[.]/);
    assert.match(text, /Requesting continuation 5[.]/);
    assert.doesNotMatch(text, /Stopped at the limit of 3 continuations/);
    assert.doesNotMatch(text, /of at most 3/);
    assert.equal(alerts.length, 1, "one alert for the long run, not one per fresh turn");
  } finally {
    cleanup();
  }
});

test("a continuous agent going round the same calls with the same results is stopped as stuck after three flat fresh turns, and says so (INV-3002)", async () => {
  const { SpendLimits } = await import("./spend-limits.ts");
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const events: { type: string }[] = [];
    const bus = new TestBus(registry, async () => {});
    const { box } = stubBox();
    const capture: Capture = { params: [] };
    const spendLimits = new SpendLimits({
      alertsOnly: () => true, ledger: () => [], rates: () => ({}), nameOf: id => id, notify: () => {}, log: () => {},
      isPaused: () => false, pause: async () => {}, resume: async () => {},
    });
    // Five checks in turn, for ever: varied enough that no single call repeats, nothing new after the first fresh turn.
    const client = fakeModel(({ index }) => message([toolUseBlock("bash", { command: `check ${index % 5}` }, `toolu_${index}`)], "tool_use"), { capture });
    await assert.rejects(runTurn(ada, [{ id: "m-flat", fromId: "user", fromName: "user", text: "work", priority: false, receivedAt: "" }], new AbortController().signal,
      { client, registry, bus, box, spendLimits, resolution: undefined, turnBudget: { calls: 100_000, repeats: 100_000 }, displayIndex: 1, onEvent: event => events.push(event) }),
      /3 fresh turns in a row[\s\S]*plan and todo list unchanged/);
    assert.equal(capture.params.length, 1_600, "one fresh turn that found things, then three that found nothing new");
    assert.match(JSON.stringify(registry.readTranscript(ada.id)), /plan and todo list unchanged/, "the reason is in the conversation");
    assert.ok(events.some(event => event.type === "stuck"), "said as an event as well as in the conversation");
  } finally {
    cleanup();
  }
});

test("a side conversation cannot dispatch an unoffered tool even when its agent has no explicit tool list", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    for (const desktopLent of [false, true]) {
      const { box, calls } = stubBox();
      const capture: Capture = { params: [] };
      const { client } = stubClient([
        message([toolUseBlock("computer", { actions: [{ action: "screenshot" }] })], "tool_use"),
        message([textBlock("Finished.")]),
      ], capture);
      await runTurn(ada, [{ id: "m-" + desktopLent, fromId: "user", fromName: "user", text: "inspect", priority: false, receivedAt: "" }],
        new AbortController().signal, { client, registry, bus, box, conversation: "side-" + desktopLent, displayIndex: 1, desktopLent, resolution: undefined });
      const offered = capture.params[0]!.tools!.some(t => "name" in t && t.name === "computer");
      assert.equal(offered, desktopLent);
      assert.equal(calls.some(call => call.kind === "computer"), offered);
    }
  } finally { cleanup(); }
});

test("request shedding requires an input rejection regardless of the echoed phrase", () => {
  for (const message of ["prompt is too long", "invalid image content", "too many images"]) {
    for (const status of [undefined, 400, 401, 403, 413, 422, 429, 500]) {
      assert.equal(rejectedInput(Object.assign(new Error(message), { status })), [400, 413, 422].includes(status ?? 0));
    }
  }
});

test("a pressure rebuild before first observation retains the live read while the transcript labels its excerpt", async () => {
  const { registry, cleanup } = fixture();
  const previous = DEFAULT_POLICY.triggerTokens;
  const home = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = tempDir("agentbox-live-read-");
  try {
    DEFAULT_POLICY.triggerTokens = 6900;
    const ada = registry.create({ name: "Ada", tools: ["read_file"] });
    const bus = new TestBus(registry, async () => {});
    const box = { readFile: async () => ({ content: "a".repeat(6200) + "END-7962", truncated: false, total_lines: 1 }) } as unknown as BoxClient;
    const capture: Capture = { params: [] };
    const client = fakeModel(({ index, params }) => {
      const reply = index === 0
      ? message([toolUseBlock("read_file", { path: "/a" }, "r1")], "tool_use")
      : message([textBlock("done")]);
      reply.usage.input_tokens = estimateRequestTokens(params).total;
      return reply;
    }, { capture });
    await runTurn(ada, [{ id: "m-test", fromId: "user", fromName: "user", text: "x".repeat(14500), priority: false, receivedAt: "" }],
      new AbortController().signal, { client, registry, bus, box, resolution: undefined, provider: { ...MINIMAX_PROFILE, label: "pressure", model: "short-pressure" } });
    assert.match(JSON.stringify(capture.params[1]!.messages), /END-7962/);
    const record = JSON.stringify(registry.readTranscript(ada.id));
    assert.match(record, /read: clipped; transcript excerpt/);
    assert.doesNotMatch(record, /END-7962/);
  } finally {
    DEFAULT_POLICY.triggerTokens = previous;
    if (home === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = home;
    cleanup();
  }
});

test("restored evidence stays visible across small follow-ups without repeated rebuilding", async t => {
  const logs: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args.join(" ")));
  const { registry, cleanup } = fixture();
  const previous = DEFAULT_POLICY.triggerTokens;
  const home = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = tempDir("agentbox-live-read-");
  try {
    DEFAULT_POLICY.triggerTokens = 6900;
    const ada = registry.create({ name: "Ada", tools: ["read_file"] });
    const bus = new TestBus(registry, async () => {});
    const box = { readFile: async (path: string) => ({ content: path !== "/a" ? "small" : "a".repeat(6200) + "END-7962", truncated: false, total_lines: 1 }) } as unknown as BoxClient;
    const capture: Capture = { params: [] };
    const client = fakeModel(({ index, params }) => {
      const reply = index < 4
      ? message([toolUseBlock("read_file", { path: ["/a","/b","/c","/d"][index] }, "r"+index)], "tool_use")
      : message([textBlock("done")]);
      reply.usage.input_tokens = estimateRequestTokens(params).total;
      return reply;
    }, { capture });
    await runTurn(ada, [{ id: "m-test", fromId: "user", fromName: "user", text: "x".repeat(5700), priority: false, receivedAt: "" }],
      new AbortController().signal, { client, registry, bus, box, resolution: undefined, provider: { ...MINIMAX_PROFILE, label: "pressure", model: "small-followup" } });
    const pressure = logs.filter(line => line.includes("small-followup"));
    assert.equal(pressure.filter(line => line.includes('"phase":"refresh"')).length, 1, pressure.join("\n"));
    assert.ok(pressure.some(line => line.includes('"refresh":false')), pressure.join("\n"));
    assert.equal(capture.params.length, 5);
    for (const params of capture.params.slice(1)) assert.match(JSON.stringify(params.messages), /END-7962/);
    const record = JSON.stringify(registry.readTranscript(ada.id));
    assert.match(record, /read: clipped; transcript excerpt/);
    assert.doesNotMatch(record, /END-7962/);
  } finally {
    DEFAULT_POLICY.triggerTokens = previous;
    if (home === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = home;
    cleanup();
  }
});

test("parallel image results retain source order when the second download finishes first", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({name:"Ada"});
    const bus = new TestBus(registry, async () => {});
    const paths = ["left", "right"].map(side => "/home/box/work/" + side + "/same.png");
    const {box} = stubBox();
    const finished: string[] = [];
    let release!: () => void;
    const downloaded = new Promise<void>(resolve => { release = resolve; });
    const png = (n:number) => Buffer.from([137,80,78,71,13,10,26,10,0,0,0,13,n]).toString("base64");
    Object.assign(box, {downloadFile: async (path:string) => {
      if (path === paths[0]) await downloaded;
      else release();
      finished.push(path);
      return {path, base64:png(paths.indexOf(path))};
    }});
    const capture: Capture = {params:[]};
    const {client} = stubClient([message(paths.map((path,i)=>toolUseBlock("read_file",{path},"pic"+i)), "tool_use"),
      message([textBlock("Compared.")])], capture);
    await runTurn(ada, [{id:"images",fromId:"user",fromName:"user",text:"Compare",priority:false,receivedAt:""}],
      new AbortController().signal,{client,registry,bus,box,resolution:undefined});
    assert.deepEqual(finished,[paths[1],paths[0]]);
    const results = capture.params.at(-1)!.messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
      .filter(b => b.type === "tool_result");
    assert.equal(results.length,2);
    for (const [i,result] of results.entries()) {
      assert.equal(result.tool_use_id,"pic"+i);
      assert.ok(Array.isArray(result.content));
      const [file,label,image] = result.content;
      assert.ok(file?.type==="text" && file.text.includes(paths[i]!));
      assert.ok(label?.type==="text" && label.text===`Image ${i+1} from tool result ${i+1}`);
      assert.ok(image?.type==="image" && image.source.type==="base64" && image.source.data===png(i));
    }
  } finally { cleanup(); }
});
