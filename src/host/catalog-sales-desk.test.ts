/**
 * The sales team's morning brief, end to end on the real host (INV-2371).
 *
 * The brief's member is installed from its shipped template through the template import, the way a person adds the
 * team: the new agent's setup turn writes its skill and its routine, the routine arrives paused, a person turns it
 * on. Then the scheduler's own tick fires it at its weekday-morning window, a scripted model writes the brief, and the
 * host delivers it to the chat the routine names. With the CRM connector not connected, the import says the routine
 * waits for `mcp:crm`, the routine file names that connector and carries its one-line answer for the case, and the
 * host holds the routine instead of running it — so no empty brief and no invented customers reach the chat.
 */

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { catalogMembers } from "./catalog-install.ts";
import { McpManager } from "./mcp.ts";
import { Orchestrator } from "./orchestrator.ts";
import { SkillProvenance } from "./skill-provenance.ts";
import { parseSkillFile } from "./skills.ts";
import { notConnectedCue, routineNeeds, routinesWaiting } from "./template-needs.ts";
import { describeTemplate } from "./template.ts";
import { fakeModel } from "./testing/fake-model.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const SKILLS = "/home/box/work/skills";
const CHAT = "feishu:oc_sales_team";
const ROUTINE = "morning-sales-brief";
const BRIEF = "Sales brief 2026-11-30 (since Friday)\n\nMoved\n- Northwind - 40 seats: proposal -> negotiation, 48,000 CNY. Owner Lee.\n\nFollow-up drafts for the accounts above: ask Gen in this chat.";

function message(content: Anthropic.ContentBlock[], stopReason: Anthropic.Message["stop_reason"] = "end_turn"): Anthropic.Message {
  return { id: "msg_test", type: "message", role: "assistant", model: "test", content, stop_reason: stopReason, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } } as unknown as Anthropic.Message;
}
const text = (content: string) => ({ type: "text", text: content, citations: null }) as Anthropic.ContentBlock;
const write = (id: string, path: string, content: string) => ({ type: "tool_use", id, name: "write_file", input: { path, content } }) as Anthropic.ContentBlock;
const lastText = (params: Anthropic.MessageCreateParams) => { const last = params.messages.at(-1)?.content; return typeof last === "string" ? last : JSON.stringify(last ?? ""); };

/** A box that is a map of files; whatever else a turn asks of it answers blandly. */
function fakeBox(files: Map<string, string>): BoxClient {
  const under = (path: string) => {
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
    ensureDisplay: async () => ({ display: 1 }),
    exec: async () => ({ stdout: "", stderr: "", exit_code: 0 }),
    writeFile: async (path: string, content: string) => { files.set(path, content); return { path, bytes_written: content.length }; },
    readFile: async (path: string) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`${path} does not exist`);
      return { path, content, total_lines: content.split("\n").length, truncated: false };
    },
    listDir: async (path: string) => {
      const names = under(path);
      if (names.size === 0 && !files.has(path)) throw new Error(`${path} does not exist`);
      return { path, entries: [...names].map(([name, type]) => ({ name, type, size: 0 })) };
    },
    uploadFile: async (path: string, base64: string) => { files.set(path, Buffer.from(base64, "base64").toString("utf8")); return { path }; },
  };
  return new Proxy(box, { get: (target, property) => (property in target ? target[property as keyof typeof target] : async () => ({})) }) as unknown as BoxClient;
}

/** The sales-brief member, as the team template installs it. */
function salesBrief() {
  const members = catalogMembers("sales-desk");
  assert.ok(members !== undefined, "the sales team's members are found");
  const member = members.find(entry => entry.slug === "sales-brief");
  assert.ok(member !== undefined);
  return member;
}

/** A host over a fake box and a scripted model; `crm` says whether an MCP server answers for the CRM connector. */
function host(crm: boolean, script: (call: { index: number; params: Anthropic.MessageCreateParams }) => Anthropic.Message) {
  const root = tempDir("agentbox-sales-desk-");
  const previous = { home: process.env.AGENTBOX_HOME, key: process.env.ANTHROPIC_API_KEY };
  process.env.AGENTBOX_HOME = root;
  process.env.ANTHROPIC_API_KEY = "test-key"; // the fake model still needs a provider profile to exist
  const files = new Map<string, string>();
  const delivered: { chatKey: string; text: string }[] = [];
  const mcp = new McpManager([]);
  // What "connected" means to the host: a configured MCP server by the connector's name. Nothing is spawned.
  if (crm) mcp.statuses = () => [{ name: "crm", running: true, toolCount: 3, detail: "3 tools" }];
  const registry = new AgentRegistry(join(root, "agents"));
  const orchestrator = new Orchestrator({
    registry, client: fakeModel(script), useBox: true, boxClient: fakeBox(files),
    inbox: null, turns: null, skillProvenance: new SkillProvenance(join(root, "skill-provenance.jsonl")), hooks: null, claims: null, tasks: null, scopes: null, mcp,
    deliverToChat: async (chatKey, said) => { delivered.push({ chatKey, text: said }); return { delivered: true }; },
  });
  return {
    orchestrator, files, delivered,
    cleanup: () => {
      orchestrator.scheduler.stop();
      if (previous.home === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous.home;
      if (previous.key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = previous.key;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** The setup turn's writes: the skill as shipped, the routine with its blanks filled and still paused. */
function setupWrites() {
  const { template } = salesBrief();
  const skill = template.skills[0]!;
  const routine = template.routines[0]!.files["SKILL.md"]!.replace("{timezone}", "Asia/Shanghai").replace("{chat}", CHAT);
  return [write("t1", `${SKILLS}/${skill.slug}/SKILL.md`, skill.files["SKILL.md"]!), write("t2", `${SKILLS}/${ROUTINE}/SKILL.md`, routine)];
}

/** A person turns the routine on in Automations: the paused line goes. */
function turnOn(files: Map<string, string>) {
  const path = `${SKILLS}/${ROUTINE}/SKILL.md`;
  files.set(path, files.get(path)!.replace(/^paused: true\n/m, ""));
}

async function finished(orchestrator: Orchestrator) {
  for (let i = 0; i < 400 && orchestrator.scheduler.runs(ROUTINE)[0]?.outcome === "running"; i++) await new Promise(resolve => setTimeout(resolve, 5));
  await orchestrator.settle();
  return orchestrator.scheduler.runs(ROUTINE)[0];
}

test("the sales brief, installed from the team template and turned on, fires at its weekday-morning window and its brief is delivered to the chat the routine names", async () => {
  // Sunday evening in Shanghai, while the person adds the team; the run is Monday 08:30 there.
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-29T12:00:00Z") });
  const seen: string[] = [];
  let setupCue = "";
  const f = host(true, ({ index, params }) => {
    const said = lastText(params);
    if (JSON.stringify(params.messages.at(-1)).includes("Routine outcome recorded")) return message([text(BRIEF)]);
    if (said.includes("[scheduled]")) {
      seen.push(said);
      return message([{ type: "tool_use", id: "ro-1", name: "ReportRoutineOutcome", input: { outcome: "done", reason: "brief prepared" } } as never], "tool_use");
    }
    if (index === 0) { setupCue = said; return message(setupWrites(), "tool_use"); }
    return message([text("I am Shang. The morning brief is installed and paused; turn it on in Automations.")]);
  });
  try {
    assert.equal((await f.orchestrator.connectBox()).connected, true);
    const { template } = salesBrief();
    const imported = await f.orchestrator.importTemplate(template, { connected: ["browser", "mcp:crm"], log: () => {} });
    assert.equal(imported.agent.profile.name, "Shang");
    assert.deepEqual(imported.pending.connectors, [], "the CRM is connected here, so nothing waits");
    assert.deepEqual(imported.pending.fillIns.map(fillIn => fillIn.id).sort(), ["chat", "timezone"]);
    await imported.settled;
    assert.ok(setupCue !== "", "the new agent had a setup turn");

    mock.timers.setTime(Date.parse("2026-11-29T12:10:00Z")); // past the skill list's few-second cache, as on a real clock
    const routineFile = f.files.get(`${SKILLS}/${ROUTINE}/SKILL.md`);
    assert.ok(routineFile !== undefined, [...f.files.keys()].join(", "));
    const meta = parseSkillFile(routineFile).meta;
    assert.equal(meta.paused, "true", "it arrives paused");
    assert.equal(meta.deliver, CHAT);
    const listed = await f.orchestrator.scheduler.status();
    assert.equal(listed.find(entry => entry.slug === ROUTINE)?.paused, true, JSON.stringify(listed));

    turnOn(f.files);
    mock.timers.setTime(Date.parse("2026-11-30T00:29:00Z")); // 08:29 Monday in Shanghai: not yet
    await f.orchestrator.scheduler.tick();
    assert.equal(f.orchestrator.scheduler.runs(ROUTINE).length, 0, "a minute early, nothing fires");
    mock.timers.setTime(Date.parse("2026-11-30T00:30:00Z")); // 08:30 Monday in Shanghai
    await f.orchestrator.scheduler.tick();
    const run = await finished(f.orchestrator);
    assert.equal(run?.outcome, "done", `the run: ${JSON.stringify(run)}`);

    assert.equal(seen.length, 1, "the window started one real turn");
    assert.match(seen[0]!, /Morning sales brief/);
    assert.match(seen[0]!, new RegExp(`${SKILLS}/${ROUTINE}/SKILL\\.md`), "the turn is told which routine file to follow");
    assert.deepEqual(f.delivered, [{ chatKey: CHAT, text: BRIEF }], "the brief, as the model wrote it, reached the routine's chat and only that chat");
  } finally {
    mock.timers.reset();
    f.cleanup();
  }
});

test("with the CRM connector not connected, the import says the brief waits for mcp:crm, the routine carries its one-line answer, and the host holds it instead of sending a brief", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-29T12:00:00Z") });
  let setupCue = "";
  let routineTurns = 0;
  const f = host(false, ({ index, params }) => {
    const said = lastText(params);
    if (said.includes("[scheduled]")) { routineTurns += 1; return message([text("Sales brief: Acme, 1,000,000 CNY.")]); }
    if (index === 0) { setupCue = said; return message(setupWrites(), "tool_use"); }
    return message([text("I am Shang. The brief waits for the CRM connector.")]);
  });
  try {
    await f.orchestrator.connectBox();
    const { template } = salesBrief();
    assert.match(describeTemplate(template), /needs mcp:crm/);

    // The routine file names the connector it cannot run without, and what to answer when it is missing.
    const shipped = template.routines.find(routine => routine.slug === ROUTINE)!.files["SKILL.md"]!;
    assert.match(shipped, /^connectors: mcp:crm$/m);
    assert.deepEqual(routineNeeds(shipped), ["mcp:crm"]);
    assert.match(shipped, /one line/);
    assert.match(shipped, /No sales brief today: the CRM is not connected \(connector mcp:crm\)\. Connect it in Settings -> Connectors; the brief starts the morning after it is connected\./);
    assert.match(shipped, /never|do not write a brief/i);

    const imported = await f.orchestrator.importTemplate(template, { connected: ["browser"], log: () => {} });
    assert.deepEqual(imported.pending.connectors, ["mcp:crm"], "the import's pending list names the connector");
    assert.deepEqual(routinesWaiting(template, imported.pending.connectors), [{ routine: "Morning sales brief", connectors: ["mcp:crm"] }]);
    await imported.settled;
    assert.ok(setupCue.includes(notConnectedCue(template, ["mcp:crm"]).trim()), "the setup turn is told which routine waits, and for what");
    assert.match(setupCue, /"Morning sales brief" \(needs mcp:crm\)/);

    turnOn(f.files);
    mock.timers.setTime(Date.parse("2026-11-30T00:30:00Z"));
    await f.orchestrator.scheduler.tick();
    const run = await finished(f.orchestrator);
    assert.equal(run?.outcome, "skipped", `the run: ${JSON.stringify(run)}`);
    assert.match(run?.reason ?? "", /mcp:crm|crm/i, "the reason names the connector");
    assert.equal(f.orchestrator.scheduler.holds.holdOf(ROUTINE)?.code, "missing_credentials", "held until a person connects it and resumes");
    assert.ok(f.orchestrator.exceptions.list().some(entry => entry.subject === ROUTINE && entry.help?.kind === "credential" && !entry.resolvedAt));
    assert.equal(routineTurns, 0, "no turn ran, so no brief was written from nothing");
    assert.deepEqual(f.delivered, [], "and nothing reached the chat");
  } finally {
    mock.timers.reset();
    f.cleanup();
  }
});
