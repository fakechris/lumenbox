/**
 * The MCP bridge, against a real child process speaking the real protocol.
 *
 * A stub server rather than a mocked transport, because the failures worth catching
 * are the wire's own: a handshake in the wrong order, a framing bug that eats a
 * message, a dead pipe that leaves a promise hanging forever.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpManager, MCP_SEPARATOR } from "./mcp.ts";
import { customConnectorsToMcpConfigs } from "./custom-connectors.ts";

/** A minimal MCP server: initialize, tools/list, tools/call, and nothing else. */
const STUB = `
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  buffer += chunk;
  let at = buffer.indexOf("\\n");
  while (at >= 0) {
    const line = buffer.slice(0, at).trim();
    buffer = buffer.slice(at + 1);
    at = buffer.indexOf("\\n");
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === "initialize") {
      reply(message.id, { protocolVersion: "2025-06-18", capabilities: {} });
    } else if (message.method === "tools/list") {
      reply(message.id, { tools: [
        { name: "echo", description: "Says it back.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { text: { type: "string" } } } },
        { name: "boom", description: "Always fails." },
      ] });
    } else if (message.method === "tools/call") {
      if (message.params.name === "boom") {
        reply(message.id, { isError: true, content: [{ type: "text", text: "it broke" }] });
      } else if (message.params.name === "echo") {
        const text = message.params.arguments.text ?? "";
        // "$NAME" answers with the server's own variable, so a test can see what it was started with.
        reply(message.id, { content: [{ type: "text", text: "echo: " + (text.startsWith("$") ? (process.env[text.slice(1)] ?? "absent") : text) }] });
      } else {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { message: "no such tool" } }) + "\\n");
      }
    }
  }
});
function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}
`;

function withStub(): { path: string; cleanup: () => void } {
  const dir = tempDir("agentbox-mcp-");
  const path = join(dir, "stub-server.mjs");
  writeFileSync(path, STUB);
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a server's tools arrive prefixed, and calling one round-trips", async () => {
  const { path, cleanup } = withStub();
  const manager = new McpManager([{ name: "stub", command: process.execPath, args: [path] }]);
  try {
    await manager.ready();
    const names = manager.tools().map(tool => tool.name);
    assert.deepEqual(names, [`stub${MCP_SEPARATOR}echo`, `stub${MCP_SEPARATOR}boom`]);
    assert.ok(manager.owns(`stub${MCP_SEPARATOR}echo`), "the prefix is how ownership is decided");
    assert.ok(!manager.owns("bash"), "our own tools are not its business");

    assert.equal(manager.tools().find(tool => tool.name.endsWith("echo"))?.annotations?.readOnlyHint, true, "stdio metadata survives discovery");
    const said = await manager.call(`stub${MCP_SEPARATOR}echo`, { text: "hello" });
    assert.equal(said, "echo: hello");

    // A schema-less tool still gets one: the model cannot call what it cannot shape.
    const boom = manager.tools().find(tool => tool.name.endsWith("boom"))!;
    assert.deepEqual(boom.inputSchema, { type: "object", properties: {} });

    assert.deepEqual(manager.statuses(), [
      { name: "stub", running: true, toolCount: 2, detail: "2 tools" },
    ]);
  } finally {
    manager.stop();
    cleanup();
  }
});

test("a tool that reports failure throws with what it said", async () => {
  const { path, cleanup } = withStub();
  const manager = new McpManager([{ name: "stub", command: process.execPath, args: [path] }]);
  try {
    await manager.ready();
    await assert.rejects(() => manager.call(`stub${MCP_SEPARATOR}boom`, {}), /it broke/);
    // A protocol-level error is relayed too, rather than hanging.
    await assert.rejects(() => manager.call(`stub${MCP_SEPARATOR}ghost`, {}), /no such tool/);
  } finally {
    manager.stop();
    cleanup();
  }
});

test("a server that cannot start loses its tools, not the turn", async () => {
  const manager = new McpManager(
    [{ name: "broken", command: join(tmpdir(), "definitely-not-a-program-here") }],
    () => {}
  );
  try {
    await manager.ready(); // resolves: a dead server is a missing tool, not an exception
    assert.deepEqual(manager.tools(), []);
    assert.equal(manager.statuses()[0]!.running, false);
    await assert.rejects(() => manager.call(`broken${MCP_SEPARATOR}anything`, {}), /broken/);
  } finally {
    manager.stop();
  }
});

test("nothing configured is nothing spawned", async () => {
  const manager = new McpManager([]);
  assert.equal(manager.configured, false);
  await manager.ready();
  assert.deepEqual(manager.tools(), []);
  assert.equal(manager.owns("anything__at_all"), false);
});

test("an external tool is an ordinary tool: withheld by an allowlist, gated by policy", async () => {
  const { path, cleanup } = withStub();
  const { buildTools, dispatchTool } = await import("./tools.ts");
  const { PolicyGate } = await import("./policy.ts");
  const manager = new McpManager([{ name: "stub", command: process.execPath, args: [path] }]);
  try {
    await manager.ready();
    const echo = `stub${MCP_SEPARATOR}echo`;

    // The allowlist an agent's profile (or its scope) narrows to is the same list an
    // MCP tool has to appear on — the filter runTurn applies before offering them.
    const allowed = ["bash", echo];
    const offered = manager.tools().filter(tool => allowed.includes(tool.name));
    assert.deepEqual(offered.map(t => t.name), [echo], "boom is not on the list, so it is not offered");
    assert.ok(
      !buildTools(false, true, allowed).some(tool => tool.name.includes(MCP_SEPARATOR)),
      "our own builder never invents an external tool"
    );

    // Dispatch routes by ownership, and the gate runs first — a denial never reaches
    // the server.
    const context = {
      agent: { id: "a1", profile: { name: "Ada" } },
      registry: {} as never,
      bus: {} as never,
      box: undefined,
      mcp: manager,
    } as unknown as Parameters<typeof dispatchTool>[2];
    const ran = await dispatchTool(echo, { text: "through dispatch" }, context);
    assert.equal(ran.text, "echo: through dispatch");

    // Named in the gate's approval list, an external tool waits for a person exactly
    // as `bash` would — the point of routing it through the same gate at all.
    const gate = new PolicyGate({
      // Its own throwaway log. Without a path the gate replays — and appends to — the
      // real ~/.agentbox/policy.jsonl, so tests would inherit each other's pending
      // approvals and write into the installation's own record of who allowed what.
      path: join(tempDir("agentbox-policy-"), "policy.jsonl"),
      limits: {
        budgetWindowHours: 24,
        wakesPerWindow: 30,
        wakeWindowMinutes: 10,
        approvalRequiredTools: [echo],
        approvalRequiredCommands: [],
      },
    });
    const held = await dispatchTool(echo, { text: "nope" }, { ...context, policy: gate });
    assert.ok(held.isError, "held for consent rather than run");
    assert.equal(gate.pending().length, 1, "and it is waiting on a person, not lost");

    const unknown = await dispatchTool("nobody__owns_this", {}, context);
    assert.ok(unknown.isError);
    assert.match(unknown.text, /Unknown tool/);
  } finally {
    manager.stop();
    cleanup();
  }
});

test("past the budget the tools go behind a lookup pair, and the pair still obeys the gate", async () => {
  const { path, cleanup } = withStub();
  const { dispatchTool } = await import("./tools.ts");
  const { PolicyGate } = await import("./policy.ts");
  const manager = new McpManager([{ name: "stub", command: process.execPath, args: [path] }]);
  try {
    await manager.ready();
    const echo = `stub${MCP_SEPARATOR}echo`;
    const context = {
      agent: { id: "a1", profile: { name: "Ada" } },
      registry: {} as never,
      bus: {} as never,
      box: undefined,
      mcp: manager,
    } as unknown as Parameters<typeof dispatchTool>[2];

    // The catalog is choose-by, not call-by: names and one line each, no schemas.
    const catalog = await dispatchTool("FindMcpTool", {}, context);
    assert.match(catalog.text, /## stub \(2\)/);
    assert.match(catalog.text, /Says it back\./);
    assert.doesNotMatch(catalog.text, /inputSchema|properties/i, "schemas are a second call");

    // Searching, and then the one tool in full — which is what you need to call it.
    assert.match((await dispatchTool("FindMcpTool", { pattern: "back" }, context)).text, /echo/);
    assert.doesNotMatch((await dispatchTool("FindMcpTool", { pattern: "back" }, context)).text, /boom/);
    const detail = await dispatchTool("FindMcpTool", { tool: echo }, context);
    assert.match(detail.text, /input schema/);
    assert.match(detail.text, /"text"/);

    // Calling through the pair reaches the real server.
    const ran = await dispatchTool("UseMcpTool", { tool: echo, arguments: { text: "hi" } }, context);
    assert.equal(ran.text, "echo: hi");
    assert.ok((await dispatchTool("UseMcpTool", { tool: "stub__ghost" }, context)).isError);

    // The load-bearing one: a rule naming the inner tool is not escaped by wrapping it.
    const gate = new PolicyGate({
      // Its own throwaway log. Without a path the gate replays — and appends to — the
      // real ~/.agentbox/policy.jsonl, so tests would inherit each other's pending
      // approvals and write into the installation's own record of who allowed what.
      path: join(tempDir("agentbox-policy-"), "policy.jsonl"),
      limits: {
        budgetWindowHours: 24,
        wakesPerWindow: 30,
        wakeWindowMinutes: 10,
        approvalRequiredTools: [echo],
        approvalRequiredCommands: [],
      },
    });
    const held = await dispatchTool(
      "UseMcpTool",
      { tool: echo, arguments: { text: "sneaky" } },
      { ...context, policy: gate }
    );
    assert.ok(held.isError, "the inner tool is judged on its own name, not on the wrapper's");
    assert.equal(gate.pending().length, 1);
  } finally {
    manager.stop();
    cleanup();
  }
});

test("reload keeps an unchanged server, stops a removed one, and starts a new one — no restart (R36)", async () => {
  const { path, cleanup } = withStub();
  const log: string[] = [];
  const manager = new McpManager(
    [
      { name: "keep", command: process.execPath, args: [path] },
      { name: "drop", command: process.execPath, args: [path] },
    ],
    line => log.push(line)
  );
  try {
    await manager.ready();
    assert.deepEqual(manager.statuses().map(s => [s.name, s.running]), [["keep", true], ["drop", true]]);

    const applied = manager.reload([
      { name: "keep", command: process.execPath, args: [path] },
      { name: "fresh", command: process.execPath, args: [path] },
    ]);
    assert.deepEqual(applied, { started: ["fresh"], stopped: ["drop"], kept: ["keep"], changed: [{ name: "drop" }] });
    await manager.ready();
    assert.deepEqual(manager.statuses().map(s => [s.name, s.running]), [["keep", true], ["fresh", true]]);
    assert.ok(manager.tools().some(tool => tool.name.startsWith(`fresh${MCP_SEPARATOR}`)), "the new server's tools are in");
    assert.ok(!manager.tools().some(tool => tool.name.startsWith(`drop${MCP_SEPARATOR}`)), "the removed server's tools are gone");

    // A changed argument list is a different process: stopped and started under the same name.
    const changed = manager.reload([
      { name: "keep", command: process.execPath, args: [path, "--flag"] },
      { name: "fresh", command: process.execPath, args: [path] },
    ]);
    assert.deepEqual(changed, { started: ["keep"], stopped: ["keep"], kept: ["fresh"], changed: [{ name: "keep" }] });
    assert.match(log.join("\n"), /reloaded: 1 started \(fresh\), 1 stopped \(drop\), 1 kept/);
  } finally {
    manager.stop();
    cleanup();
  }
});

test("a box sees only the servers its bundles name, and a host-level server's tools are known as such (INV-439)", async () => {
  const { path, cleanup } = withStub();
  const manager = new McpManager([
    { name: "stub", command: process.execPath, args: [path] },
    { name: "local-kb", command: process.execPath, args: [path], host: true },
  ]);
  try {
    await manager.ready();
    assert.equal(manager.tools().length, 4);
    // No bundle names a server: everything, as before.
    assert.equal(manager.toolsFor(undefined).length, 4);
    assert.equal(manager.toolsFor([]).length, 4);
    // A box whose bundles name one server sees that server's tools only.
    assert.deepEqual(manager.toolsFor(["local-kb"]).map(tool => tool.name), [`local-kb${MCP_SEPARATOR}echo`, `local-kb${MCP_SEPARATOR}boom`]);
    assert.deepEqual(manager.toolsFor(["nope"]), [], "a name that matches nothing narrows to nothing, loudly");
    assert.equal(manager.isHostTool(`local-kb${MCP_SEPARATOR}echo`), true);
    assert.equal(manager.isHostTool(`stub${MCP_SEPARATOR}echo`), false);
    assert.equal(manager.isHostTool("bash"), false);
  } finally {
    manager.stop();
    cleanup();
  }
});

test("an MCP server's results keep an exchange out of memory unless the operator trusts it (INV-894)", () => {
  const manager = new McpManager([
    { name: "web", command: process.execPath },
    { name: "kb", command: process.execPath, pollutesMemory: false },
  ]);
  try {
    assert.equal(manager.pollutesMemory(`web${MCP_SEPARATOR}search`), true, "a server is somebody else's words by default");
    assert.equal(manager.pollutesMemory(`kb${MCP_SEPARATOR}lookup`), false);
    assert.equal(manager.pollutesMemory("bash"), false, "not an MCP tool: decided elsewhere");
    assert.equal(manager.pollutesMemory(`gone${MCP_SEPARATOR}x`), false);
  } finally {
    manager.stop();
  }
});

// ── the host sandbox (INV-1344) ───────────────────────────────────────────────────

import { HostSandbox } from "./host-sandbox.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("with host deps but no usable sandbox a server does not start bare: its status says why; `sandbox: \"off\"` is the written opt-out", async () => {
  const { path, cleanup } = withStub();
  const host = { sandbox: undefined, egress: Promise.resolve(undefined) };
  const manager = new McpManager([{ name: "bare", command: process.execPath, args: [path] }, { name: "opted", command: process.execPath, args: [path], sandbox: "off" as const }], () => {}, { host });
  try {
    await manager.ready();
    const status = manager.statuses();
    assert.match(status.find(entry => entry.name === "bare")?.detail ?? "", /would run bare/);
    assert.equal(status.find(entry => entry.name === "bare")?.toolCount, 0);
    assert.equal(status.find(entry => entry.name === "opted")?.toolCount, 2, "the opted-out server runs as before");
  } finally {
    manager.stop();
    cleanup();
  }
});

test("a stdio server gets the minimal environment and its own env block, which may name a variable of the server's — not the server's keys (INV-2404)", async () => {
  const { path, cleanup } = withStub();
  const environment = { PATH: process.env.PATH, HOME: tmpdir(), LANG: "en_US.UTF-8", FAKE_MODEL_KEY: "sk-fake-model-key", AGENTBOX_UI_TOKEN: "fake-ui-token", SSH_AUTH_SOCK: "/tmp/fake-agent.sock", FAKE_GITHUB_TOKEN: "ghp-fake-named" };
  const host = { sandbox: undefined, egress: Promise.resolve(undefined), environment };
  const manager = new McpManager([{ name: "envy", command: process.execPath, args: [path], sandbox: "off" as const, env: { GRANTED: "literal", GITHUB_TOKEN: "${FAKE_GITHUB_TOKEN}" } }], () => {}, { host });
  try {
    await manager.ready();
    const seen = async (name: string) => JSON.stringify(await manager.call("envy__echo", { text: `$${name}` })).match(/echo: ([^"\\]*)/)?.[1];
    for (const name of ["FAKE_MODEL_KEY", "AGENTBOX_UI_TOKEN", "SSH_AUTH_SOCK", "FAKE_GITHUB_TOKEN"]) assert.equal(await seen(name), "absent", `${name} is not inherited`);
    assert.equal(await seen("LANG"), "en_US.UTF-8", "the locale is");
    assert.equal(await seen("GRANTED"), "literal", "the env block is the server's");
    assert.equal(await seen("GITHUB_TOKEN"), "ghp-fake-named", "and names a variable of the server's on purpose");
  } finally {
    manager.stop();
    cleanup();
  }
});

test("a pasted stdio connector's env and secret args reach the server from the Vault at start, never from the saved record (INV-2806)", async () => {
  const { path, cleanup } = withStub();
  const held = new Map([["mcp_org_tool_API_KEY_1", "vault-api-key"], ["mcp_org_tool_ARG_1", "vault-arg"]]);
  const record = {
    id: "c1", name: "tool", kind: "mcp" as const, source: "wizard-json" as const, scope: "installation" as const, transport: "stdio" as const,
    command: process.execPath, args: [path, "--token=${TOOL_ARG_TOKEN}"], env: { API_KEY: "${API_KEY}", MODE: "fast" },
    secretRefs: { API_KEY: "mcp_org_tool_API_KEY_1", TOOL_ARG_TOKEN: "mcp_org_tool_ARG_1" }, hostStdioConfirmed: true,
    secretIds: ["mcp_org_tool_API_KEY_1", "mcp_org_tool_ARG_1"], discoveredTools: [], enabled: true, backgroundSync: false, status: "connected" as const, createdAt: "", updatedAt: "",
  };
  const [config] = customConnectorsToMcpConfigs([record], { heldValues: () => held });
  assert.deepEqual(config?.args, [path, "--token=vault-arg"]);
  assert.equal(JSON.stringify(record).includes("vault-api-key"), false, "the record holds names, not values");
  const manager = new McpManager([config!]);
  try {
    await manager.ready();
    const seen = async (name: string) => JSON.stringify(await manager.call("tool__echo", { text: `$${name}` })).match(/echo: ([^"\\]*)/)?.[1];
    assert.equal(await seen("API_KEY"), "vault-api-key");
    assert.equal(await seen("MODE"), "fast");
    // Without the Admin's confirmation that it starts on this computer, nothing starts.
    assert.deepEqual(customConnectorsToMcpConfigs([{ ...record, hostStdioConfirmed: undefined }], { heldValues: () => held }), []);
  } finally {
    manager.stop();
    cleanup();
  }
});

const liveSandbox = new HostSandbox();

test("a stdio server starts and answers under the live sandbox", { skip: liveSandbox.unavailableReason() }, async () => {
  const { path, cleanup } = withStub();
  const manager = new McpManager([{ name: "stub", command: process.execPath, args: [path] }], () => {}, { host: { sandbox: liveSandbox, egress: Promise.resolve(undefined) } });
  try {
    await manager.ready();
    assert.equal(manager.statuses()[0]?.toolCount, 2, manager.statuses()[0]?.detail ?? "");
    const result = await manager.call("stub__echo", { text: "hi" });
    assert.match(JSON.stringify(result), /echo: hi/);
  } finally {
    manager.stop();
    cleanup();
  }
});

test("a server stopped while its start was still being prepared is never started", async () => {
  // A stop used to find no process yet and do nothing; the start then went on and nothing ever stopped what it started (INV-2626).
  const { path, cleanup } = withStub();
  const manager = new McpManager([{ name: "stub", command: process.execPath, args: [path] }]);
  try {
    manager.warm();
    manager.stop();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(manager.statuses()[0]?.running, false, "a process was started after the stop");
  } finally {
    manager.stop();
    cleanup();
  }
});
