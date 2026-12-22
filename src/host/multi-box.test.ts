import { fixturePrompt } from "../testing/admission.ts";
/**
 * Two boxes through the orchestrator (docs/30 §4 Stage A): an agent's write lands in its own
 * box, its prompt lists its own box's skills, a scheduled skill on the attached box runs as an
 * agent of that box, and the memory mirror follows the agent.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import { BoxRetryLater, type BoxClient } from "../box/client.ts";
import { attachedBox } from "../box/boxes.ts";
import { BOXD_PROTOCOL } from "../protocol/index.ts";
import { Orchestrator } from "./orchestrator.ts";
import { SkillProvenance } from "./skill-provenance.ts";
import { fakeModel } from "./testing/fake-model.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

function message(content: Anthropic.ContentBlock[], stopReason: Anthropic.Message["stop_reason"] = "end_turn"): Anthropic.Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5",
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as Anthropic.Message;
}
const toolUse = (id: string, name: string, input: Record<string, unknown>): Anthropic.ContentBlock => ({ type: "tool_use", id, name, input }) as Anthropic.ContentBlock;
const text = (content: string): Anthropic.ContentBlock => ({ type: "text", text: content, citations: null }) as Anthropic.ContentBlock;

/** A box that is a map of files and remembers which desktops it was asked for. */
function fakeBox(files: Map<string, string>, displays: number[]): BoxClient {
  const entriesUnder = (path: string) => {
    const names = new Map<string, string>();
    for (const key of files.keys()) {
      if (!key.startsWith(`${path}/`)) continue;
      const rest = key.slice(path.length + 1);
      names.set(rest.split("/")[0]!, rest.includes("/") ? "directory" : "file");
    }
    return names;
  };
  const box = {
    health: async () => ({ ok: true, resolution: undefined }),
    ensureDisplay: async (index: number) => {
      displays.push(index);
      return { display: index };
    },
    exec: async () => ({ stdout: "", stderr: "", exit_code: 0 }),
    writeFile: async (path: string, content: string) => {
      files.set(path, content);
      return { path, bytes_written: content.length };
    },
    readFile: async (path: string) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`${path} does not exist`);
      return { path, content, total_lines: content.split("\n").length, truncated: false };
    },
    listDir: async (path: string) => {
      const names = entriesUnder(path);
      if (names.size === 0) throw new Error(`${path} does not exist`);
      return { path, entries: [...names].map(([name, type]) => ({ name, type, size: 0 })) };
    },
    uploadFile: async (path: string, base64: string) => {
      files.set(path, Buffer.from(base64, "base64").toString("utf8"));
      return { path };
    },
  };
  return new Proxy(box, {
    get: (target, property) => (property in target ? target[property as keyof typeof target] : async () => ({})),
  }) as unknown as BoxClient;
}

test("two boxes: files, skills, desktops and memory follow the agent's box; a schedule runs where its file is", async () => {
  const root = tempDir("agentbox-multibox-");
  process.env.AGENTBOX_HOME = root;
  process.env.ANTHROPIC_API_KEY = "test-key";
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const tokenFile = join(root, "grok.token");
    writeFileSync(tokenFile, "t\n");
    const grok = registry.attachBox(attachedBox({ name: "grok", baseUrl: "http://127.0.0.1:1", tokenFile, displayFloor: 10 }));
    const ada = registry.create({ name: "Ada" });
    const vera = registry.create({ name: "Vera", boxId: grok.id });

    const ownFiles = new Map<string, string>([["/home/box/work/skills/own-only/SKILL.md", "---\nname: Own only\ndescription: on the own box\n---\nbody\n"]]);
    const grokFiles = new Map<string, string>([
      ["/home/box/work/skills/grok-only/SKILL.md", "---\nname: Grok only\ndescription: on the grok box\n---\nbody\n"],
      ["/home/box/work/skills/digest/SKILL.md", "---\nname: Digest\ndescription: d\nagent: Vera\nschedule: \"@every 1m\"\n---\nbody\n"],
    ]);
    const ownDisplays: number[] = [];
    const grokDisplays: number[] = [];
    let grokHealthy = true;
    const seenSkills: string[] = [];
    const events: string[] = [];

    const client = fakeModel(({ params }) => {
      // A fresh turn (the person's text is the last message) gets the tool calls; the round
      // after the tool results ends it. Per turn, not per client, because there are two turns.
      const last = params.messages[params.messages.length - 1];
      if (last?.role === "user" && typeof last.content === "string") {
        const system = typeof params.system === "string" ? params.system : (params.system ?? []).map(block => ("text" in block ? block.text : "")).join("\n");
        seenSkills.push(system);
        return message([toolUse("t1", "write_file", { path: "/home/box/work/note.md", content: "hello from my own box" }), toolUse("t2", "RememberFact", { fact: "The transcripts live under ~/work/out on this machine." })], "tool_use");
      }
      return message([text("done")]);
    });
    const orchestrator = new Orchestrator({
      registry,
      client,
      useBox: true,
      boxClient: fakeBox(ownFiles, ownDisplays),
      boxClientFor: entry => {
        if (entry.id !== grok.id) return undefined;
        if (!grokHealthy) return undefined;
        const box = fakeBox(grokFiles, grokDisplays);
        return new Proxy(box, {
          get: (target, property) =>
            property === "health"
              ? async () => {
                  if (!grokHealthy) throw new Error("connection refused");
                  return { ok: true, resolution: undefined };
                }
              : target[property as keyof typeof target],
        }) as unknown as BoxClient;
      },
      inbox: null,
      turns: null,
      skillProvenance: new SkillProvenance(join(root, "prov.jsonl")),
      hooks: null,
      claims: null,
      tasks: null,
      scopes: null,
      mcp: null,
      onBusEvent: event => events.push(JSON.stringify(event).slice(0, 300)),
      onTurnEvent: event => events.push(JSON.stringify(event).slice(0, 300)),
    });
    assert.equal((await orchestrator.connectBox()).connected, true);
    assert.deepEqual(orchestrator.boxStatus().map(status => [status.name, status.connected, status.agents]), [[registry.box.name, true, 1], ["grok", true, 1]]);

    // Vera's turn: her write and her memory land on grok; her prompt lists grok's skills only.
    await orchestrator.prompt(vera.id, "hi", undefined, fixturePrompt(undefined, {}));
    assert.equal(grokFiles.get("/home/box/work/note.md"), "hello from my own box", `grok: ${[...grokFiles.keys()].join(",")} own: ${[...ownFiles.keys()].join(",")} events: ${events.join(" | ")}`);
    assert.equal(ownFiles.has("/home/box/work/note.md"), false, "nothing crossed to the own box");
    assert.deepEqual(grokDisplays, [], "file-only turns must not start a desktop");
    assert.deepEqual(ownDisplays, []);
    assert.match(seenSkills[0]!, /Grok only/);
    assert.doesNotMatch(seenSkills[0]!, /Own only/);
    assert.equal([...grokFiles.keys()].some(key => key.startsWith(`/home/box/work/memory/${vera.id}/`)), true, "the mirror followed her");
    assert.equal([...ownFiles.keys()].some(key => key.startsWith(`/home/box/work/memory/${vera.id}/`)), false);

    // Ada's turn is on the own box, with the own box's skills and desktop 1.
    await orchestrator.prompt(ada.id, "hi", undefined, fixturePrompt(undefined, {}));
    assert.equal(ownFiles.get("/home/box/work/note.md"), "hello from my own box");
    assert.deepEqual(ownDisplays, [], "file-only turns must not start a desktop");
    assert.match(seenSkills[1]!, /Own only/);
    assert.doesNotMatch(seenSkills[1]!, /Grok only/);

    // Explicit demand is scoped to that agent and concurrent opens share one startup.
    const opened = await Promise.all(Array.from({ length: 20 }, () => orchestrator.ensureAgentDesktop(vera.id)));
    assert.deepEqual(opened, Array(20).fill(10));
    assert.deepEqual(grokDisplays, [10]);
    assert.deepEqual(ownDisplays, []);
    assert.equal(await orchestrator.ensureAgentDesktop(ada.id), 1);
    assert.deepEqual(ownDisplays, [1]);

    // A start that failed moments ago, inside the box's pause: said as a wait with its end, not as a failure (INV-2966).
    const own = orchestrator.boxClient(ada.id) as unknown as { ensureDisplay: unknown };
    const working = own.ensureDisplay;
    own.ensureDisplay = async () => { throw new BoxRetryLater("/displays/ensure: Desktop 1 did not start (exited 47); it is tried again in 21 s.", 429, 20_400); };
    const failures = events.filter(event => event.includes("could not start desktop")).length;
    assert.deepEqual(await orchestrator.startAgentDesktop(ada.id), { coolingMs: 20_400, detail: "/displays/ensure: Desktop 1 did not start (exited 47); it is tried again in 21 s." });
    assert.equal(await orchestrator.ensureAgentDesktop(ada.id), undefined, "callers that only ask whether there is a desktop still hear no");
    assert.equal(events.filter(event => event.includes("could not start desktop")).length, failures, "a wait is not reported as a failed turn");
    own.ensureDisplay = working;

    // The scheduler sees both boxes' skills and sends grok's to an agent of grok.
    const scheduled = await orchestrator.scheduler.status();
    const digest = scheduled.find(entry => entry.slug === "digest");
    assert.ok(digest !== undefined, JSON.stringify(scheduled));
    const runs: string[] = [];
    const original = orchestrator.prompt.bind(orchestrator);
    (orchestrator as unknown as { prompt: typeof original }).prompt = async (agent: string, promptText: string, caller: { userId?: string } | undefined, options: Parameters<typeof original>[3]) => {
      runs.push(registry.resolve(agent).profile.name);
      return original(agent, promptText, caller, options);
    };
    const fired = await orchestrator.scheduler.runNow("digest");
    assert.ok(fired.ok, JSON.stringify(fired));
    await orchestrator.settle();
    assert.deepEqual(runs, ["Vera"], "the routine on grok ran as grok's agent, not as Ada");

    const key = orchestrator.scheduler.keyOf({ slug: "digest", boxId: grok.id });
    const until = Date.now() + 15000;
    while (orchestrator.scheduler.inFlight(key) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(!orchestrator.scheduler.inFlight(key), "the first run closed");
    const newcomer = registry.create({ name: "Alpha", boxId: grok.id });
    assert.equal(registry.agentsIn(grok.id)[0]?.id, newcomer.id, "the display order really changed");
    const next = await orchestrator.scheduler.runNow("digest");
    assert.ok(next.ok, JSON.stringify(next));
    await orchestrator.settle();
    assert.deepEqual(runs, ["Vera", "Vera"], "both dispatches reach the original runner");
    assert.equal((await orchestrator.scheduler.status()).find(entry => entry.slug === "digest")?.runnerId, vera.id);

    // Detaching with a resident is refused; the box stays reachable.
    assert.throws(() => orchestrator.detachBox("grok"), /live in grok/);
    assert.equal(orchestrator.boxClient(vera.id) !== undefined, true);

    // The watchdog: a box that stops answering is dropped and announced once, dialled again
    // each tick, and announced once more when it is back. The dial itself is logged once per reason.
    grokHealthy = false;
    const boxLines: string[] = [];
    const logError = console.error;
    console.error = (...args: unknown[]) => {
      const line = args.map(part => String(part)).join(" ");
      if (line.startsWith("[box] grok:")) boxLines.push(line);
      logError.apply(console, args);
    };
    try {
      const down = await orchestrator.checkAttachedBoxes();
      assert.equal(down[0]?.boxId, grok.id);
      assert.deepEqual(down.map(change => [change.name, change.connected]), [["grok", false]]);
      assert.equal(orchestrator.boxClient(vera.id), undefined, "its agents have no box while it is down");
      assert.deepEqual(await orchestrator.checkAttachedBoxes(), [], "still down: nothing new to say");
      assert.equal(boxLines.length, 1, `the same failure is not logged every tick:\n${boxLines.join("\n")}`);
    } finally {
      console.error = logError;
    }
    grokHealthy = true;
    const back = await orchestrator.checkAttachedBoxes();
    assert.equal(back[0]?.boxId, grok.id);
    assert.deepEqual(back.map(change => [change.name, change.connected]), [["grok", true]]);
    assert.equal(orchestrator.boxClient(vera.id) !== undefined, true);
  } finally {
    delete process.env.AGENTBOX_HOME;
    delete process.env.ANTHROPIC_API_KEY;
    rmSync(root, { recursive: true, force: true });
  }
});

test("a newer protocol still connects and its identity stays visible until a probe fails", async () => {
  const root = tempDir("agentbox-multibox-health-");
  const previousHome = process.env.AGENTBOX_HOME;
  const previousApiKey = process.env.ANTHROPIC_API_KEY;
  const previousBoxdUrl = process.env.AGENTBOX_BOXD_URL;
  const previousBoxToken = process.env.AGENTBOX_TOKEN;
  process.env.AGENTBOX_HOME = root;
  process.env.ANTHROPIC_API_KEY = "test-key";
  let healthStatus = 200;
  let healthProtocol = BOXD_PROTOCOL + 1;
  let healthBuild: { version: string; commit: string } = { version: "0.4.18", commit: "abcdef01" };
  const server = createServer((_request, response) => {
    response.statusCode = healthStatus;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: healthStatus === 200, protocol: healthProtocol, build: healthBuild }));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const tokenFile = join(root, "box.token");
    writeFileSync(tokenFile, "t\n");
    const registry = new AgentRegistry(join(root, "agents"));
    const box = attachedBox({ name: "legacy", baseUrl, tokenFile, displayFloor: 1 });
    const orchestrator = new Orchestrator({
      registry, client: fakeModel(() => message([text("unused")])),
      inbox: null, turns: null, steps: null, pendingWork: null, extensions: null,
      skillProvenance: null, hooks: null, claims: null, tasks: null, scopes: null, mcp: null,
    });

    process.env.AGENTBOX_BOXD_URL = baseUrl;
    process.env.AGENTBOX_TOKEN = "t";
    const primary = await orchestrator.connectBox();
    assert.equal(primary.connected, true);
    assert.equal(primary.identityChanged, true);
    const primaryStatus = () => orchestrator.boxStatus().find(entry => entry.id === registry.box.id);
    assert.equal(primaryStatus()?.identity?.protocol, BOXD_PROTOCOL + 1);
    assert.ok(orchestrator.boxClient(registry.box.id));

    const attached = await orchestrator.attachBox(box);
    assert.equal(attached.connected, true);
    assert.match(attached.detail, /box ready/);
    const status = () => orchestrator.boxStatus().find(entry => entry.id === box.id);
    assert.equal(status()?.connected, true);
    assert.equal(status()?.identity?.protocol, BOXD_PROTOCOL + 1);
    assert.deepEqual(status()?.identity?.build, { version: "0.4.18", commit: "abcdef01" });
    assert.ok(status()?.identity?.observedAt);

    healthProtocol = BOXD_PROTOCOL + 2;
    healthBuild = { version: "0.4.19", commit: "fedcba98" };
    assert.deepEqual(await orchestrator.checkAttachedBoxes(), [], "a newer protocol is not a disconnect");
    assert.equal(status()?.identity?.protocol, healthProtocol);
    assert.deepEqual(status()?.identity?.build, healthBuild);
    assert.deepEqual(await orchestrator.checkAttachedBoxes(), [], "a timestamp-only observation does not refresh again");

    const primaryChanged = await orchestrator.connectBox();
    assert.equal(primaryChanged.identityChanged, true);
    assert.equal(primaryStatus()?.identity?.protocol, healthProtocol);

    const moved = await orchestrator.updateBox(box.id, { endpoint: { baseUrl: "http://127.0.0.1:1", tokenFile: join(root, "missing.token") } });
    assert.equal(moved.connected, false);
    assert.equal(status()?.identity, undefined);

    const restored = await orchestrator.updateBox(box.id, { endpoint: { baseUrl, tokenFile } });
    assert.equal(restored.connected, true);
    assert.equal(status()?.identity?.protocol, healthProtocol);
    assert.deepEqual(status()?.identity?.build, healthBuild);

    healthStatus = 503;
    const stale = await orchestrator.checkAttachedBoxes();
    assert.equal(stale[0]?.connected, false);
    assert.equal(status()?.identity, undefined);

    healthStatus = 200;
    const reobserved = await orchestrator.checkAttachedBoxes();
    assert.equal(reobserved[0]?.connected, true);
    assert.ok(status()?.identity);

    healthStatus = 503;
    const primaryFailed = await orchestrator.connectBox();
    assert.equal(primaryFailed.connected, false);
    assert.equal(primaryFailed.identityChanged, true);
    assert.equal(primaryStatus()?.connected, false);
    assert.equal(primaryStatus()?.identity, undefined);
    // The own box failing to connect says nothing about an attached one: that is its own check's to find (INV-2838).
    assert.ok(status()?.identity);
    assert.equal((await orchestrator.checkAttachedBoxes())[0]?.connected, false);
    assert.equal(status()?.identity, undefined);

    healthStatus = 200;
    await orchestrator.reconnectBox(restored.box);
    orchestrator.revokeBox(box.id);
    assert.equal(status()?.identity, undefined);
    assert.equal(orchestrator.detachBox(box.id).id, box.id);
    assert.equal(status(), undefined);
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previousHome;
    if (previousApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previousApiKey;
    if (previousBoxdUrl === undefined) delete process.env.AGENTBOX_BOXD_URL;
    else process.env.AGENTBOX_BOXD_URL = previousBoxdUrl;
    if (previousBoxToken === undefined) delete process.env.AGENTBOX_TOKEN;
    else process.env.AGENTBOX_TOKEN = previousBoxToken;
    rmSync(root, { recursive: true, force: true });
  }
});

test("an attached box keeps its client and its generation while the own box is away; its generation follows the boxd that answers (INV-2838)", async () => {
  const root = tempDir("agentbox-multibox-generation-");
  const saved = { home: process.env.AGENTBOX_HOME, key: process.env.ANTHROPIC_API_KEY, url: process.env.AGENTBOX_BOXD_URL, token: process.env.AGENTBOX_TOKEN };
  process.env.AGENTBOX_HOME = root;
  process.env.ANTHROPIC_API_KEY = "test-key";
  let bootId: string | undefined = "boot-a", dials = 0;
  const server = createServer((_request, response) => {
    dials += 1;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: true, protocol: BOXD_PROTOCOL, ...(bootId !== undefined ? { boot_id: bootId } : {}) }));
  });
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const tokenFile = join(root, "box.token");
    writeFileSync(tokenFile, "t\n");
    const registry = new AgentRegistry(join(root, "agents"));
    const box = attachedBox({ name: "remote", baseUrl: `http://127.0.0.1:${address.port}`, tokenFile, displayFloor: 1 });
    const orchestrator = new Orchestrator({
      registry, client: fakeModel(() => message([text("unused")])),
      inbox: null, turns: null, steps: null, pendingWork: null, extensions: null,
      skillProvenance: null, hooks: null, claims: null, tasks: null, scopes: null, mcp: null,
    });
    process.env.AGENTBOX_BOXD_URL = "http://127.0.0.1:1"; // the installation's own box: nothing answers there
    process.env.AGENTBOX_TOKEN = "t";
    const generation = () => orchestrator.generations.current(box.id);

    assert.equal((await orchestrator.attachBox(box)).connected, true);
    const client = orchestrator.boxClientById(box.id), first = generation(), dialled = dials;
    assert.ok(client);
    for (let tick = 0; tick < 3; tick++) assert.equal((await orchestrator.connectBox()).connected, false, "the own box is away");
    assert.equal(orchestrator.boxClientById(box.id), client, "the healthy attached box was not dialled again");
    assert.deepEqual([generation(), dials], [first, dialled]);

    assert.equal((await orchestrator.reconnectBox(box)).connected, true);
    assert.notEqual(orchestrator.boxClientById(box.id), client, "a reconnect somebody asked for is a new client");
    assert.equal(generation(), first, "to the same boxd: the same generation");

    bootId = "boot-b"; // boxd restarted between two checks; the address never stopped answering
    assert.deepEqual(await orchestrator.checkAttachedBoxes(), []);
    assert.equal(generation(), first + 1, "another boxd answers: what the old one ran is gone");
    assert.deepEqual(await orchestrator.checkAttachedBoxes(), []);
    assert.equal(generation(), first + 1);

    bootId = undefined; // an image from before boot ids: every connect is a new generation, as it was
    await orchestrator.reconnectBox(box);
    await orchestrator.reconnectBox(box);
    assert.equal(generation(), first + 3);
    await orchestrator.checkAttachedBoxes();
    assert.equal(generation(), first + 3, "a check that it still answers is not a connect");
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    for (const [name, value] of [["AGENTBOX_HOME", saved.home], ["ANTHROPIC_API_KEY", saved.key], ["AGENTBOX_BOXD_URL", saved.url], ["AGENTBOX_TOKEN", saved.token]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

// ── a name means the teammate of that name, not the first agent anywhere (2026-09-08) ─────
//
// Two stale "OVP-Ops-Bot" profiles in the Docker box, one real one on the Grok VM. Bot Boss on
// the VM sent by name; the global lookup found a Docker one first and the tool refused the real
// teammate as "in a different box". Name resolution is scoped to the box the caller is in.

test("SendToAgent and Tasks resolve a name among teammates before anyone else", async () => {
  const root = tempDir("agentbox-multibox-names-");
  process.env.AGENTBOX_HOME = root;
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const tokenFile = join(root, "grok.token");
    writeFileSync(tokenFile, "t\n");
    const grok = registry.attachBox(attachedBox({ name: "grok", baseUrl: "http://127.0.0.1:1", tokenFile, displayFloor: 10 }));
    registry.create({ name: "OVP-Ops-Bot", description: "stale, docker box" });
    const boss = registry.create({ name: "Boss", boxId: grok.id });
    const real = registry.create({ name: "OVP-Ops-Bot", description: "real, grok box", boxId: grok.id });

    const { dispatchTool } = await import("./tools.ts");
    const { AgentBus } = await import("../agents/bus.ts");
    const { TaskStore } = await import("./tasks.ts");
    const woken: string[] = [];
    const bus = new TestBus(registry, async (agent, inbound) => {
      for (const m of inbound) woken.push(`${agent.id}:${m.text.slice(0, 12)}`);
    });
    const tasks = new TaskStore(join(root, "tasks.jsonl"));
    const context = { agent: boss, registry, bus, tasks, box: undefined } as unknown as Parameters<typeof dispatchTool>[2];

    const sent = await dispatchTool("SendToAgent", { target_id: "OVP-Ops-Bot", message: "first wake" }, context);
    assert.ok(!sent.isError, sent.text);
    await bus.idle();
    assert.deepEqual(woken, [`${real.id}:first wake`]);

    const created = await dispatchTool("Tasks", { action: "create", title: "healthcheck", assignee: "ovp-ops-bot" }, context);
    assert.ok(!created.isError, created.text);
    assert.equal(tasks.list()[0]?.assigneeId, real.id);
  } finally {
    delete process.env.AGENTBOX_HOME;
    rmSync(root, { recursive: true, force: true });
  }
});

test("agent tools resolve IDs only within the live visible team and never wake a refused target", async t => {
  const root = tempDir("team-boundary-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  t.after(() => { if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous; });
  const registry = new AgentRegistry(join(root, "agents"));
  const remote = registry.attachBox(attachedBox({ name: "second", baseUrl: "http://localhost:1", tokenFile: join(root, "unused"), displayFloor: 10 }));
  const actor = registry.create({ name: "Editor" }), local = registry.create({ name: "Reader" });
  const outside = registry.create({ name: "Remote", boxId: remote.id }), hidden = registry.create({name: "Hidden", hidden: true});
  const { dispatchTool } = await import("./tools.ts");
  const { TaskStore } = await import("./tasks.ts");
  const tasks = new TaskStore(join(root, "board.jsonl"));
  const woken: string[] = [];
  const bus = new TestBus(registry, async agent => { woken.push(agent.id); });
  const ctx = { agent: actor, registry, tasks, bus } as unknown as Parameters<typeof dispatchTool>[2];
  const card = tasks.create({ title: "Existing", requester: actor.id })!;
  const actions = [
    (id: string) => dispatchTool("ReadHistory", { agent: id, search: "topic" }, ctx),
    (id: string) => dispatchTool("Tasks", { action: "create", title: "Review", assignee: id }, ctx),
    (id: string) => dispatchTool("Tasks", { action: "create", title: "Review", reviewer: id }, ctx),
    (id: string) => dispatchTool("Tasks", { action: "update", id: card.id, assignee: id }, ctx),
    (id: string) => dispatchTool("UpdateAgent", { agent_id: id, title: "Revised" }, ctx),
    (id: string) => dispatchTool("SendToAgent", { target_id: id, message: "topic" }, ctx),
  ];
  for (const call of actions) {
    const absent = await call("absent");
    assert.ok(absent.isError);
    for (const id of [outside.id, hidden.id]) {
      const result = await call(id);
      assert.ok(result.isError, "expected a refusal");
      assert.equal(result.text.replaceAll(id, "absent"), absent.text);
    }
  }
  await bus.idle();
  assert.equal(woken.length, 0);
  assert.equal(tasks.list().length, 1);
  assert.equal(tasks.get(card.id)?.assigneeId, undefined);
  assert.notEqual(registry.get(outside.id).profile.title, "Revised");
  for (const call of actions) {
    const result = await call(local.id);
    assert.ok(!result.isError, result.text);
  }
  await bus.idle();
  assert.ok(woken.includes(local.id));
  assert.equal(registry.get(local.id).profile.title, "Revised");
});

test("team creation and updates record both IDs without profile contents", async t => {
  const root = tempDir("agent-audit-"), previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  t.after(() => { if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous; });
  const registry = new AgentRegistry(join(root, "agents")), agent = registry.create({ name: "Editor" });
  const { dispatchTool } = await import("./tools.ts");
  const bus = new TestBus(registry, async () => {});
  const ctx = { agent, registry, bus } as unknown as Parameters<typeof dispatchTool>[2];
  const result = await dispatchTool("CreateAgent", { name: "Reader", description: "private content" }, ctx);
  assert.ok(!result.isError, result.text);
  const target = registry.teammatesOf(agent.id)[0]!;
  await dispatchTool("UpdateAgent", { agent_id: target.id, title: "private title" }, ctx);
  await bus.idle();
  const bytes = readFileSync(join(root, "administration.jsonl"), "utf8");
  assert.doesNotMatch(bytes, /private/);
  const events = bytes.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(events.map(e => [e.act, e.phase, e.by, e.agentId, e.box]),
    ["agent.create", "agent.update"].flatMap(act => ["requested", "completed"].map(phase => [act, phase, agent.id, target.id, registry.box.id])));
  assert.equal(events[0].requestId, events[1].requestId);
});

test("Tasks hides another box's cards and cannot take, edit or link them by ID", async () => {
  const root = tempDir("task-team-");
  const registry = new AgentRegistry(join(root, "agents"));
  const remote = registry.attachBox(attachedBox({ name: "second", baseUrl: "http://localhost:1", tokenFile: join(root, "unused"), displayFloor: 10 }));
  const agent = registry.create({ name: "Editor" }), other = registry.create({ name: "Other", boxId: remote.id });
  const { dispatchTool } = await import("./tools.ts");
  const { TaskStore } = await import("./tasks.ts");
  const tasks = new TaskStore(join(root, "board.jsonl"));
  const card = tasks.create({ title: "Restricted", requester: other.id })!;
  const local = tasks.create({ title: "Local", requester: agent.id })!;
  const ctx = { agent, registry, tasks, bus: new TestBus(registry, async () => {}) } as unknown as Parameters<typeof dispatchTool>[2];
  const call = (input: Record<string, unknown>) => dispatchTool("Tasks", input, ctx);
  const result = await call({ action: "list" });
  assert.match(result.text, /Local/);
  assert.doesNotMatch(result.text, /Restricted/);
  for (const input of [
    { action: "take", id: card.id }, { action: "update", id: card.id, assignee: agent.id },
    { action: "create", title: "Child", parent: card.id }, { action: "update", id: local.id, blocked_by: [card.id] },
  ]) assert.ok((await call(input)).isError);
  assert.equal(tasks.list().length, 2);
  assert.equal(tasks.get(card.id)?.assigneeId, undefined);
});
