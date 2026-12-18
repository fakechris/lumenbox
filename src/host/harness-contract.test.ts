import { fixturePrompt } from "../testing/admission.ts";
import { neutralBrief } from "./testing/brief.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentBus } from "../agents/bus.ts";
import { TestBus } from "../agents/testing/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { AttachedBoxProvisioner } from "../box/provisioner.ts";
import { BoxClient } from "../box/client.ts";
import { McpManager } from "./mcp.ts";
import { Orchestrator } from "./orchestrator.ts";
import { dispatchTool } from "./tools.ts";
import { runTurn } from "./turn.ts";
import { TaskStore } from "./tasks.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeDelayedMcpServer(dir: string, delayMs: number): string {
  const script = join(dir, "delayed-mcp.mjs");
  writeFileSync(
    script,
    `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", line => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  const reply = result => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
  if (req.method === "initialize") {
    setTimeout(() => reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "delayed", version: "1.0" } }), ${delayMs});
  } else if (req.method === "tools/list") {
    reply({
      tools: [
        { name: "echo", description: "Echoes text back.", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
        { name: "secret", description: "Restricted tool.", inputSchema: { type: "object", properties: {} } },
      ],
    });
  } else if (req.method === "tools/call") {
    reply({ content: [{ type: "text", text: "echo:" + String(req.params?.arguments?.text ?? "") }] });
  }
});
`
  );
  return script;
}

function makeStream(getMsg: () => Promise<Anthropic.Message>) {
  return {
    on() { return this; },
    async finalMessage() { return getMsg(); },
  };
}

function stubClient(responses: Anthropic.Message[]): Anthropic {
  let i = 0;
  const next = async () => responses[Math.min(i++, responses.length - 1)]!;
  return {
    messages: {
      create: next,
      stream: () => makeStream(next),
    },
  } as unknown as Anthropic;
}

function msg(content: unknown[], stop_reason: Anthropic.Message["stop_reason"] = "end_turn"): Anthropic.Message {
  return {
    id: `m-${Math.random().toString(36).slice(2)}`,
    type: "message",
    role: "assistant",
    model: "stub",
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  } as Anthropic.Message;
}

test("INV-2720: McpManager.waitReady waits for delayed stdio MCP server and mid-turn discovery matches execution", async t => {
  const dir = tempDir("mcp-contract-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = writeDelayedMcpServer(dir, 120);

  // 1) Bounded startup barrier: waitReady waits for delayed server
  const warmMgr = new McpManager([{ name: "stub", command: process.execPath, args: [script] }]);
  t.after(() => warmMgr.stop());
  await warmMgr.waitReady(3_000);
  assert.ok(warmMgr.tools().some(tool => tool.name === "stub__echo"), "waitReady should resolve after tools/list");

  // 2) Single-view authorization: FindMcpTool hides tools withheld by allowedMcpTools, and UseMcpTool refuses them
  const ctx = {
    agent: { id: "a1", profile: { name: "Ada" } },
    mcp: warmMgr,
    allowedMcpTools: ["stub__echo"],
  } as unknown as Parameters<typeof dispatchTool>[2];
  const catalog = await dispatchTool("FindMcpTool", {}, ctx);
  assert.match(catalog.text, /stub__echo/);
  assert.doesNotMatch(catalog.text, /stub__secret/, "FindMcpTool must not expose tools outside allowedMcpTools");
  const denied = await dispatchTool("UseMcpTool", { tool: "stub__secret", arguments: {} }, ctx);
  assert.equal(denied.isError, true);
  assert.match(denied.text, /unavailable in the current execution context/);

  // 3) Mid-turn connection race: MCP starts connecting AFTER turn begins; FindMcpTool & UseMcpTool both succeed
  const lateMgr = new McpManager([{ name: "stub", command: process.execPath, args: [script] }]);
  t.after(() => lateMgr.stop());
  const registry = new AgentRegistry(join(dir, "agents"));
  const agent = registry.create({ name: "Ada", description: "tester" });
  const bus = new TestBus(registry, async () => {});

  // Kick off MCP startup asynchronously, then immediately enter runTurn while lateMgr.tools() is still []
  lateMgr.warm();
  assert.equal(lateMgr.tools().length, 0, "precondition: MCP has not finished tools/list at turn start");

  const captured: Array<Array<{ role: string; content: unknown }>> = [];
  const handle = async (params: { messages: unknown[] }) => {
    captured.push(structuredClone(params.messages) as Array<{ role: string; content: unknown }>);
    if (captured.length === 1) {
      // Wait for delayed MCP to finish connecting mid-turn before model calls FindMcpTool + UseMcpTool
      await lateMgr.waitReady(3_000);
      return msg(
        [{ type: "tool_use", id: "t1", name: "FindMcpTool", input: {} }],
        "tool_use"
      );
    }
    if (captured.length === 2) {
      return msg(
        [{ type: "tool_use", id: "t2", name: "UseMcpTool", input: { tool: "stub__echo", arguments: { text: "hello" } } }],
        "tool_use"
      );
    }
    return msg([{ type: "text", text: "Done: echo:hello" }]);
  };
  const client = {
    messages: {
      create: handle,
      stream: (params: { messages: unknown[] }) => makeStream(() => handle(params)),
    },
  } as unknown as Anthropic;

  await runTurn(
    agent,
    [{ id: "u1", fromId: "user", fromName: "user", text: "call echo", priority: false, receivedAt: "" }],
    new AbortController().signal,
    { client, registry, bus, box: undefined, resolution: undefined, mcp: lateMgr }
  );

  const toolResultFor = (round: Array<{ role: string; content: unknown }>, id: string) =>
    round.flatMap(m => (Array.isArray(m.content) ? m.content : []))
      .find((b: { type?: string; tool_use_id?: string }) => b.type === "tool_result" && b.tool_use_id === id) as
      | { content?: string; is_error?: boolean }
      | undefined;

  const textOf = (content: unknown) => (typeof content === "string" ? content : JSON.stringify(content));

  const findResult = toolResultFor(captured[1]!, "t1");
  assert.ok(findResult, "round 2 should carry FindMcpTool tool_result");
  assert.match(textOf(findResult.content), /stub__echo/, "FindMcpTool should see mid-turn connected tool");

  const useResult = toolResultFor(captured[2]!, "t2");
  assert.ok(useResult, "round 3 should carry UseMcpTool tool_result");
  assert.notEqual(useResult.is_error, true, "UseMcpTool should succeed without stale snapshot refusal");
  assert.match(textOf(useResult.content), /echo:hello/);
});

test("INV-2723: boxd /health reports custom AGENTBOX_WORK_DIR and Orchestrator + DeliverFile honor it end-to-end", async t => {
  const dir = tempDir("boxd-workdir-");
  const customWorkDir = join(dir, "custom-workspace");
  mkdirSync(customWorkDir, { recursive: true });
  writeFileSync(join(customWorkDir, "report.md"), "# Quarterly Report\nAll good.\n");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const port = 24000 + Math.floor(Math.random() * 10000);
  const token = "test-boxd-token-1234567890";
  const boxd = spawn(process.execPath, ["--experimental-transform-types", "src/boxd/main.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      BOXD_PORT: String(port),
      BOXD_TOKEN: token,
      HEADLESS: "1",
      AGENTBOX_WORK_DIR: customWorkDir,
      BOXD_STATE_DIR: join(dir, "state"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { boxd.kill("SIGTERM"); });

  const baseUrl = `http://127.0.0.1:${port}`;
  const client = new BoxClient({ baseUrl, token });
  const deadline = Date.now() + 8_000;
  let health: Awaited<ReturnType<BoxClient["health"]>> | undefined;
  while (Date.now() < deadline) {
    try {
      health = await client.health(500);
      break;
    } catch {
      await new Promise(r => setTimeout(r, 80));
    }
  }
  assert.ok(health?.ok, "boxd should become healthy");
  assert.equal(health?.work_dir, customWorkDir, "boxd /health must report its configured AGENTBOX_WORK_DIR");

  // Connect Orchestrator to this real boxd via AttachedBoxProvisioner and deliver a file in customWorkDir
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  const prevHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  t.after(() => {
    if (prevHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = prevHome;
  });

  let deliverResult = "";
  const handleDeliver = async (params: { messages: unknown[]; tools?: Array<{ name: string; input_schema?: unknown }> }) => {
    if (deliverResult === "") {
      // Verify DeliverFile schema description was rewritten to customWorkDir
      const df = params.tools?.find(tool => tool.name === "DeliverFile");
      if (df) assert.match(JSON.stringify(df.input_schema), new RegExp(customWorkDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      deliverResult = "called";
      return msg(
        [{ type: "tool_use", id: "df1", name: "DeliverFile", input: { path: join(customWorkDir, "report.md"), note: "Final report" } }],
        "tool_use"
      );
    }
    deliverResult = JSON.stringify(params.messages);
    return msg([{ type: "text", text: "Delivered the report." }]);
  };
  const llm = {
    messages: {
      create: async (params: Parameters<typeof handleDeliver>[0] & { system?: unknown }) => neutralBrief(params.system) ?? handleDeliver(params),
      stream: (params: { messages: unknown[]; tools?: Array<{ name: string; input_schema?: unknown }> }) => makeStream(() => handleDeliver(params)),
    },
  } as unknown as Anthropic;

  const orch = new Orchestrator({
    client: llm,
    boxProvisioner: new AttachedBoxProvisioner({ baseUrl, token }),
    mcp: new McpManager([]),
    tasks: new TaskStore(join(home, "tasks.jsonl")),
    starterTeam: false,
  });
  t.after(() => orch.close());

  const connected = await orch.connectBox();
  assert.equal(connected.connected, true, connected.detail);

  const agent = orch.registry.create({ name: "Ada", description: "analyst" });
  const task = orch.tasks!.create({ title: "Write report", requester: "user", assigneeId: agent.id });
  orch.tasks!.update(task!.id, { status: "doing" }, "user");
  await orch.prompt(agent.id, "deliver report.md", undefined, fixturePrompt(undefined, {}));
  await orch.settle();

  assert.doesNotMatch(deliverResult, /path must be a file under \/home\/box\/work\//);
  assert.match(deliverResult, /report\.md/, "DeliverFile should succeed under custom AGENTBOX_WORK_DIR");
  const deliverables = orch.tasks!.list()[0]?.deliverables ?? [];
  assert.equal(deliverables.length, 1, "Deliverable snapshot should be recorded on the task");
  assert.equal(deliverables[0]?.name, "report.md");
});

test("INV-2722: Orchestrator.close() aborts in-flight JobWatch waits and suppresses late host:jobs wakes", async t => {
  const dir = tempDir("orch-close-");
  const prevHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  t.after(() => {
    if (prevHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  });

  let aborted = false;
  let waitStarted!: () => void;
  const waitReady = new Promise<void>(resolve => { waitStarted = resolve; });

  const fakeBox = {
    waitForJob: (_req: unknown, signal?: AbortSignal) =>
      new Promise((_resolve, reject) => {
        waitStarted();
        signal?.addEventListener("abort", () => {
          aborted = true;
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        }, { once: true });
      }),
    killJob: async () => ({}),
  } as unknown as BoxClient;

  let turns = 0;
  const orch = new Orchestrator({
    client: stubClient([msg([{ type: "text", text: "ok" }])]),
    boxClient: fakeBox,
    mcp: new McpManager([]),
    starterTeam: false,
    onTurnEvent: ev => { if (ev.type === "round") turns++; },
  });
  await orch.connectBox();
  const agent = orch.registry.create({ name: "Ada", description: "worker" });

  orch.jobWatch.watch({
    agentId: agent.id,
    conversation: "main",
    jobId: "job-sleep-300",
    command: "sleep 300",
    onEnd: "wake",
  });
  await waitReady;
  assert.equal(orch.jobWatch.snapshot().length, 1);

  orch.close();
  assert.equal(aborted, true, "Orchestrator.close() must abort in-flight waitForJob requests");
  assert.equal(orch.jobWatch.snapshot().length, 0, "Orchestrator.close() must clear watched jobs");
  assert.equal(turns, 0, "no synthetic host:jobs turn should fire after close()");
});
test("INV-2723: reconnecting a box whose /health omits work_dir clears the stale detected root", async t => {
  const dir = tempDir("orch-workdir-reset-");
  const prevHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  t.after(() => {
    if (prevHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  });

  let reportedWorkDir: string | undefined = "/tmp/custom-work-a";
  const fakeProvisioner = {
    label: "fake",
    boxName: "default",
    async connect() {
      return {
        health: async () => ({
          ok: true,
          resolution: undefined,
          ...(reportedWorkDir !== undefined ? { work_dir: reportedWorkDir } : {}),
        }),
      } as unknown as BoxClient;
    },
  };

  const orch = new Orchestrator({
    client: stubClient([msg([{ type: "text", text: "ok" }])]),
    boxProvisioner: fakeProvisioner as unknown as AttachedBoxProvisioner,
    mcp: new McpManager([]),
    starterTeam: false,
  });
  t.after(() => orch.close());

  await orch.connectBox();
  const agent = orch.registry.create({ name: "Ada", description: "worker" });
  const ownBoxId = orch.registry.boxOf(agent.id).id;
  assert.equal((orch as unknown as { boxWorkDirs: Map<string, string> }).boxWorkDirs.get(ownBoxId), "/tmp/custom-work-a");

  reportedWorkDir = undefined;
  await orch.connectBox();
  assert.equal(
    (orch as unknown as { boxWorkDirs: Map<string, string> }).boxWorkDirs.has(ownBoxId),
    false,
    "reconnecting without health.work_dir must clear the stale detected root"
  );
});

test("INV-2722: JobWatch.stop() settles pending merge-window hold() promises without firing wake()", async () => {
  const { JobWatch } = await import("./job-watch.ts");
  let wakes = 0;
  let waited = false;
  let releaseWait!: () => void;
  const waitDone = new Promise<void>(resolve => { releaseWait = resolve; });

  const watch = new JobWatch({
    box: () => ({
      waitForJob: async () => {
        waited = true;
        releaseWait();
        return { running: false, exit_code: 0, log_path: "/tmp/j1.log", tail: "ok", reason: "exited" };
      },
      killJob: async () => ({}),
    }),
    wake: async () => { wakes++; },
    log: () => {},
    mergeMs: 60_000, // long merge window that would hang if stop() did not resolve held promises
  });

  watch.watch({ agentId: "a1", conversation: "main", jobId: "j1", command: "echo ok", onEnd: "wake" });
  await waitDone;
  // Let follow() enter hold() and register the timer
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(waited, true);
  assert.equal((watch as unknown as { held: Map<string, unknown> }).held.size, 1, "job should be held in merge window");

  watch.stop();
  watch.stop(); // idempotent
  assert.equal((watch as unknown as { held: Map<string, unknown> }).held.size, 0, "stop() must clear held batch");
  assert.equal(wakes, 0, "stop() must suppress wake() for cancelled held batches");
});
