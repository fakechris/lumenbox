import { fixturePrompt } from "../testing/admission.ts";
/**
 * An agent that may build the team adds a team template itself (INV-2396).
 *
 * `CreateAgent from: "sales-desk"` on the real host: each member is installed through the template import, into the
 * creator's box and onto the team named after the template. So the brief's routine arrives, paused; with the CRM
 * connector missing the member's first turn is told which routine waits; a member holds no tool its creator lacks;
 * and asking twice makes nobody twice.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { CATALOG_CREWS, TEAM_TOOLS, catalogMenu, expertNamed, intersectTools } from "./catalog.ts";
import { catalogMembers, createFromCatalog } from "./catalog-install.ts";
import { McpManager } from "./mcp.ts";
import { Orchestrator } from "./orchestrator.ts";
import { SkillProvenance } from "./skill-provenance.ts";
import { parseSkillFile } from "./skills.ts";
import { TOOL_TIERS, recipeDirFor } from "./template.ts";
import { fakeModel } from "./testing/fake-model.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const SKILLS = "/home/box/work/skills";
const ROUTINE = "morning-sales-brief";
/** A tool the brief's template asks for and this creator does not hold. */
const WITHHELD = "WebFetch";

function message(content: Anthropic.ContentBlock[], stopReason: Anthropic.Message["stop_reason"] = "end_turn"): Anthropic.Message {
  return { id: "msg_test", type: "message", role: "assistant", model: "test", content, stop_reason: stopReason, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } } as unknown as Anthropic.Message;
}
const text = (content: string) => ({ type: "text", text: content, citations: null }) as Anthropic.ContentBlock;
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input }) as Anthropic.ContentBlock;
const last = (params: Anthropic.MessageCreateParams) => params.messages.at(-1)?.content;
const lastText = (params: Anthropic.MessageCreateParams) => { const content = last(params); return typeof content === "string" ? content : JSON.stringify(content ?? ""); };
const answersTool = (params: Anthropic.MessageCreateParams) => { const content = last(params); return Array.isArray(content) && content.some(block => block.type === "tool_result"); };

/** A box that is a map of files; whatever else a turn asks of it answers blandly. */
function fakeBox(files: Map<string, string>): BoxClient {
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
      const names = new Map<string, string>();
      for (const key of files.keys()) {
        if (!key.startsWith(`${path}/`)) continue;
        const rest = key.slice(path.length + 1);
        names.set(rest.split("/")[0]!, rest.includes("/") ? "directory" : "file");
      }
      if (names.size === 0 && !files.has(path)) throw new Error(`${path} does not exist`);
      return { path, entries: [...names].map(([name, type]) => ({ name, type, size: 0 })) };
    },
  };
  return new Proxy(box, { get: (target, property) => (property in target ? target[property as keyof typeof target] : async () => ({})) }) as unknown as BoxClient;
}

/** What the brief's setup turn writes: its skill as shipped, its routine with the blanks filled and still paused. */
function briefWrites() {
  const { template } = catalogMembers("sales-desk")!.find(member => member.slug === "sales-brief")!;
  const skill = template.skills[0]!;
  const routine = template.routines[0]!.files["SKILL.md"]!.replace("{timezone}", "Asia/Shanghai").replace("{chat}", "feishu:oc_sales_team");
  return [use("w1", "write_file", { path: `${SKILLS}/${skill.slug}/SKILL.md`, content: skill.files["SKILL.md"]! }), use("w2", "write_file", { path: `${SKILLS}/${ROUTINE}/SKILL.md`, content: routine })];
}

/** A host over a fake box and a scripted model: the builder asks for the sales team each time a person speaks to it. */
function host() {
  const root = tempDir("agentbox-create-team-");
  const previous = { home: process.env.AGENTBOX_HOME, key: process.env.ANTHROPIC_API_KEY };
  process.env.AGENTBOX_HOME = root;
  process.env.ANTHROPIC_API_KEY = "test-key"; // the fake model still needs a provider profile to exist
  const files = new Map<string, string>();
  const cues: string[] = [];
  const answers: string[] = [];
  const wrote = new Set<string>();
  const registry = new AgentRegistry(join(root, "agents"));
  const orchestrator = new Orchestrator({
    registry, useBox: true, boxClient: fakeBox(files),
    client: fakeModel(({ params }) => {
      const said = lastText(params);
      const whole = JSON.stringify(params.messages);
      if (whole.includes("[template setup]")) {
        if (!answersTool(params)) cues.push(said);
        // The brief's member writes its files once, then says so; the other member only introduces itself.
        if (whole.includes("/shang/recipe.md") && !wrote.has("shang")) { wrote.add("shang"); return message(briefWrites(), "tool_use"); }
        return message([text("Installed. My routines are paused.")]);
      }
      if (answersTool(params)) { answers.push(said); return message([text("Done.")]); }
      return message([use(`c${answers.length}`, "CreateAgent", { from: "sales-desk" })], "tool_use");
    }),
    inbox: null, turns: null, skillProvenance: new SkillProvenance(join(root, "skill-provenance.jsonl")), hooks: null, claims: null, tasks: null, scopes: null, mcp: new McpManager([]),
  });
  return {
    root, orchestrator, registry, files, cues, answers,
    /** Until the host is quiet and every member's setup turn has ended. */
    quiet: async (setups: number) => {
      for (let i = 0; i < 600 && cues.length < setups; i++) await new Promise(resolve => setTimeout(resolve, 5));
      for (let i = 0; i < 5; i++) { await orchestrator.settle(); await new Promise(resolve => setTimeout(resolve, 5)); }
    },
    cleanup: () => {
      orchestrator.scheduler.stop();
      if (previous.home === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous.home;
      if (previous.key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = previous.key;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("CreateAgent from a team template installs every member through the template import: on the team, routine paused, the waiting routine named, no tool the creator lacks, nobody twice", async () => {
  const f = host();
  try {
    assert.equal((await f.orchestrator.connectBox()).connected, true);
    const held = TEAM_TOOLS.filter(name => name !== WITHHELD);
    assert.ok(TOOL_TIERS.web.includes(WITHHELD), "the brief's template asks for the withheld tool");
    const builder = f.registry.create({ name: "Builder", description: "builds the team", tools: [...held] });

    await f.orchestrator.prompt(builder.id, "Build the sales team.", { userId: "u-person" }, fixturePrompt({ userId: "u-person" }, {}));
    await f.quiet(2);

    const inBox = f.registry.agentsIn(f.registry.boxOf(builder.id).id);
    const shang = inBox.find(agent => agent.profile.name === "Shang");
    const gen = inBox.find(agent => agent.profile.name === "Gen");
    assert.ok(shang !== undefined && gen !== undefined, `both members exist beside their creator: ${inBox.map(agent => agent.profile.name).join(", ")}; tool results: ${f.answers.join("\n")}`);
    for (const member of [shang, gen]) {
      assert.deepEqual(member.profile.tags, ["sales-desk"], `${member.profile.name} is on the team named after the template`);
      assert.equal(member.profile.ownerUserId, "u-person", "the person the creator was working for owns it");
      for (const tool of member.profile.tools ?? []) assert.ok(held.includes(tool), `${member.profile.name} holds ${tool}, which its creator does not`);
    }
    assert.equal(shang.profile.importedFrom?.id, "catalog:sales-brief");
    assert.equal(gen.profile.importedFrom?.id, "catalog:sales-follow-up");
    assert.deepEqual(shang.profile.tools, [...intersectTools(TOOL_TIERS.web, held)], "what the template asks, cut to what the creator holds");
    assert.ok(!shang.profile.tools?.includes(WITHHELD));

    // The routine came with the member, and it is off until a person turns it on.
    const routine = f.files.get(`${SKILLS}/${ROUTINE}/SKILL.md`);
    assert.ok(routine !== undefined, `the routine file was written: ${[...f.files.keys()].join(", ")}`);
    assert.equal(parseSkillFile(routine).meta.paused, "true", "it arrives paused");

    // No CRM here: the member's first turn is told which routine waits, and for what.
    const cue = f.cues.find(entry => entry.includes("/shang/recipe.md"));
    assert.ok(cue !== undefined, "the brief's member had a setup turn");
    assert.match(cue, /"Morning sales brief" \(needs mcp:crm\)/);

    assert.equal(f.answers.length, 1);
    assert.match(f.answers[0]!, /Shang/);
    assert.match(f.answers[0]!, /Gen/);
    assert.match(f.answers[0]!, /sales-desk/);
    assert.match(f.answers[0]!, /Morning sales brief/, "the creator is told what waits, so it can tell the person");
    assert.doesNotMatch(f.answers[0]!, /is_error":true/);

    // Asked again: nobody is made twice, and the answer names who is already there.
    const before = f.registry.list().length;
    await f.orchestrator.prompt(builder.id, "Build the sales team again.", { userId: "u-person" }, fixturePrompt({ userId: "u-person" }, {}));
    await f.quiet(2);
    assert.equal(f.registry.list().length, before, "nothing was created the second time");
    assert.equal(f.answers.length, 2);
    assert.match(f.answers[1]!, /already/i);
    assert.match(f.answers[1]!, /Shang/);
    assert.match(f.answers[1]!, /Gen/);
    assert.equal(f.cues.length, 2, "and no member was set up a second time");
  } finally {
    f.cleanup();
  }
});

test("CreateAgent rejects a later team recipe conflict without leaving a partial team", async () => {
  const f = host();
  try {
    assert.equal((await f.orchestrator.connectBox()).connected, true);
    const creator = f.registry.create({ name: "Builder", tools: [...TEAM_TOOLS] });
    await f.orchestrator.settle();
    await new Promise(resolve => setTimeout(resolve, 0));
    const members = catalogMembers("sales-desk")!;
    const box = f.registry.boxOf(creator.id);
    const conflictDir = recipeDirFor(members[1]!.template.profile.name, box);
    f.files.set(`${conflictDir}/recipe.json`, "team sentinel bytes");
    const beforeFiles = [...f.files];
    const beforeAgents = f.registry.list().map(agent => agent.id);
    const learningsDir = join(f.root, "learnings");
    const result = await createFromCatalog({
      from: "sales-desk", name: "", tags: [], creator, registry: f.registry, greet: () => undefined,
      createBesideBatch: requests => f.orchestrator.importTemplateBatch(requests.map(({ template, options }) => ({
        template,
        options: { ...options, boxId: box.id, connected: [], creatorTools: creator.profile.tools, learningsDir, log: () => undefined },
      }))),
    });
    assert.equal(result.isError, true);
    assert.match(result.text, /Nothing was created or changed/);
    assert.deepEqual(f.registry.list().map(agent => agent.id), beforeAgents);
    assert.deepEqual([...f.files], beforeFiles);
    assert.equal(f.files.get(`${conflictDir}/recipe.json`), "team sentinel bytes");
    assert.equal(existsSync(learningsDir), false);
  } finally { f.cleanup(); }
});

test("a turn with no template import says a team template cannot be installed from it, and creates nobody", async () => {
  const root = tempDir("agentbox-create-team-");
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const creator = registry.create({ name: "Builder", description: "builds the team" });
    const result = await createFromCatalog({ from: "sales-desk", name: "", tags: [], creator, registry, greet: () => assert.fail("nobody to greet") });
    assert.equal(result.isError, true);
    assert.match(result.text, /sales-desk/);
    assert.equal(registry.list().length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a built-in agent and a team of built-in agents are still made from their personas", async t => {
  const root = tempDir("agentbox-create-team-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  t.after(() => { if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous; });
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const creator = registry.create({ name: "Builder", description: "builds the team", tools: ["bash", "CreateAgent"], tags: ["home"] });
    const greeted: string[] = [];
    const installed: string[][] = [];
    const one = await createFromCatalog({ from: "lin", name: "Lena", tags: [], creator, registry, greet: id => greeted.push(id), provision: async names => installed.push(names) });
    assert.deepEqual(installed, [expertNamed("lin")!.skills]);
    assert.equal(one.isError, undefined, one.text);
    const lena = registry.list().find(agent => agent.profile.name === "Lena");
    assert.ok(lena !== undefined);
    assert.deepEqual(lena.profile.tools, [...intersectTools(expertNamed("lin")!.tools, ["bash", "CreateAgent"])]);
    assert.deepEqual(lena.profile.tags, ["home"], "one agent joins its creator's teams");
    assert.deepEqual(greeted, [lena.id]);
    assert.match((await createFromCatalog({ from: "lin", name: "Lena", tags: [], creator, registry, greet: () => {} })).text, /already on the roster \(Lena\)/);
    assert.match((await createFromCatalog({ from: "no-such", name: "", tags: [], creator, registry, greet: () => {} })).text, /No catalog entry named no-such/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the menu and the team designer's persona both say the agent makes a team template itself, once the person agrees", () => {
  const menu = catalogMenu();
  const persona = expertNamed("designer")!.description;
  assert.ok(expertNamed("designer")!.tools.includes("CreateAgent"));
  for (const crew of CATALOG_CREWS.filter(entry => entry.members.some(member => expertNamed(member) === undefined))) {
    assert.match(menu, new RegExp(`\\b${crew.slug} \\(`), `${crew.slug} is on the menu`);
    assert.ok(persona.includes(crew.slug), `the persona names ${crew.slug}`);
  }
  assert.match(menu, /after the user agrees/);
  assert.doesNotMatch(menu, /adds themselves|From a template|do not pass it as from/);
  assert.match(persona, /人同意后按模板把整支团队建出来/);
  assert.doesNotMatch(persona, /从模板新建|点加号/);
});
