/**
 * The import loop through the orchestrator, which is where the claim has to hold: the host
 * creates the agent from the profile alone, the new bot writes its own skills and memories
 * in its first turn, and what the host says landed is what landed (docs/29 §5).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry, clampLine } from "../agents/registry.ts";
import { AGENT_NAME_MAX_LENGTH, normalizeAgentName } from "../agents/name.ts";
import { BoxError, type BoxClient } from "../box/client.ts";
import { Orchestrator, TemplateVersionConflict } from "./orchestrator.ts";
import { readLearnings } from "./learnings.ts";
import { boxLearningsDir } from "./site-learnings.ts";
import { parseSkillFile } from "./skills.ts";
import { SkillProvenance } from "./skill-provenance.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { type BotTemplate, TEMPLATE_CUE, TEMPLATE_FORMAT, generaliseRoutine, recipeDirFor } from "./template.ts";
import { reviewInputFor } from "./turn.ts";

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

const toolUse = (id: string, name: string, input: Record<string, unknown>): Anthropic.ContentBlock =>
  ({ type: "tool_use", id, name, input }) as Anthropic.ContentBlock;
const text = (content: string): Anthropic.ContentBlock => ({ type: "text", text: content, citations: null }) as Anthropic.ContentBlock;

/** A box that is a map of files. Everything else the turn might ask of it answers blandly. */
function fakeBox(files: Map<string, string>, writes?: string[], listDirError?: Error, execHook?: () => Promise<void>): BoxClient {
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
    ensureDisplay: async () => ({ display: 1 }),
    exec: async () => { await execHook?.(); return { stdout: "", stderr: "", exit_code: 0 }; },
    writeFile: async (path: string, content: string) => {
      writes?.push(path);
      files.set(path, content);
      return { path, bytes_written: content.length };
    },
    readFile: async (path: string) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`${path} does not exist`);
      return { path, content, total_lines: content.split("\n").length, truncated: false };
    },
    listDir: async (path: string) => {
      if (listDirError !== undefined) throw listDirError;
      const names = entriesUnder(path);
      if (names.size === 0 && !files.has(path)) throw new Error(`${path} does not exist`);
      return { path, entries: [...names].map(([name, type]) => ({ name, type, size: 0 })) };
    },
    uploadFile: async (path: string, base64: string) => {
      writes?.push(path);
      files.set(path, Buffer.from(base64, "base64").toString("utf8"));
      return { path };
    },
  };
  return new Proxy(box, {
    get: (target, property) => (property in target ? target[property as keyof typeof target] : async () => ({})),
  }) as unknown as BoxClient;
}

const ROUTINE = generaliseRoutine(
  "---\nname: Weekly digest\ndescription: Monday digest.\nschedule: \"0 9 * * 1\"\ndeliver: feishu:oc_abcdef123456\nagent: Ada\n---\nPost the week to feishu:oc_abcdef123456.\n",
  { self: "Ada" }
);

const TEMPLATE: BotTemplate = {
  format: TEMPLATE_FORMAT,
  profile: { name: "下载专家", title: "转写", description: "Turns videos into Chinese transcripts.", tools: "desk" },
  memory: [{ kind: "fact", text: "Transcripts are written to ~/work/out as markdown." }],
  skills: [{ slug: "transcribe", name: "音视频转写", description: "Transcribe a video.", files: { "SKILL.md": "---\nname: 音视频转写\ndescription: Transcribe a video.\n---\nFetch, transcribe, write to ~/work/out.\n" } }],
  routines: [{ slug: "weekly-digest", name: "Weekly digest", description: "Monday digest.", files: { "SKILL.md": ROUTINE.text }, fillIns: ROUTINE.fillIns }],
  connectors: ["feishu"],
  meta: { createdBy: "kin" },
};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "agentbox-tpl-import-"));
  process.env.AGENTBOX_HOME = root;
  // The suite runs without credentials; the fake model needs a provider profile to exist.
  process.env.ANTHROPIC_API_KEY = "test-key";
  const registry = new AgentRegistry(join(root, "agents"));
  const files = new Map<string, string>();
  return {
    root,
    registry,
    files,
    provenance: new SkillProvenance(join(root, "skill-provenance.jsonl")),
    cleanup: () => {
      delete process.env.AGENTBOX_HOME;
      delete process.env.ANTHROPIC_API_KEY;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("an imported bot installs its own recipe on its first turn, and the host reports what landed", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  try {
    let cue = "";
    let offered: string[] = [];
    const client = fakeModel(({ index, params }) => {
      if (index === 0) {
        const last = params.messages[params.messages.length - 1];
        cue = typeof last?.content === "string" ? last.content : "";
        offered = (params.tools ?? []).map(tool => (tool as { name: string }).name);
        return message(
          [
            // What the bot copies out of the recipe: the skill as given, the routine as given
            // but *without* paused (the bot forgot), and the memory.
            toolUse("t1", "write_file", { path: "/home/box/work/skills/transcribe/SKILL.md", content: TEMPLATE.skills[0]!.files["SKILL.md"] }),
            toolUse("t2", "write_file", { path: "/home/box/work/skills/weekly-digest/SKILL.md", content: ROUTINE.text.replace("agent: {self}", "agent: 下载专家") }),
            toolUse("t3", "RememberFact", { fact: "Transcripts are written to ~/work/out as markdown." }),
          ],
          "tool_use"
        );
      }
      return message([text("你好，我是下载专家。先问一句：周报要发到哪个飞书群？")]);
    });
    const orchestrator = new Orchestrator({
      registry,
      client,
      useBox: true,
      boxClient: fakeBox(files),
      inbox: null,
      turns: null,
      skillProvenance: provenance,
      hooks: null,
      claims: null,
      tasks: null,
      scopes: null,
      mcp: null,
    });
    assert.equal((await orchestrator.connectBox()).connected, true);

    const lines: string[] = [];
    const imported = await orchestrator.importTemplate(TEMPLATE, { caller: { userId: "chris" }, connected: ["browser"], log: line => lines.push(line) });
    assert.equal(imported.agent.profile.name, "下载专家");
    assert.equal(imported.agent.profile.title, "转写");
    assert.deepEqual(imported.agent.profile.tools?.slice(0, 2), ["bash", "Jobs"], "the tier became a tool list");
    assert.equal(imported.agent.profile.importedFrom?.name, "下载专家");
    assert.equal(imported.agent.profile.importedFrom?.createdBy, "kin");
    assert.deepEqual(imported.pending.connectors, ["feishu"]);
    assert.deepEqual(imported.pending.fillIns.map(fillIn => fillIn.id), ["feishu_chat", "timezone"]);

    const result = await imported.settled;
    assert.ok(result !== undefined, lines.join("\n"));

    // The recipe was placed for the bot, with its own name in place of {self}.
    const recipe = files.get("/home/box/work/templates/下载专家/recipe.md") ?? files.get(`/home/box/work/templates/${[...files.keys()].find(key => key.startsWith("/home/box/work/templates/"))?.split("/")[5]}/recipe.md`);
    assert.ok(recipe !== undefined, [...files.keys()].join(", "));
    assert.match(recipe, /agent: 下载专家/);
    assert.match(recipe, /deliver: \{feishu_chat\}/);

    // The cue told it what to do and where, and lands on the classifier's untrusted side.
    assert.ok(cue.startsWith(TEMPLATE_CUE), cue.slice(0, 80));
    assert.match(cue, /from the template "下载专家" by kin/);
    // The host fills the timezone, leaves the chat for the person to pick when the routine is
    // turned on, tells once that feishu is not connected, and asks at most one question.
    assert.match(cue, /Fill these placeholders yourself while installing: \{timezone\} = /);
    assert.match(cue, /Leave \{feishu_chat\} empty/);
    assert.match(cue, /Not connected here, and not yours to ask about: feishu/);
    assert.doesNotMatch(cue, /one at a time/);
    // The setup turn held files and memory and a way to ask, and nothing that reaches out.
    assert.ok(offered.includes("write_file") && offered.includes("RememberFact") && offered.includes("AskUser"), offered.join(","));
    // The cue is the host's text: the person who imported the template is there to be asked and owed the
    // hello, and the record does not say they typed it (INV-829).
    assert.ok(!offered.includes("NothingToSay"), "a setup turn is not one nobody is waiting on");
    const setup = (registry.readTranscript(imported.agent.id) as { role: string; text?: string; fromPerson?: true }[]).find(entry => entry.role === "user" && entry.text?.startsWith(TEMPLATE_CUE));
    assert.ok(setup !== undefined && setup.fromPerson === undefined, "the setup cue is not recorded as what the person said");
    for (const tool of ["bash", "SendToAgent", "Delegate", "browser_open", "WebFetch", "computer", "CreateAgent"]) {
      assert.ok(!offered.includes(tool), `${tool} was offered in a setup turn`);
    }
    const review = reviewInputFor({ agentName: "下载专家", inbound: [{ fromId: "user", fromName: "you", text: cue } as never], transcript: [], messages: [], tool: "bash", input: {}, why: "" });
    assert.deepEqual(review.trusted, []);
    assert.equal(review.untrusted[0], cue);

    // The bot's own writes are what landed — and the routine it wrote unpaused was paused by the
    // host on the way in, with the template named as its origin.
    const routine = parseSkillFile(files.get("/home/box/work/skills/weekly-digest/SKILL.md")!).meta;
    assert.equal(routine.paused, "true");
    assert.equal(routine.authored_by, `template:${imported.id}`);
    assert.equal(routine.agent, "下载专家");
    assert.equal(parseSkillFile(files.get("/home/box/work/skills/transcribe/SKILL.md")!).meta.paused, undefined);

    // Provenance is true, not forged: the host saw the new bot write the file.
    assert.equal(provenance.writerOf("weekly-digest")?.agentId, imported.agent.id);
    assert.equal(provenance.writerOf("weekly-digest")?.tool, "write_file");

    // The memory says where it came from and is about nobody.
    const [record] = registry.readMemoryRecords(imported.agent.id);
    assert.equal(record?.source, `template:${imported.id}`);
    assert.equal(record?.about, undefined);

    assert.equal(result.summary, "Added 下载专家: 1 skill, 1 memory, 1 routine (paused).");
    assert.deepEqual(result.unpaused, [], "stamped on write, so nothing was left to correct");
    const ledger = readFileSync(join(process.env.AGENTBOX_HOME!, "template-imports.jsonl"), "utf8");
    assert.match(ledger, /"summary":"Added 下载专家/);
  } finally {
    cleanup();
  }
});

test("a setup turn that installs only part of the recipe is reported as such, and a taken name is refused", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  try {
    const client = fakeModel(({ index }) =>
      index === 0
        ? message([toolUse("t1", "write_file", { path: "/home/box/work/skills/transcribe/SKILL.md", content: TEMPLATE.skills[0]!.files["SKILL.md"] })], "tool_use")
        : message([text("Hello.")])
    );
    const orchestrator = new Orchestrator({ registry, client, useBox: true, boxClient: fakeBox(files), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await orchestrator.connectBox();
    const imported = await orchestrator.importTemplate(TEMPLATE, { connected: [], log: () => undefined });
    const result = await imported.settled;
    assert.equal(result?.summary, "Added 下载专家, but not all of it: missing routines weekly-digest; 1 memory.");
    assert.deepEqual(result?.missing.routines, ["weekly-digest"]);

    await assert.rejects(orchestrator.importTemplate(TEMPLATE, { log: () => undefined }), /already exists here/);
    const renamed = await orchestrator.importTemplate(TEMPLATE, { name: "下载专家 2", log: () => undefined });
    assert.equal(renamed.agent.profile.name, "下载专家 2");
    await renamed.settled;
  } finally {
    cleanup();
  }
});

test("an import with a colliding recipe path is refused before identity creation or writes", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  try {
    const orchestrator = new Orchestrator({
      registry,
      client: fakeModel(() => message([text("ok")])),
      useBox: true,
      boxClient: fakeBox(files, writes),
      inbox: null,
      turns: null,
      skillProvenance: provenance,
      hooks: null,
      claims: null,
      tasks: null,
      scopes: null,
      mcp: null,
    });
    await orchestrator.connectBox();
    const sourceTemplate = { ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report Helper" } };
    const source = await orchestrator.importTemplate(sourceTemplate, { connected: [], log: () => undefined });
    await source.settled;
    const recipePath = [...files.keys()].find(path => path.endsWith("/recipe.json"));
    assert.ok(recipePath);
    const sourceBytes = files.get(recipePath)!;
    assert.equal(JSON.parse(sourceBytes).profile.name, "Report Helper");
    const beforeFiles = [...files];
    const beforeWrites = writes.length;
    const beforeAgents = registry.list().length;

    const collidingTemplate = { ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report-Helper" } };
    await assert.rejects(
      orchestrator.importTemplate(collidingTemplate, { name: "Report-Helper", connected: [], log: () => undefined }),
      /recipe directory .*already in use/
    );
    assert.equal(registry.list().length, beforeAgents);
    assert.equal(registry.get(source.agent.id).profile.name, "Report Helper");
    assert.equal(writes.length, beforeWrites);
    assert.deepEqual([...files], beforeFiles);
    assert.equal(files.get(recipePath), sourceBytes);

    const normalTemplate = { ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report Helper 2" } };
    const normal = await orchestrator.importTemplate(normalTemplate, { name: "Report Helper 2", connected: [], log: () => undefined });
    await normal.settled;
    assert.notEqual(normal.agent.id, source.agent.id);
    const normalRecipe = [...files.entries()].find(([path]) => path !== recipePath && path.endsWith("/recipe.json"));
    assert.ok(normalRecipe);
    assert.equal(JSON.parse(normalRecipe[1]).profile.name, "Report Helper 2");
  } finally {
    cleanup();
  }
});

test("a later team conflict and an internal path collision reject the whole batch before any mutation", async () => {
  const { root, registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  try {
    const legacy = registry.create({ name: "Settings Renamed", importedFrom: { id: "legacy-share", name: "Report Helper", version: 1, at: new Date().toISOString() } });
    const restartedRegistry = new AgentRegistry(join(root, "agents"));
    const orchestrator = new Orchestrator({ registry: restartedRegistry, client: fakeModel(() => message([text("ok")])), useBox: true, boxClient: fakeBox(files, writes), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await orchestrator.connectBox();
    const legacyDir = recipeDirFor("Report Helper", orchestrator.boxEntryOf(legacy.id));
    files.set(`${legacyDir}/recipe.json`, "legacy sentinel bytes");
    await orchestrator.settle();
    await new Promise(resolve => setTimeout(resolve, 0));
    const beforeFiles = [...files];
    const beforeAgents = restartedRegistry.list().map(agent => [agent.id, agent.profile.name]);
    const learningsDir = join(root, "learnings");
    const beforeWrites = writes.length;
    const batch = [
      { template: { ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Fresh Teammate" } }, options: { shareId: "team:fresh", learningsDir, connected: [], log: () => undefined } },
      { template: { ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report-Helper" } }, options: { shareId: "team:legacy", learningsDir, connected: [], log: () => undefined } },
    ];
    await assert.rejects(orchestrator.importTemplateBatch(batch), /no verifiable owner.*Nothing was changed/);
    assert.deepEqual(restartedRegistry.list().map(agent => [agent.id, agent.profile.name]), beforeAgents);
    assert.deepEqual([...files], beforeFiles);
    assert.equal(writes.length, beforeWrites);
    assert.equal(files.get(`${legacyDir}/recipe.json`), "legacy sentinel bytes");
    assert.equal(existsSync(learningsDir), false);
    assert.equal(existsSync(join(root, "template-recipe-paths.json")), false);

    const internallyColliding = ["Alpha Helper", "Alpha-Helper"].map((name, index) => ({
      template: { ...TEMPLATE, profile: { ...TEMPLATE.profile, name } },
      options: { shareId: `internal:${index}`, connected: [], log: () => undefined },
    }));
    await assert.rejects(orchestrator.importTemplateBatch(internallyColliding), /already in use/);
    assert.deepEqual(restartedRegistry.list().map(agent => [agent.id, agent.profile.name]), beforeAgents);
    assert.deepEqual([...files], beforeFiles);
    assert.equal(writes.length, beforeWrites);
    assert.equal(files.get(`${legacyDir}/recipe.json`), "legacy sentinel bytes");
  } finally { cleanup(); }
});

test("an imported recipe path remains owned after Settings rename and orchestrator restart", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  try {
    const first = new Orchestrator({ registry, client: fakeModel(() => message([text("ok")])), useBox: true, boxClient: fakeBox(files, writes), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await first.connectBox();
    const source = await first.importTemplate({ ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report Helper" } }, { shareId: "owned-share", connected: [], log: () => undefined });
    await source.settled;
    const recipeDir = recipeDirFor("Report Helper", first.boxEntryOf(source.agent.id));
    const sourceBytes = files.get(`${recipeDir}/recipe.json`)!;
    registry.update(source.agent.id, { name: "Settings Renamed" });

    const restartedRegistry = new AgentRegistry(join(process.env.AGENTBOX_HOME!, "agents"));
    const restarted = new Orchestrator({ registry: restartedRegistry, client: fakeModel(() => message([text("ok")])), useBox: true, boxClient: fakeBox(files, writes), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await restarted.connectBox();
    await restarted.settle();
    await new Promise(resolve => setTimeout(resolve, 0));
    const beforeAgents = restartedRegistry.list().length;
    const beforeWrites = writes.length;
    await assert.rejects(restarted.importTemplate({ ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report-Helper" } }, { shareId: "other-share", connected: [], log: () => undefined }), /recipe directory .*already in use/);
    assert.equal(restartedRegistry.list().length, beforeAgents);
    assert.equal(restartedRegistry.get(source.agent.id).profile.name, "Settings Renamed");
    assert.equal(writes.length, beforeWrites);
    assert.equal(files.get(`${recipeDir}/recipe.json`), sourceBytes);
  } finally { cleanup(); }
});

test("a Settings rename during delayed recipe installation does not move the planned path", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  let blockNextExec = false;
  let markExecStarted!: () => void;
  let releaseExec!: () => void;
  const execStarted = new Promise<void>(resolve => { markExecStarted = resolve; });
  const execGate = new Promise<void>(resolve => { releaseExec = resolve; });
  try {
    const box = fakeBox(files, writes, undefined, async () => {
      if (!blockNextExec) return;
      blockNextExec = false;
      markExecStarted();
      await execGate;
    });
    const orchestrator = new Orchestrator({ registry, client: fakeModel(() => message([text("ok")])), useBox: true, boxClient: box, inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await orchestrator.connectBox();
    const plannedName = "Before Rename";
    const plannedDir = recipeDirFor(plannedName, registry.defaultBox());
    blockNextExec = true;
    const imported = await orchestrator.importTemplate({ ...TEMPLATE, profile: { ...TEMPLATE.profile, name: plannedName } }, { connected: [], log: () => undefined });
    await execStarted;
    registry.update(imported.agent.id, { name: "After Rename" });
    releaseExec();
    await imported.settled;
    assert.ok(files.has(`${plannedDir}/recipe.json`));
    assert.equal(JSON.parse(files.get(`${plannedDir}/recipe.json`)!).profile.name, plannedName);
    assert.ok(![...files.keys()].some(path => path.endsWith("/recipe.json") && path.startsWith(`${recipeDirFor("After Rename", registry.defaultBox())}/`)));
    assert.equal(registry.get(imported.agent.id).profile.name, "After Rename");
  } finally { releaseExec(); cleanup(); }
});

test("unreadable ownership data fails closed without registering an agent or writing", async () => {
  const { root, registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  try {
    writeFileSync(join(root, "template-recipe-paths.json"), JSON.stringify({ version: 2, entries: [] }));
    const orchestrator = new Orchestrator({ registry, client: fakeModel(() => message([text("ok")])), useBox: true, boxClient: fakeBox(files, writes), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await orchestrator.connectBox();
    const beforeAgents = registry.list().length;
    await assert.rejects(orchestrator.importTemplate(TEMPLATE, { name: "Safe Copy", connected: [], log: () => undefined }), /ownership data is invalid/);
    assert.equal(registry.list().length, beforeAgents);
    assert.deepEqual([...files], []);
    assert.deepEqual(writes, []);
  } finally { cleanup(); }
});

test("a Box recipe-directory permission error keeps its status and causes no mutation", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  files.set("/home/box/work/templates/occupied/recipe.json", "permission sentinel bytes");
  try {
    const permission = new BoxError("/fs/list: permission denied", 403, "refused");
    const orchestrator = new Orchestrator({ registry, client: fakeModel(() => message([text("ok")])), useBox: true, boxClient: fakeBox(files, writes, permission), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await orchestrator.connectBox();
    const beforeAgents = registry.list().map(agent => agent.id);
    const beforeFiles = [...files];
    await assert.rejects(orchestrator.importTemplate(TEMPLATE, { name: "Safe Copy", connected: [], log: () => undefined }), error => {
      assert.equal((error as { status?: number }).status, 403);
      assert.match((error as Error).message, /Could not check recipe directories in Box \(HTTP 403\)/);
      assert.doesNotMatch((error as Error).message, /Start Box/);
      return true;
    });
    assert.deepEqual(registry.list().map(agent => agent.id), beforeAgents);
    assert.deepEqual([...files], beforeFiles);
    assert.deepEqual(writes, []);
    assert.equal(existsSync(join(process.env.AGENTBOX_HOME!, "template-recipe-paths.json")), false);

    const missingRoute = new Orchestrator({ registry, client: fakeModel(() => message([text("ok")])), useBox: true, boxClient: fakeBox(files, writes, new BoxError("/fs/list route not found", 404, "refused")), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await missingRoute.connectBox();
    await assert.rejects(missingRoute.importTemplate(TEMPLATE, { name: "Another Safe Copy", connected: [], log: () => undefined }), error => {
      assert.equal((error as { status?: number }).status, 404);
      assert.match((error as Error).message, /Could not check recipe directories in Box \(HTTP 404\)/);
      return true;
    });
    assert.deepEqual(registry.list().map(agent => agent.id), beforeAgents);
    assert.deepEqual([...files], beforeFiles);
    assert.deepEqual(writes, []);
  } finally { cleanup(); }
});

test("overlapping async preflights cannot both claim the same canonical name and recipe path", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  try {
    const orchestrator = new Orchestrator({ registry, client: fakeModel(() => message([text("ok")])), useBox: true, boxClient: fakeBox(files, writes), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await orchestrator.connectBox();
    const beforeAgents = registry.list().length;
    const name = "Race Helper";
    const results = await Promise.allSettled([
      orchestrator.importTemplate({ ...TEMPLATE, profile: { ...TEMPLATE.profile, name } }, { shareId: "race:first", connected: [], log: () => undefined }),
      orchestrator.importTemplate({ ...TEMPLATE, profile: { ...TEMPLATE.profile, name } }, { shareId: "race:second", connected: [], log: () => undefined }),
    ]);
    for (const result of results) if (result.status === "fulfilled") await result.value.settled;
    await orchestrator.settle();
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(results.filter(result => result.status === "rejected").length, 1);
    assert.equal(registry.list().length, beforeAgents + 1);
    assert.equal(writes.filter(path => path.endsWith("/recipe.json")).length, 1);
  } finally { cleanup(); }
});

test("overlapping updates to one agent cannot write its recipe path before the first update settles", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  let delayNextExec = false;
  let releaseExec!: () => void;
  let announceExec!: () => void;
  const blockedExec = new Promise<void>(resolve => { releaseExec = resolve; });
  const execStarted = new Promise<void>(resolve => { announceExec = resolve; });
  let execCount = 0;
  const box = fakeBox(files, writes, undefined, async () => {
    execCount += 1;
    if (!delayNextExec) return;
    delayNextExec = false;
    announceExec();
    await blockedExec;
  });
  try {
    const orchestrator = new Orchestrator({ registry, client: fakeModel(() => message([text("ok")])), useBox: true, boxClient: box, inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await orchestrator.connectBox();
    const v1 = { ...TEMPLATE, meta: { version: 1 } };
    const first = await orchestrator.importTemplate(v1, { shareId: "delayed-update", connected: [], log: () => undefined });
    await first.settled;
    const recipeDir = recipeDirFor(first.agent.profile.name, registry.boxOf(first.agent.id));
    const recipePath = `${recipeDir}/recipe.json`;
    const sourceBytes = files.get(recipePath);
    assert.ok(sourceBytes);

    delayNextExec = true;
    const firstUpdate = await orchestrator.importTemplate({ ...v1, meta: { version: 2 } }, { shareId: "delayed-update", update: true, connected: [], log: () => undefined });
    await execStarted;
    const writesBeforeRetry = writes.length;
    const execsBeforeRetry = execCount;
    await assert.rejects(orchestrator.importTemplate({ ...v1, meta: { version: 3 } }, { shareId: "delayed-update", update: true, connected: [], log: () => undefined }), /recipe directory .*already in use/);
    assert.equal(writes.length, writesBeforeRetry, "the rejected overlapping update makes no recipe writes");
    assert.equal(execCount, execsBeforeRetry, "the rejected overlapping update never starts Box work");
    assert.equal(files.get(recipePath), sourceBytes, "the first update has not overwritten the recipe while its write is blocked");

    releaseExec();
    await firstUpdate.settled;
    assert.equal(registry.get(first.agent.id).profile.importedFrom?.version, 2);
    assert.notEqual(files.get(recipePath), sourceBytes);
  } finally {
    releaseExec();
    cleanup();
  }
});

test("a batch registers all identities and recipe paths before its first learning or Box write", async () => {
  const { root, registry, files, provenance, cleanup } = fixture();
  let firstExecSnapshot: { agents: number; owners: number } | undefined;
  const box = fakeBox(files, undefined, undefined, async () => {
    if (firstExecSnapshot !== undefined) return;
    const agents = registry.list().filter(agent => agent.profile.importedFrom?.id.startsWith("batch:"));
    const ownership = JSON.parse(readFileSync(join(root, "template-recipe-paths.json"), "utf8")) as { entries: Array<{ agentId: string }> };
    const agentIds = new Set(agents.map(agent => agent.id));
    firstExecSnapshot = { agents: agents.length, owners: ownership.entries.filter(entry => agentIds.has(entry.agentId)).length };
  });
  try {
    const orchestrator = new Orchestrator({ registry, client: fakeModel(() => message([text("ok")])), useBox: true, boxClient: box, inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await orchestrator.connectBox();
    const template = (name: string, host: string): BotTemplate => ({
      ...TEMPLATE,
      profile: { ...TEMPLATE.profile, name },
      memory: [],
      skills: [],
      routines: [],
      learnings: [{ host, lines: ["- a verified detail"] }],
    });
    const results = await orchestrator.importTemplateBatch([
      { template: template("Batch Alpha", "alpha.test"), options: { shareId: "batch:alpha", connected: [], learningsDir: join(root, "learnings"), log: () => undefined } },
      { template: template("Batch Beta", "beta.test"), options: { shareId: "batch:beta", connected: [], learningsDir: join(root, "learnings"), log: () => undefined } },
    ]);
    await Promise.all(results.map(result => result.settled));
    assert.deepEqual(firstExecSnapshot, { agents: 2, owners: 2 });
  } finally { cleanup(); }
});

test("a template update with a colliding recipe path is refused before writes", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  try {
    const orchestrator = new Orchestrator({
      registry,
      client: fakeModel(() => message([text("ok")])),
      useBox: true,
      boxClient: fakeBox(files, writes),
      inbox: null,
      turns: null,
      skillProvenance: provenance,
      hooks: null,
      claims: null,
      tasks: null,
      scopes: null,
      mcp: null,
    });
    await orchestrator.connectBox();
    const v1 = { ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report Helper" }, meta: { version: 1 } };
    const source = await orchestrator.importTemplate(v1, { shareId: "recipe-share", connected: [], log: () => undefined });
    await source.settled;
    const recipePath = [...files.keys()].find(path => path.endsWith("/recipe.json"));
    assert.ok(recipePath);
    const sourceBytes = files.get(recipePath)!;
    const beforeFiles = [...files];
    const beforeWrites = writes.length;
    const other = registry.create({ name: "Report-Helper", boxId: source.agent.profile.boxId });
    const beforeAgents = registry.list().length;
    const v2 = { ...v1, meta: { version: 2 } };

    await assert.rejects(
      orchestrator.importTemplate(v2, { shareId: "recipe-share", connected: [], update: true, log: () => undefined }),
      /recipe directory .*already in use/
    );
    assert.equal(registry.list().length, beforeAgents);
    assert.equal(registry.get(source.agent.id).profile.importedFrom?.version, 1);
    assert.equal(registry.get(other.id).profile.name, "Report-Helper");
    assert.equal(writes.length, beforeWrites);
    assert.deepEqual([...files], beforeFiles);
    assert.equal(files.get(recipePath), sourceBytes);
  } finally {
    cleanup();
  }
});

test("an import with a colliding recipe path is refused before identity creation or writes", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  try {
    const orchestrator = new Orchestrator({
      registry,
      client: fakeModel(() => message([text("ok")])),
      useBox: true,
      boxClient: fakeBox(files, writes),
      inbox: null,
      turns: null,
      skillProvenance: provenance,
      hooks: null,
      claims: null,
      tasks: null,
      scopes: null,
      mcp: null,
    });
    await orchestrator.connectBox();
    const sourceTemplate = { ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report Helper" } };
    const source = await orchestrator.importTemplate(sourceTemplate, { connected: [], log: () => undefined });
    await source.settled;
    const recipePath = [...files.keys()].find(path => path.endsWith("/recipe.json"));
    assert.ok(recipePath);
    const sourceBytes = files.get(recipePath)!;
    assert.equal(JSON.parse(sourceBytes).profile.name, "Report Helper");
    const beforeFiles = [...files];
    const beforeWrites = writes.length;
    const beforeAgents = registry.list().length;

    const collidingTemplate = { ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report-Helper" } };
    await assert.rejects(orchestrator.importTemplate(collidingTemplate, { name: "Report-Helper", connected: [], log: () => undefined }), /recipe directory .*already in use/);
    assert.equal(registry.list().length, beforeAgents);
    assert.equal(registry.get(source.agent.id).profile.name, "Report Helper");
    assert.equal(writes.length, beforeWrites);
    assert.deepEqual([...files], beforeFiles);
    assert.equal(files.get(recipePath), sourceBytes);

    const normalTemplate = { ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report Helper 2" } };
    const normal = await orchestrator.importTemplate(normalTemplate, { name: "Report Helper 2", connected: [], log: () => undefined });
    await normal.settled;
    assert.notEqual(normal.agent.id, source.agent.id);
    const normalRecipe = [...files.entries()].find(([path]) => path !== recipePath && path.endsWith("/recipe.json"));
    assert.ok(normalRecipe);
    assert.equal(JSON.parse(normalRecipe[1]).profile.name, "Report Helper 2");
  } finally {
    cleanup();
  }
});

test("a template update with a colliding recipe path is refused before writes", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  try {
    const orchestrator = new Orchestrator({
      registry,
      client: fakeModel(() => message([text("ok")])),
      useBox: true,
      boxClient: fakeBox(files, writes),
      inbox: null,
      turns: null,
      skillProvenance: provenance,
      hooks: null,
      claims: null,
      tasks: null,
      scopes: null,
      mcp: null,
    });
    await orchestrator.connectBox();
    const v1 = { ...TEMPLATE, profile: { ...TEMPLATE.profile, name: "Report Helper" }, meta: { version: 1 } };
    const source = await orchestrator.importTemplate(v1, { shareId: "recipe-share", connected: [], log: () => undefined });
    await source.settled;
    const recipePath = [...files.keys()].find(path => path.endsWith("/recipe.json"));
    assert.ok(recipePath);
    const sourceBytes = files.get(recipePath)!;
    const beforeFiles = [...files];
    const beforeWrites = writes.length;
    const other = registry.create({ name: "Report-Helper", boxId: source.agent.profile.boxId });
    const beforeAgents = registry.list().length;
    const v2 = { ...v1, meta: { version: 2 } };

    await assert.rejects(orchestrator.importTemplate(v2, { shareId: "recipe-share", connected: [], update: true, log: () => undefined }), /recipe directory .*already in use/);
    assert.equal(registry.list().length, beforeAgents);
    assert.equal(registry.get(source.agent.id).profile.importedFrom?.version, 1);
    assert.equal(registry.get(other.id).profile.name, "Report-Helper");
    assert.equal(writes.length, beforeWrites);
    assert.deepEqual([...files], beforeFiles);
    assert.equal(files.get(recipePath), sourceBytes);
  } finally {
    cleanup();
  }
});

test("an import name is checked after the registry's shared 72-character normalization", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  try {
    const existingName = "A".repeat(AGENT_NAME_MAX_LENGTH);
    const existing = registry.create({ name: existingName });
    const writes: string[] = [];
    const orchestrator = new Orchestrator({ registry, useBox: true, boxClient: fakeBox(files, writes), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    const sourceRecipeDir = recipeDirFor(existingName, orchestrator.boxEntryOf(existing.id));
    files.set(`${sourceRecipeDir}/recipe.md`, "source recipe bytes");
    files.set(`${sourceRecipeDir}/recipe.json`, "source template bytes");
    assert.equal((await orchestrator.connectBox()).connected, true);
    await orchestrator.settle();
    await new Promise(resolve => setTimeout(resolve, 0));
    const importedFiles = new Map(files);
    const beforeImportWrites = writes.length;
    const requestedName = `${existingName} copy`;
    assert.equal(clampLine(requestedName, AGENT_NAME_MAX_LENGTH), existingName);
    await assert.rejects(orchestrator.importTemplate(TEMPLATE, { name: requestedName, log: () => undefined }), /already exists here/);
    assert.equal(registry.list().length, 1);
    assert.equal(registry.get(existing.id).profile.name, existingName);
    assert.equal(writes.length, beforeImportWrites);
    assert.deepEqual([...files], [...importedFiles]);

    const withinLimit = `${"B".repeat(AGENT_NAME_MAX_LENGTH - " copy".length)} copy`;
    assert.equal(withinLimit.length, AGENT_NAME_MAX_LENGTH);
    const accepted = await orchestrator.importTemplate(TEMPLATE, { name: withinLimit, log: () => undefined });
    assert.equal(accepted.agent.profile.name, withinLimit);
    await accepted.settled;
    assert.equal(registry.list().length, 2);
  } finally {
    cleanup();
  }
});

test("a truncated agent name is normalized idempotently before import uniqueness and recipe-path checks", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  try {
    const existingName = "中".repeat(AGENT_NAME_MAX_LENGTH - 1);
    const requestedName = `${existingName} X`;
    const existing = registry.create({ name: requestedName });
    assert.equal(existing.profile.name, existingName);
    registry.update(existing.id, { name: requestedName });
    assert.equal(registry.get(existing.id).profile.name, existingName);

    const orchestrator = new Orchestrator({ registry, useBox: true, boxClient: fakeBox(files, writes), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    const sourceRecipeDir = recipeDirFor(existingName, orchestrator.boxEntryOf(existing.id));
    files.set(`${sourceRecipeDir}/recipe.md`, "source recipe bytes");
    files.set(`${sourceRecipeDir}/recipe.json`, "source template bytes");
    assert.equal((await orchestrator.connectBox()).connected, true);
    await orchestrator.settle();
    await new Promise(resolve => setTimeout(resolve, 0));
    const sourceFiles = new Map(files);
    const beforeImportWrites = writes.length;

    assert.equal(requestedName.length, AGENT_NAME_MAX_LENGTH + 1);
    assert.equal(clampLine(requestedName, AGENT_NAME_MAX_LENGTH), `${existingName} `);
    assert.equal(normalizeAgentName(requestedName), existingName);
    assert.equal(normalizeAgentName(normalizeAgentName(requestedName)), existingName);
    assert.equal(recipeDirFor(normalizeAgentName(requestedName), orchestrator.boxEntryOf(existing.id)), sourceRecipeDir);
    await assert.rejects(orchestrator.importTemplate(TEMPLATE, { name: requestedName, log: () => undefined }), /already exists here/);
    assert.equal(registry.list().length, 1);
    assert.equal(registry.get(existing.id).profile.name, existingName);
    assert.equal(writes.length, beforeImportWrites);
    assert.deepEqual([...files], [...sourceFiles]);
    assert.equal(files.get(`${sourceRecipeDir}/recipe.json`), "source template bytes");
  } finally {
    cleanup();
  }
});

test("free-name import reserves suffix width before canonicalization at the 72-character boundary", async () => {
  const { registry, files, provenance, cleanup } = fixture();
  const writes: string[] = [];
  try {
    const base = "B".repeat(AGENT_NAME_MAX_LENGTH);
    registry.create({ name: base });
    const orchestrator = new Orchestrator({ registry, useBox: true, boxClient: fakeBox(files, writes), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    assert.equal((await orchestrator.connectBox()).connected, true);
    const imported = await orchestrator.importTemplate(TEMPLATE, { name: base, freeName: true, log: () => undefined });
    await imported.settled;
    const copiedName = imported.agent.profile.name;
    assert.notEqual(copiedName, base);
    assert.ok(copiedName.length <= AGENT_NAME_MAX_LENGTH);
    assert.equal(normalizeAgentName(copiedName), copiedName);
    assert.match(copiedName, / 2$/);
    const dir = recipeDirFor(copiedName, registry.boxOf(imported.agent.id));
    assert.notEqual(dir, recipeDirFor(base, registry.defaultBox()));
    assert.ok(files.has(`${dir}/recipe.json`), "the fresh copy has its own recipe directory");
  } finally {
    cleanup();
  }
});

test("the same share imported twice is one bot; a newer version is a conflict until update, then the existing bot takes it up", async () => {
  const { root, registry, files, provenance, cleanup } = fixture();
  try {
    const cues: string[] = [];
    const client = fakeModel(({ params }) => {
      const last = params.messages[params.messages.length - 1];
      cues.push(typeof last?.content === "string" ? last.content : "");
      return message([text("ok")]);
    });
    const orchestrator = new Orchestrator({ registry, client, useBox: true, boxClient: fakeBox(files), inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    await orchestrator.connectBox();
    const learningsDir = join(root, "learnings");
    const v1 = { ...TEMPLATE, meta: { createdBy: "kin", version: 1 }, learnings: [{ host: "shop.test", lines: ["- 2026-09-01 ✅ the coupon field is under Order summary (by Ada)"] }] };

    const first = await orchestrator.importTemplate(v1, { shareId: "share_abc", connected: [], learningsDir, log: () => undefined });
    await first.settled;
    assert.equal(first.existing, undefined);
    assert.equal(first.agent.profile.importedFrom?.version, 1);
    assert.equal(readLearnings("shop.test", boxLearningsDir(learningsDir, registry.box.id)).length, 1, "A1: the site note is in the receiving box's store before the first turn");
    assert.equal(readLearnings("shop.test", learningsDir).length, 0, "INV-1728: not in the historical installation-wide file");

    // Same share, same version: nothing created.
    const again = await orchestrator.importTemplate(v1, { shareId: "share_abc", connected: [], learningsDir, log: () => undefined });
    assert.equal(again.existing, "same-version");
    assert.equal(again.agent.id, first.agent.id);
    assert.equal(registry.list().length, 1);
    assert.equal(readLearnings("shop.test", boxLearningsDir(learningsDir, registry.box.id)).length, 1, "and the note is not appended twice");

    // A newer version: refused with both versions named, until update is asked for.
    const v2 = { ...v1, meta: { createdBy: "kin", version: 2 } };
    await assert.rejects(orchestrator.importTemplate(v2, { shareId: "share_abc", connected: [], learningsDir, log: () => undefined }), (error: unknown) => error instanceof TemplateVersionConflict && /at v1; this is v2/.test((error as Error).message));
    assert.equal(registry.list().length, 1);

    const updated = await orchestrator.importTemplate(v2, { shareId: "share_abc", connected: [], learningsDir, update: true, log: () => undefined });
    assert.equal(updated.existing, "updated");
    assert.equal(updated.agent.id, first.agent.id);
    await updated.settled;
    assert.equal(registry.list().length, 1, "no second bot");
    assert.equal(registry.get(first.agent.id).profile.importedFrom?.version, 2);
    const updateCue = cues.find(cue => /has a new version \(v2, you have v1\)/.test(cue));
    assert.ok(updateCue !== undefined, cues.join("\n---\n"));
    assert.match(updateCue, /authored_by: template:share_abc, in place/);
    assert.match(updateCue, /Do not overwrite a file you or a person changed here/);
  } finally {
    cleanup();
  }
});

test("template identity and updates are scoped to the destination box", async () => {
  const { root, registry, provenance, cleanup } = fixture();
  try {
    const second = registry.attachBox({ id: "other-box", name: "Other", kind: "attached", members: ["other"], displayFloor: 1, workDir: "/work", createdAt: "2026-10-02" });
    const firstFiles = new Map<string, string>();
    const secondFiles = new Map<string, string>();
    const orchestrator = new Orchestrator({
      registry,
      client: fakeModel(() => message([text("ok")])),
      useBox: true,
      boxClient: fakeBox(firstFiles),
      boxClientFor: entry => entry.id === second.id ? fakeBox(secondFiles) : undefined,
      inbox: null,
      turns: null,
      skillProvenance: provenance,
      hooks: null,
      claims: null,
      tasks: null,
      scopes: null,
      mcp: null,
    });
    await orchestrator.connectBox();
    const v1 = { ...TEMPLATE, meta: { version: 1 } };
    const options = { shareId: "same-share", learningsDir: join(root, "learnings"), log: () => undefined };
    const first = await orchestrator.importTemplate(v1, options);
    await first.settled;
    const other = await orchestrator.importTemplate(v1, { ...options, boxId: second.id });
    await other.settled;
    assert.notEqual(first.agent.id, other.agent.id, "same share is scoped to each destination box");
    const offline = new Orchestrator({ registry, useBox: false, inbox: null, turns: null, skillProvenance: provenance, hooks: null, claims: null, tasks: null, scopes: null, mcp: null });
    assert.equal((await offline.importTemplate(v1, options)).existing, "same-version", "a same-version no-write retry remains available offline");
    assert.equal((await offline.importTemplate(v1, { ...options, boxId: second.id })).agent.id, other.agent.id);
    await assert.rejects(offline.importTemplate(v1, { shareId: "new-offline-share", name: "Offline Copy", log: () => undefined }), /Start Box, then retry/);
    assert.equal(registry.list().length, 2, "an offline new import creates no identity");
    const v2 = { ...v1, meta: { version: 2 } };
    const update = await orchestrator.importTemplate(v2, { ...options, boxId: second.id, update: true });
    assert.equal(update.existing, "updated");
    assert.equal(update.agent.id, other.agent.id);
    await update.settled;
    assert.equal(registry.get(first.agent.id).profile.importedFrom?.version, 1);
    assert.equal(registry.get(other.agent.id).profile.importedFrom?.version, 2);
    const firstRecipeDir = recipeDirFor(first.agent.profile.name, registry.boxOf(first.agent.id));
    const secondRecipeDir = recipeDirFor(other.agent.profile.name, registry.boxOf(other.agent.id));
    assert.equal(JSON.parse(firstFiles.get(`${firstRecipeDir}/recipe.json`)!).meta.version, 1);
    assert.equal(JSON.parse(secondFiles.get(`${secondRecipeDir}/recipe.json`)!).meta.version, 2, "the connected destination Box received the updated recipe");
    assert.equal((await offline.importTemplate(v2, { ...options, boxId: second.id })).existing, "same-version", "the updated version is also a no-write retry offline");
    assert.equal(registry.get(other.agent.id).profile.importedFrom?.version, 2);
    await assert.rejects(orchestrator.importTemplate(v1, { ...options, boxId: "missing" }), /No such template target box/);
    assert.equal(registry.list().length, 2);
  } finally { cleanup(); }
});
