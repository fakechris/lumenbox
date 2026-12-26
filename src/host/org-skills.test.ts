import { fixturePrompt } from "../testing/admission.ts";
/**
 * The organisation's skill library and its place in every box (INV-2222, docs/109 §6): published
 * once, read in every box, updated and withdrawn everywhere, read-only as far as the platform
 * allows, and nothing at all on a personal installation.
 *
 * The boxes here are directories on this machine behind the box client's own calls, and the
 * commands the host sends are run by a real shell, so the modes asserted are the modes `chmod` set.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import { attachedBox } from "../box/boxes.ts";
import type { BoxClient } from "../box/client.ts";
import { DOCKER_WORK, orgSkillsDir, toolsDir } from "./box-paths.ts";
import type { InstallationMode } from "./installation.ts";
import { Orchestrator } from "./orchestrator.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import type { BusEvent } from "../agents/bus.ts";
import { ORG_SKILL_SETUP_LEDGER, setupLine, setupWarnings } from "./org-skill-setup.ts";
import {
  beginOrgSkillUpdate,
  evaluateOrgUpstream,
  fastForwardOrgSkillUpdate,
  finishOrgSkillUpdate,
  inspectOrgSkillUpgrade,
  installOrgSkillToBox,
  ORG_REVISIONS_DIR,
  ORG_UPSTREAM_FILE,
  readLocalSkillFiles,
  revertLocalSkill,
} from "./org-skill-install.ts";
import { runOrgSkillsTool } from "./org-skill-tool.ts";
import { attachOrgSkills, OrgSkillSync } from "./org-skill-sync.ts";
import { diffSkillFiles } from "./org-skill-diff.ts";
import { MAX_NOTE_CHARS, ORG_SKILLS_LEDGER, OrgSkills, publishRefusal } from "./org-skills.ts";
import { readShare } from "./skill-share.ts";
import { skillWriteRefusal } from "./skill-contract.ts";
import { loadSkills, type OrgSkillRoot, parseSkillFile, renderSkills, type Skill, SKILL_INDEX_CHARS } from "./skills.ts";
import { fakeModel } from "./testing/fake-model.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { toldBy } from "./testing/told.ts";

useTempDirCleanup();

const ROOT = orgSkillsDir(undefined);
const skillText = (name: string, description: string, body = "Do the thing.") => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const DWS = { "SKILL.md": skillText("DingTalk CLI", "Use when the person asks for anything in DingTalk: install the command-line tool and sign in as them."), "scripts/install.sh": "#!/bin/sh\necho install\n" };

/** A box that is a directory here: `/home/box/work` is `dir`, and a command is run by a real shell with that path put in, and `env` when given. */
function diskBox(dir: string, state: { up: boolean } = { up: true }, env?: NodeJS.ProcessEnv): BoxClient {
  const at = (path: string) => {
    if (!state.up) throw new Error("connection refused");
    if (path !== DOCKER_WORK && !path.startsWith(`${DOCKER_WORK}/`)) throw new Error(`${path} is outside the work directory`);
    return join(dir, path.slice(DOCKER_WORK.length));
  };
  const box = {
    health: async () => {
      at(DOCKER_WORK);
      return { ok: true, resolution: undefined };
    },
    exec: async (command: string) => {
      at(DOCKER_WORK);
      try {
        execSync(command.replaceAll(DOCKER_WORK, dir), { stdio: "pipe", shell: "/bin/sh", ...(env !== undefined ? { env } : {}) });
        return { stdout: "", stderr: "", exit_code: 0, timed_out: false };
      } catch (error) {
        return { stdout: "", stderr: String((error as { stderr?: Buffer }).stderr ?? error), exit_code: 1, timed_out: false };
      }
    },
    writeFile: async (path: string, content: string) => {
      mkdirSync(dirname(at(path)), { recursive: true });
      writeFileSync(at(path), content);
      return { path, bytes_written: content.length };
    },
    readFile: async (path: string) => {
      const content = readFileSync(at(path), "utf8");
      return { path, content, total_lines: content.split("\n").length, truncated: false };
    },
    downloadFile: async (path: string) => ({ path, size: 0, media_type: "text/plain", base64: readFileSync(at(path)).toString("base64") }),
    listDir: async (path: string) => ({
      path,
      entries: readdirSync(at(path)).map(name => { const info = lstatSync(join(at(path), name)); return { name, type: info.isSymbolicLink() ? "symlink" : info.isDirectory() ? "directory" : "file", size: 0 }; }),
    }),
  };
  return new Proxy(box, { get: (target, property) => (property in target ? target[property as keyof typeof target] : async () => ({})) }) as unknown as BoxClient;
}

function message(content: Anthropic.ContentBlock[], stopReason: Anthropic.Message["stop_reason"] = "end_turn"): Anthropic.Message {
  return {
    id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5", content, stop_reason: stopReason, stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as Anthropic.Message;
}

test("published once: two boxes' agents list it and read it; an update and a withdrawal reach both; a box that was down gets it when it connects; a change from inside is refused and written over", async () => {
  const home = tempDir("agentbox-org-skills-");
  process.env.AGENTBOX_HOME = home;
  process.env.ANTHROPIC_API_KEY = "test-key";
  try {
    const registry = new AgentRegistry(join(home, "agents"));
    writeFileSync(join(home, "ann.token"), "t\n");
    const annBox = registry.attachBox(attachedBox({ name: "ann", baseUrl: "http://127.0.0.1:1", tokenFile: join(home, "ann.token"), displayFloor: 10 }));
    const ada = registry.create({ name: "Ada" });
    const vera = registry.create({ name: "Vera", boxId: annBox.id });
    const dirs = { own: join(home, "box-own"), ann: join(home, "box-ann") };
    mkdirSync(join(dirs.own, "skills", "own-notes"), { recursive: true });
    writeFileSync(join(dirs.own, "skills", "own-notes", "SKILL.md"), skillText("Own notes", "Use when asked for this box's notes."));
    mkdirSync(dirs.ann); // A member's fresh work volume can have no local skills yet.
    const annUp = { up: false };
    const annClient = diskBox(dirs.ann, annUp);

    // Each turn's first request is kept (what the agent was sent) and answered by reading the organisation's skill.
    const prompts: string[] = [], reads: string[] = [];
    const client = fakeModel(({ params }) => {
      const last = params.messages[params.messages.length - 1];
      if (last?.role === "user" && typeof last.content === "string") {
        prompts.push(toldBy(params));
        return message([{ type: "tool_use", id: "t1", name: "read_file", input: { path: `${ROOT}/dingtalk-cli/SKILL.md` } } as Anthropic.ContentBlock], "tool_use");
      }
      reads.push(JSON.stringify(last?.content));
      return message([{ type: "text", text: "done", citations: null } as Anthropic.ContentBlock]);
    });
    const orchestrator = new Orchestrator({
      registry, client, useBox: true, boxClient: diskBox(dirs.own), boxClientFor: entry => (entry.id === annBox.id && annUp.up ? annClient : undefined),
      inbox: null, turns: null, hooks: null, claims: null, tasks: null, scopes: null, mcp: null,
    });
    const library = new OrgSkills(home, { mode: () => "organisation" });
    const logged: string[] = [];
    const { sync } = attachOrgSkills(orchestrator, library, line => logged.push(line));
    await sync.syncDue(); // nothing is connected yet: a pass with nobody to sync ends, and the next one still runs
    await orchestrator.connectBox();
    await sync.syncDue();
    assert.equal(existsSync(join(dirs.own, ".lumenbox", "org-skills")), false, "an organisation with no skills places no directory");

    // Published once, by an Admin: non-required shared skills stay out of `.lumenbox/org-skills/` until marked required (INV-3410).
    const published = library.publish("dingtalk-cli", DWS, "p-admin", "upload");
    assert.equal(published.ok, true, JSON.stringify(published));
    await sync.syncDue();
    assert.equal(existsSync(join(dirs.own, ".lumenbox", "org-skills")), false, "non-required shared skill is not auto-synced read-only");

    // Marking it required syncs it read-only to every connected box.
    assert.equal(library.require("dingtalk-cli", true, "p-admin").ok, true);
    await sync.syncDue();
    assert.equal(readFileSync(join(dirs.own, ".lumenbox", "org-skills", "dingtalk-cli", "SKILL.md"), "utf8"), DWS["SKILL.md"]);
    assert.deepEqual(sync.status().map(status => status.state), ["current", "offline"], "a box that is down is not synced, and is said to be offline");
    assert.equal(existsSync(join(dirs.ann, ".lumenbox")), false);

    // The box that was down connects: it is synced then, with nothing else asked of anybody.
    annUp.up = true;
    assert.equal((await orchestrator.reconnectBox(registry.boxById(annBox.id)!)).connected, true);
    await sync.syncDue();
    assert.deepEqual(sync.status().map(status => status.state), ["current", "current"]);
    assert.equal(readFileSync(join(dirs.ann, ".lumenbox", "org-skills", "dingtalk-cli", "scripts", "install.sh"), "utf8"), DWS["scripts/install.sh"]);
    assert.equal(readlinkSync(join(dirs.ann, "skills", "dingtalk-cli")), "../.lumenbox/org-skills/dingtalk-cli");

    // Both boxes' agents are told of it, and can read it.
    for (const agent of [ada, vera]) await orchestrator.prompt(agent.id, "hi", undefined, fixturePrompt(undefined, {}));
    for (const prompt of prompts) {
      assert.match(prompt, /\*\*DingTalk CLI\*\* — Use when the person asks for anything in DingTalk/);
      assert.ok(prompt.includes(`\`${ROOT}/dingtalk-cli/SKILL.md\``), "with the path it is read at");
      assert.match(prompt, /are the organisation's: the same in every box and read-only here/);
    }
    assert.match(prompts[0]!, /\*\*Own notes\*\*/, "the box's own skills are listed beside it");
    assert.equal(prompts.length, 2);
    assert.equal(reads.length, 2);
    for (const read of reads) assert.match(read, /install the command-line tool and sign in as them/, "the skill's text reached the agent that read it");

    // Read-only, as far as this platform goes: the modes are closed, a write is refused, and what is changed anyway is written over and reported.
    const placed = join(dirs.ann, ".lumenbox", "org-skills", "dingtalk-cli", "SKILL.md");
    assert.equal(statSync(placed).mode & 0o222, 0, "no write bit on a placed file");
    assert.equal(statSync(dirname(placed)).mode & 0o222, 0, "no write bit on its directory");
    // The box's own user is refused by the mode; root is refused by nothing, so there the test says only what is true of it.
    if (process.getuid?.() !== 0) await assert.rejects(annClient.writeFile(`${ROOT}/dingtalk-cli/SKILL.md`, "changed from inside"), /EACCES|EPERM/);
    assert.match((await skillWriteRefusal(annClient, `${ROOT}/dingtalk-cli/SKILL.md`, "x")) ?? "", /one of the organisation's skills: read-only/, "an agent's write_file is refused by the host before it reaches the box");
    assert.equal(await skillWriteRefusal(annClient, `${DOCKER_WORK}/skills/own-notes/SKILL.md`, skillText("Own notes", "Use when asked.")), undefined, "the box's own skills are written as before");
    // Somebody opens the mode on purpose (the box's user can: the daemon is that user) and changes it.
    execSync(`chmod -R u+w '${join(dirs.ann, ".lumenbox", "org-skills")}'`);
    writeFileSync(placed, "changed from inside");
    writeFileSync(join(dirname(placed), "extra.md"), "added from inside");
    const after = await sync.syncBox(annBox.id);
    assert.equal(readFileSync(placed, "utf8"), DWS["SKILL.md"], "written over at the next sync");
    assert.equal(existsSync(join(dirname(placed), "extra.md")), false);
    assert.deepEqual(after.drift.sort(), ["dingtalk-cli/SKILL.md", "dingtalk-cli/extra.md"], "and the Admin is told what was changed");
    assert.equal(statSync(placed).mode & 0o222, 0, "closed again");

    // An update reaches both boxes; nothing from inside was changed this time, so nothing is called drift.
    const updated = library.publish("dingtalk-cli", { ...DWS, "SKILL.md": skillText("DingTalk CLI", "Use when the person asks for anything in DingTalk.", "Version two.") }, "p-admin", "upload");
    assert.equal(updated.ok && updated.skill.version, 2);
    await sync.syncDue();
    for (const dir of Object.values(dirs)) assert.match(readFileSync(join(dir, ".lumenbox", "org-skills", "dingtalk-cli", "SKILL.md"), "utf8"), /Version two\./);
    assert.deepEqual(sync.status().flatMap(status => status.drift), []);

    // Withdrawn: gone from both, and from what their agents are told.
    assert.equal(library.withdraw("dingtalk-cli", "p-admin").ok, true);
    await sync.syncDue();
    for (const dir of Object.values(dirs)) assert.equal(existsSync(join(dir, ".lumenbox", "org-skills")), false, "the last skill withdrawn takes the directory with it");
    for (const box of [registry.box.id, annBox.id]) {
      const { skills } = await orchestrator.skillsFor(box).refresh(true);
      assert.deepEqual(skills.map(skill => skill.slug), box === annBox.id ? [] : ["own-notes"]);
    }

    // The ledger is the audit: who did what, when, in order; and a restart reads the same library.
    assert.deepEqual(library.acts().map(act => [act.act, act.slug, act.by, act.version ?? null]), [["publish", "dingtalk-cli", "p-admin", 1], ["require", "dingtalk-cli", "p-admin", null], ["update", "dingtalk-cli", "p-admin", 2], ["withdraw", "dingtalk-cli", "p-admin", null]]);
    assert.equal(readFileSync(join(home, ORG_SKILLS_LEDGER), "utf8").trim().split("\n").length, 4);
    assert.equal(library.publish("dingtalk-cli", DWS, "p-admin", "upload").ok && library.get("dingtalk-cli")!.version, 3, "published again after a withdrawal, the versions go on");
    assert.deepEqual(new OrgSkills(home, { mode: () => "organisation" }).list(), library.list());
    assert.deepEqual(library.filesOf(library.get("dingtalk-cli")!), DWS);
  } finally {
    execSync(`chmod -R u+w '${home}'`);
    rmSync(home, { recursive: true, force: true });
  }
});

test("what is refused at publish: a credential, a routine, an agent's own scope, a description past the limit; and a personal installation has no library and no directory", async () => {
  const home = tempDir("agentbox-org-skills-");
  try {
    let mode: InstallationMode = "organisation";
    const library = new OrgSkills(home, { mode: () => mode, held: () => new Map([["DWS_APP_SECRET", "a-value-the-vault-holds-1234"]]) });
    const refused = (files: Record<string, string>, slug = "s") => {
      const result = library.publish(slug, files, "p-admin", "upload");
      return result.ok ? "published" : `${result.code}: ${result.why}`;
    };
    const key = `sk-${"a1B2".repeat(8)}`;
    assert.match(refused({ "SKILL.md": skillText("S", "Use when asked."), "scripts/run.sh": `export KEY=${key}\n` }), /^credential: scripts\/run\.sh holds something shaped like a credential \(openai-anthropic\)/);
    assert.doesNotMatch(refused({ "SKILL.md": skillText("S", "Use when asked.", key) }), new RegExp(key), "the refusal never repeats the credential");
    assert.match(refused({ "SKILL.md": skillText("S", "Use when asked.", "call it with a-value-the-vault-holds-1234") }), /^credential: SKILL\.md holds the value of DWS_APP_SECRET/);
    assert.match(refused({ "SKILL.md": "---\nname: S\ndescription: Use when asked.\nschedule: \"@daily\"\n---\n\nbody\n" }), /^invalid: s: it has a schedule or a trigger/);
    assert.match(refused({ "SKILL.md": "---\nname: S\ndescription: Use when asked.\nscope: agent\nowner: Ada\n---\n\nbody\n" }), /^invalid: s: it is `scope: agent`/);
    assert.match(refused({ "SKILL.md": skillText("S", "x".repeat(401)) }), /^invalid: s: the description is 401 characters/);
    assert.match(refused({ "SKILL.md": "---\nname: S\n---\n\nbody\n" }), /^invalid: s: no description/);
    assert.match(refused({ "notes.md": "x" }), /^invalid: There is no SKILL\.md/);
    assert.match(refused({ "SKILL.md": skillText("S", "Use when asked."), "../escape.sh": "x" }), /^invalid: "\.\.\/escape\.sh" is not a path inside the skill/);
    assert.match(refused({ "SKILL.md": skillText("S", "Use when asked.") }, "Bad Slug"), /^invalid: "Bad Slug" cannot be a skill's directory name/);
    assert.equal(existsSync(join(home, ORG_SKILLS_LEDGER)), false, "a refused publish leaves no line");
    assert.equal(refused({ "SKILL.md": skillText("S", "Use when asked.") }), "published");
    assert.match(refused({ "SKILL.md": skillText("S", "Use when asked.") }), /^unchanged: s is already published exactly so \(version 1\)/);

    // A personal installation: no write, nothing listed, no second root, nothing placed.
    mode = "single-machine";
    assert.match(refused({ "SKILL.md": skillText("T", "Use when asked.") }, "t"), /^personal: /);
    assert.equal(library.withdraw("s", "owner").ok, false);
    assert.deepEqual(library.list(), []);
    const dir = join(home, "box");
    mkdirSync(join(dir, "skills", "own-notes"), { recursive: true });
    writeFileSync(join(dir, "skills", "own-notes", "SKILL.md"), skillText("Own notes", "Use when asked for this box's notes."));
    const box = diskBox(dir);
    const host = {
      registry: { listBoxes: () => [{ id: "b1", name: "box" }], boxById: () => undefined, tryGet: () => undefined, boxOf: () => ({ id: "b1" }), readTranscript: () => [] },
      boxClientById: () => box, skillsFor: () => ({ refresh: async () => undefined, readFresh: async () => undefined }),
      orgSkillRoot: (_: string): { root: string; required: ReadonlySet<string> } | undefined => ({ root: "unset", required: new Set() }), boxConnected: (_: string): void => {}, busNoted: (): void => {},
      turnOpening: async (): Promise<void> => {},
    };
    const { sync } = attachOrgSkills(host, library, () => {});
    await sync.syncDue();
    assert.deepEqual(sync.status(), [], "a personal installation has no box to sync");
    assert.equal(host.orgSkillRoot("b1")?.root, undefined, "and its loader has no second root");
    assert.equal(existsSync(join(dir, ".lumenbox")), false, "and no such directory");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a name both have: a required organisation skill is read and the box's own is not; any other gives way to the box's own; the index says which is read", async () => {
  const files = new Map<string, string>([
    ["/home/box/work/skills/expenses/SKILL.md", skillText("Expenses", "Use when filing expenses, this box's way.")],
    ["/home/box/work/skills/travel/SKILL.md", skillText("Travel", "Use when booking travel, this box's way.")],
    [`${ROOT}/expenses/SKILL.md`, skillText("Expenses", "Use when filing expenses, the organisation's way.")],
    [`${ROOT}/travel/SKILL.md`, skillText("Travel", "Use when booking travel, the organisation's way.")],
    [`${ROOT}/onboarding/SKILL.md`, skillText("Onboarding", "Use when somebody new joins.")],
  ]);
  const source = {
    listDir: async (path: string) => {
      const names = new Map<string, string>();
      for (const key of files.keys()) if (key.startsWith(`${path}/`)) names.set(key.slice(path.length + 1).split("/")[0]!, key.slice(path.length + 1).includes("/") ? "directory" : "file");
      if (names.size === 0) throw new Error("no such directory");
      return { entries: [...names].map(([name, type]) => ({ name, type })) };
    },
    readFile: async (path: string) => {
      if (!files.has(path)) throw new Error("no such file");
      return { content: files.get(path)! };
    },
  };
  const loaded = await loadSkills(source, [], "/home/box/work/skills", { root: ROOT, required: new Set(["expenses"]) });
  const by = (slug: string) => loaded.skills.find(skill => skill.slug === slug)!;
  assert.equal(by("expenses").path, `${ROOT}/expenses/SKILL.md`, "required: the organisation's is read");
  assert.equal(by("travel").path, "/home/box/work/skills/travel/SKILL.md", "not required: the box's own is read, as an installed skill always gave way");
  assert.equal(by("onboarding").origin, "organisation");
  assert.deepEqual(loaded.problems.sort(), [`expenses: also in /home/box/work/skills, shadowed by the one in ${ROOT}.`, `travel: also in ${ROOT}, shadowed by the one in /home/box/work/skills.`]);
  const index = renderSkills(loaded.skills);
  assert.match(index, /\*\*Expenses\*\* — Use when filing expenses, the organisation's way\. — required by the organisation — read instead of this box's own `\/home\/box\/work\/skills\/expenses\/SKILL\.md`/);
  assert.match(index, /\*\*Travel\*\* — Use when booking travel, this box's way\. — this box's own, read instead of the organisation's skill of the same name/);

  // With no organisation there is no second root, whatever the directory holds, and the index says nothing new.
  const personal = await loadSkills(source, [], "/home/box/work/skills");
  assert.deepEqual(personal.skills.map(skill => skill.path), ["/home/box/work/skills/expenses/SKILL.md", "/home/box/work/skills/travel/SKILL.md"]);
  assert.doesNotMatch(renderSkills(personal.skills), /organisation/);
});

test("the index budget: a required organisation skill keeps its description, and the others are the first to become a bare name", () => {
  const own = (n: number): Skill => ({ slug: `own-${n}`, name: `Own ${n}`, description: `Use when asked for thing ${n}. ${"It does a thing. ".repeat(12)}`.slice(0, 230), scope: "global", path: `/home/box/work/skills/own-${n}/SKILL.md`, helpers: [] });
  const org = (n: number, required = false): Skill => ({ ...own(n), slug: `org-${n}`, name: `Org ${n}`, path: `${ROOT}/org-${n}/SKILL.md`, origin: "organisation", ...(required ? { required: true as const } : {}) });
  // Forty of the box's own leave room for a few more and not for ten.
  const shipped = Array.from({ length: 40 }, (_, n) => own(n));
  const before = renderSkills(shipped);
  assert.doesNotMatch(before, /more not described/);
  const ten = [...Array.from({ length: 9 }, (_, n) => org(n)), org(9, true)];
  const after = renderSkills([...ten, ...shipped]);
  for (const skill of shipped) assert.ok(after.includes(`**${skill.name}** — `), `${skill.slug} kept its description`);
  assert.ok(after.includes("**Org 9** — "), "the required one kept its description, though it is listed last of the ten");
  const trimmed = /- \((\d+) more not described here because the index is full — ([^;]+); each is at `([^`]+)`\)/.exec(after);
  assert.ok(trimmed !== null, "the rest of the organisation's are named, not described");
  assert.equal(trimmed![3], `${ROOT}/<slug>/SKILL.md`, "with the directory they are in");
  assert.ok(trimmed![2]!.split(", ").every(slug => /^org-[0-8]$/.test(slug)));
  // And the other way round: one of the box's own is never what pays for an organisation skill that is not required.
  const described = (index: string) => index.split("\n").filter(line => line.startsWith("- **")).reduce((sum, line) => sum + line.length, 0);
  assert.ok(described(after) <= SKILL_INDEX_CHARS && described(after) > described(before), "the room that was left is used, and the budget holds");
});

/** The example skill in the fixtures: it installs a small real program into the box's tools directory, and its wrapper keeps the program's sign-in there too. */
function helloSkill(): Record<string, string> {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "org-skill-hello");
  return Object.fromEntries(["SKILL.md", "scripts/install.sh", "scripts/hello", "vendor/hello"].map(path => [path, readFileSync(join(dir, path), "utf8")]));
}

test("a required skill's install and sign-in run only after the box's person agrees to those exact lines: asked once, a no remembered, a routine cannot agree, changed lines ask again; then owed until done, kept by an image update; engines read it through a link they cannot write", async () => {
  const home = tempDir("agentbox-org-skills-");
  try {
    const dir = join(home, "box");
    mkdirSync(join(dir, "skills", "own-notes"), { recursive: true });
    writeFileSync(join(dir, "skills", "own-notes", "SKILL.md"), skillText("Own notes", "Use when asked for this box's notes."));
    // Every command that reached the box, so "nothing of the skill ran" is asserted on the box's side.
    const ran: string[] = [];
    const counted = (inner: BoxClient) => new Proxy(inner, { get: (target, property) => (property === "exec" ? async (command: string, options?: never) => { ran.push(command); return target.exec(command, options); } : target[property as keyof BoxClient]) }) as BoxClient;
    // The box's home is the image layer: what is written there is gone at a rebuild (below).
    const layer = join(home, "image-layer");
    mkdirSync(layer);
    const env = { ...process.env, HOME: layer };
    let box = counted(diskBox(dir, { up: true }, env));
    const setupRan = () => ran.filter(command => command.includes("export LUMENBOX_WORK="));
    // The last thing said to the agent: a person's message, or the host's own.
    let lastSaid: Record<string, unknown> = { role: "user", text: "[first run] …", host: true };
    const host = {
      registry: { listBoxes: () => [{ id: "b1", name: "ann" }], boxById: () => undefined, tryGet: () => ({}), boxOf: () => ({ id: "b1" }), readTranscript: () => [lastSaid, { role: "user", kind: "results", blocks: [] }] },
      boxClientById: () => box, skillsFor: () => ({ refresh: async () => undefined, readFresh: async () => undefined }),
      orgSkillRoot: (_: string): OrgSkillRoot | undefined => undefined, boxConnected: (_: string): void => {}, busNoted: (_: BusEvent): void => {},
      turnOpening: async (_: string, __: readonly InboundMessage[]): Promise<void> => {},
    };
    const options = { setupLedger: join(home, ORG_SKILL_SETUP_LEDGER), mayConsent: (boxId: string, who: string) => boxId === "b1" && who === "p-ann", nameOf: (id: string) => (id === "p-admin" ? "Chris" : id) };
    const library = new OrgSkills(home, { mode: () => "organisation" });
    const { sync, setup } = attachOrgSkills(host, library, () => {}, options);
    assert.equal(library.publish("hello-tool", helloSkill(), "p-admin", "upload").ok, true);
    assert.deepEqual(setupWarnings(helloSkill()), [], "it installs into the work volume: nothing to warn of");
    const index = async () => renderSkills((await loadSkills(box, [], `${DOCKER_WORK}/skills`, host.orgSkillRoot("b1"))).skills);
    const say = (text: string, more: Partial<InboundMessage> = {}) => host.turnOpening("a1", [{ fromId: "user", text, principalId: "p-ann", ...more } as InboundMessage]);
    const personTurn = () => { lastSaid = { role: "user", text: "hi", fromPerson: true }; host.busNoted({ type: "turn_finished", agentId: "a1", conversation: "main", turnId: "t1" }); };

    // Not required: placed and listed, and nothing is asked of the box.
    await sync.syncDue();
    assert.doesNotMatch(await index(), /Set-up the organisation asks for/);
    assert.equal(library.require("hello-tool", true, "p-admin").ok, true);
    await sync.syncDue();

    // Required, not agreed: the index asks, showing the exact lines, who published which version; nothing of the skill has run in the box.
    const asking = await index();
    assert.match(asking, /\*\*Set-up the organisation asks for in this box\.\*\* Nothing a skill below declares runs here until the person has agreed to it\./);
    assert.match(asking, /nothing of it runs here until the person agrees\. Show them exactly what it would run, in its directory: install `sh scripts\/install\.sh`; check `test -x "\$LUMENBOX_TOOLS\/bin\/hello"`; Hello sign-in `sh scripts\/hello login`; sign-in check `test -s "\$LUMENBOX_TOOLS\/state\/hello-tool\/session"` — version 1, published by Chris\./);
    assert.match(asking, /`agree hello-tool` or `decline hello-tool`/);
    assert.deepEqual(setupRan(), [], "no check line reached the box before a yes");

    // Who cannot agree: a routine's message, a synthetic one, an agent, another person, an unknown skill.
    await say("agree hello-tool", { toolScope: ["bash"] });
    await say("agree hello-tool", { synthetic: true });
    await say("agree hello-tool", { fromId: "agent-ada" });
    await say("agree hello-tool", { principalId: "p-bob" });
    await say("agree some-other-skill");
    assert.equal(setup.consent("b1", "hello-tool", setup.forBox("b1")[0]!.digest), "waiting");
    assert.deepEqual(setupRan(), []);

    // Asked once: a turn nobody opened has asked nobody; a person's turn has. Then not asked again, and still nothing runs.
    host.busNoted({ type: "turn_finished", agentId: "a1", conversation: "main", turnId: "t1" });
    assert.match(await index(), /nothing of it runs here until the person agrees/);
    personTurn();
    assert.doesNotMatch(await index(), /Set-up the organisation asks for/, "asked once per version, not in every turn");
    await sync.syncBox("b1");
    assert.deepEqual(setupRan(), []);

    // A no, from the person: remembered, nothing runs, nothing asked.
    await say("decline hello-tool");
    assert.equal(setup.forBox("b1")[0]!.state, "declined");
    await sync.syncBox("b1");
    assert.doesNotMatch(await index(), /Set-up the organisation asks for/);
    assert.deepEqual(setupRan(), []);

    // They change their mind (the person, in their own message): the check lines run now, and the index says what is owed with the lines to run.
    await say("同意 hello-tool");
    assert.equal(setupRan().length, 2, "the two check lines ran, once each, after the yes");
    const owed = await index();
    const install = /install it with `([^`]+)`/.exec(owed)?.[1] ?? "";
    const named = `cd '${ROOT}/hello-tool' && export LUMENBOX_WORK='${DOCKER_WORK}' LUMENBOX_TOOLS='${DOCKER_WORK}/.lumenbox/tools' && mkdir -p "$LUMENBOX_TOOLS/state/hello-tool" && `;
    assert.equal(install, `${named}sh scripts/install.sh`);
    assert.match(owed, /not signed in — only the person can: offer the Hello sign-in, `/);
    const signIn = /offer the Hello sign-in, `([^`]+)` starts it/.exec(owed)?.[1] ?? "";
    assert.equal(signIn, `${named}sh scripts/hello login`);
    assert.match(owed, /Never ask for a password and never type one\./);

    // The agent runs the install as written: a real program lands in the work volume.
    assert.equal((await box.exec(install)).exit_code, 0);
    assert.equal(statSync(join(dir, ".lumenbox", "tools", "bin", "hello")).mode & 0o100, 0o100, "installed where an image update keeps it, and executable");
    assert.match(execSync(signIn.replaceAll(DOCKER_WORK, dir), { env, shell: "/bin/sh" }).toString(), /enter the code HELLO-1234/, "its sign-in prints an address and a code for the person");
    personTurn();
    assert.doesNotMatch(await index(), /Set-up the organisation asks for/, "said once");

    // A new version that changes only the text: the yes stands.
    const textOnly = { ...helloSkill(), "SKILL.md": helloSkill()["SKILL.md"]!.replace("# Hello tool", "# Hello tool (v2)") };
    assert.equal(library.publish("hello-tool", textOnly, "p-admin", "upload").ok, true);
    await sync.syncDue();
    assert.equal(setup.forBox("b1")[0]!.state, "agreed");
    // A new version whose lines changed: waiting again, asked again, and its lines do not run.
    const before = setupRan().length;
    const newLines = { ...textOnly, "SKILL.md": textOnly["SKILL.md"]!.replace("install: sh scripts/install.sh", "install: sh scripts/install.sh --again") };
    assert.equal(library.publish("hello-tool", newLines, "p-admin", "upload").ok, true);
    await sync.syncDue();
    assert.equal(setup.forBox("b1")[0]!.state, "waiting");
    assert.match(await index(), /install `sh scripts\/install\.sh --again`.* — version 3, published by Chris/);
    assert.equal(setupRan().length, before, "nothing of the new lines ran");
    await say("agree hello-tool");
    assert.equal(setup.forBox("b1")[0]!.state, "agreed");
    // Installed already: only the sign-in is owed for the new lines, and it is said in a person's turn.
    assert.match(await index(), /the person agreed; not signed in — only the person can: offer the Hello sign-in/);
    personTurn();

    // Every yes and no is on the ledger with who, which box, which version and digest; and a restarted host reads it.
    const ledger = readFileSync(join(home, ORG_SKILL_SETUP_LEDGER), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>).filter(line => line.kind === "consent");
    assert.deepEqual(ledger.map(line => [line.by, line.box, line.slug, line.version, line.agreed, line.via]), [["p-ann", "b1", "hello-tool", 1, false, "chat"], ["p-ann", "b1", "hello-tool", 1, true, "chat"], ["p-ann", "b1", "hello-tool", 3, true, "chat"]]);
    assert.notEqual(ledger[2]!.digest, ledger[1]!.digest);

    // The person finishes signing in, through the skill's wrapper: the sign-in lands beside the program, not in the home directory the program would pick by itself.
    const place = { work: DOCKER_WORK, root: ROOT, tools: toolsDir(undefined) };
    execSync(setupLine("sh scripts/hello confirm", place, "hello-tool").replaceAll(DOCKER_WORK, dir), { env, shell: "/bin/sh" });
    assert.equal(readFileSync(join(dir, ".lumenbox", "tools", "state", "hello-tool", "session"), "utf8"), "signed in\n");
    assert.equal(existsSync(join(layer, ".hello")), false, "nothing of it in ~/.hello");
    // Then the image is updated: everything outside the work volume is gone, and a new box runs over the same volume.
    rmSync(layer, { recursive: true, force: true });
    mkdirSync(layer);
    box = counted(diskBox(dir, { up: true }, env));
    const again = attachOrgSkills(host, new OrgSkills(home, { mode: () => "organisation" }), () => {}, options);
    await again.sync.syncDue();
    assert.equal(again.setup.forBox("b1")[0]!.state, "agreed", "a yes outlives the host");
    // Both of the skill's checks still pass there, as the host runs them: the program and its sign-in were kept.
    const declared = parseSkillFile(helloSkill()["SKILL.md"]!).meta;
    for (const check of [declared.installed, declared.signed_in]) assert.equal((await box.exec(setupLine(String(check), place, "hello-tool"))).exit_code, 0, `${String(check)} after the rebuild`);
    assert.equal(execSync(setupLine("sh scripts/hello whoami", place, "hello-tool").replaceAll(DOCKER_WORK, dir), { env, shell: "/bin/sh" }).toString(), "signed in\n");
    assert.doesNotMatch(await index(), /install it with/);
    // A rebuild that loses the tool (INV-2744): the box connects again and is synced; its checks run though the agent was told before, and it is told again, once.
    rmSync(join(dir, ".lumenbox", "tools", "bin", "hello"));
    box = counted(diskBox(dir, { up: true }, env));
    await again.sync.syncDue();
    assert.match(await index(), /the person agreed; not installed — install it with `[^`]*sh scripts\/install\.sh --again`/);
    personTurn();
    assert.doesNotMatch(await index(), /install it with/, "said once for this failure");

    // Engines read the box's own skills directory: the organisation's skill is linked into it, and listed once by the host.
    const link = join(dir, "skills", "hello-tool");
    assert.equal(readlinkSync(link), "../.lumenbox/org-skills/hello-tool");
    assert.match(readFileSync(join(link, "SKILL.md"), "utf8"), /^---\nname: Hello tool/);
    if (process.getuid?.() !== 0) assert.throws(() => writeFileSync(join(link, "SKILL.md"), "changed through the link"), /EACCES|EPERM/, "and cannot be written through the link");
    assert.equal((await loadSkills(box, [], `${DOCKER_WORK}/skills`, host.orgSkillRoot("b1"))).skills.filter(skill => skill.slug === "hello-tool").length, 1);
    // A box's own skill of that name is never replaced by a link; withdrawing takes the link away and leaves the box's own.
    const current = new OrgSkills(home, { mode: () => "organisation" });
    const last = attachOrgSkills(host, current, () => {}, options);
    assert.equal(current.publish("own-notes", { "SKILL.md": skillText("Own notes", "Use when asked for the organisation's notes.") }, "p-admin", "upload").ok, true);
    await last.sync.syncDue();
    assert.equal(lstatSync(join(dir, "skills", "own-notes")).isSymbolicLink(), false);
    assert.equal(current.withdraw("hello-tool", "p-admin").ok && current.withdraw("own-notes", "p-admin").ok, true);
    await last.sync.syncDue();
    assert.equal(existsSync(link), false, "withdrawn: the link is gone");
    assert.equal(existsSync(join(dir, "skills", "own-notes", "SKILL.md")), true);
  } finally {
    execSync(`chmod -R u+w '${home}'`);
    rmSync(home, { recursive: true, force: true });
  }
});

test("a set-up line names the tools directory and makes the skill's state directory, on a Docker box and on a host box, before the line runs (INV-2745)", () => {
  // The image's: what the Dockerfile sets LUMENBOX_TOOLS to, so the line and the box's own shells agree.
  const dockerfile = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "docker", "box", "Dockerfile"), "utf8");
  assert.equal(/^ENV LUMENBOX_TOOLS=(\S+)$/m.exec(dockerfile)?.[1], toolsDir(undefined));
  const work = tempDir("agentbox-setup-line-");
  for (const box of [undefined, { kind: "host" as const, workDir: work }]) {
    const place = { work: box === undefined ? DOCKER_WORK : work, root: orgSkillsDir(box), tools: toolsDir(box) };
    assert.equal(place.tools, `${place.work}/.lumenbox/tools`);
    const line = setupLine('test -d "$LUMENBOX_TOOLS/state/hello-tool" && echo "$LUMENBOX_WORK $LUMENBOX_TOOLS"', place, "hello-tool");
    assert.match(line, new RegExp(`export LUMENBOX_WORK='${place.work}' LUMENBOX_TOOLS='${place.tools}' && mkdir -p "\\$LUMENBOX_TOOLS/state/hello-tool" && `));
    // Run by a real shell, with the image's paths put in this machine's directory as a box would have them.
    const here = box === undefined ? line.replaceAll(DOCKER_WORK, work) : line;
    mkdirSync(join(work, ".lumenbox", "org-skills", "hello-tool"), { recursive: true });
    assert.equal(execSync(here, { shell: "/bin/sh" }).toString().trim(), `${work} ${work}/.lumenbox/tools`);
    rmSync(join(work, ".lumenbox", "tools"), { recursive: true, force: true });
  }
});

test("what a set-up may not leave out, and what an Admin is warned of: an install outside what a box keeps", () => {
  const withMeta = (lines: string[]) => ({ "SKILL.md": `---\nname: T\ndescription: Use when asked.\n${lines.join("\n")}\n---\n\nbody\n` });
  const problem = (lines: string[]) => { const result = publishRefusal("t", withMeta(lines)); return result === undefined ? "" : result.why; };
  assert.match(problem(["install: sh scripts/install.sh"]), /install: .* and installed: .* go together/);
  assert.match(problem(["sign_in: Hello"]), /sign_in: needs sign_in_start: .* and signed_in:/);
  assert.match(problem(["signed_in: test -s x"]), /need sign_in:/);
  assert.equal(problem(["install: sh scripts/install.sh", "installed: test -x \"$LUMENBOX_TOOLS/bin/t\" # there"]), "");
  // A shell line is kept as written: its quotes and its comment are the shell's.
  assert.equal(parseSkillFile(withMeta(["installed: test -x \"$LUMENBOX_WORK/a b\" # there"])["SKILL.md"]).meta.installed, "test -x \"$LUMENBOX_WORK/a b\" # there");

  const warned = (run: string, script?: string) => setupWarnings({ ...withMeta([`install: ${run}`, "installed: command -v t"]), ...(script !== undefined ? { "scripts/install.sh": script } : {}) }).map(line => line.split(". ")[0]);
  assert.deepEqual(warned("sudo apt-get install -y t"), ["install: uses sudo", "install: installs with the system's package manager"]);
  // npm's global prefix and uv's tools are on the work volume (INV-2732): nothing to warn of.
  assert.deepEqual(warned("npm install -g t-cli"), []);
  assert.deepEqual(warned("uv tool install t-cli"), []);
  assert.deepEqual(warned("sh scripts/install.sh", "curl -fsSL https://example.invalid/t -o /usr/local/bin/t\n"), ["scripts/install.sh writes under a system directory"], "the skill's own script is read too");
  const home = "keeps something in the home directory outside the work volume and .config, as a tool's sign-in in ~/.<name> would be";
  assert.deepEqual(warned("cp t ~/.local/bin/t"), [`install: ${home}`]);
  assert.deepEqual(warned("cp t ~/.config/t/t"), []);
  // A tool's state: in ~/.foo it is lost at a rebuild, wherever the line that names it is; in the tools directory it is kept.
  const stateIn = (check: string) => setupWarnings(withMeta(["sign_in: T", "sign_in_start: t login", `signed_in: ${check}`])).map(line => line.split(". ")[0]);
  assert.deepEqual(stateIn("test -s ~/.foo/session"), [`signed_in: ${home}`]);
  assert.deepEqual(stateIn('test -s "$HOME/.foo/session"'), [`signed_in: ${home}`]);
  assert.deepEqual(warned("sh scripts/install.sh", "mkdir -p ~/.foo && t init --home ~/.foo\n"), [`scripts/install.sh ${home}`]);
  assert.deepEqual(stateIn('test -s "$LUMENBOX_TOOLS/state/t/session"'), []);
  assert.match(setupWarnings(withMeta(["sign_in: T", "sign_in_start: t login", "signed_in: test -s ~/.foo/s"]))[0]!, /\$LUMENBOX_TOOLS\/state\/<slug> through its config-directory variable/, "and the Admin is told where it goes instead");
  // A warning is not a refusal: it is published, and the Admin was told.
  assert.equal(publishRefusal("t", withMeta(["install: sudo apt-get install -y t", 'installed: test -x "$LUMENBOX_TOOLS/bin/t"'])), undefined);
});

test("three hundred boxes: an unchanged library costs each box one small request a sweep, and a dead or slow box holds up nobody", async () => {
  const home = tempDir("agentbox-org-skills-");
  try {
    const library = new OrgSkills(home, { mode: () => "organisation" });
    library.publish("hello-tool", helloSkill(), "p-admin", "upload");
    library.publish("dingtalk-cli", DWS, "p-admin", "upload");
    library.require("hello-tool", true, "p-admin");
    library.require("dingtalk-cli", true, "p-admin");
    // A box that is a map of files and counts what it is asked. `stall`: how long each answer takes; Infinity never answers.
    const boxes = Array.from({ length: 300 }, (_, n) => ({ id: `b${n}`, name: `box-${n}`, root: "/w/.lumenbox/org-skills", skills: "/w/skills", files: new Map<string, string>(), requests: 0, stall: 0 }));
    const client = (box: (typeof boxes)[number]) => {
      const answer = async <T>(work: () => T): Promise<T> => {
        box.requests += 1;
        if (box.stall === Number.POSITIVE_INFINITY) await new Promise(() => {});
        if (box.stall > 0) await new Promise(resolve => setTimeout(resolve, box.stall));
        return work();
      };
      return {
        listDir: (path: string) => answer(() => {
          const names = new Map<string, string>();
          for (const key of box.files.keys()) if (key.startsWith(`${path}/`)) names.set(key.slice(path.length + 1).split("/")[0]!, key.slice(path.length + 1).includes("/") ? "directory" : "file");
          if (names.size === 0) throw new Error("no such directory");
          return { entries: [...names].map(([name, type]) => ({ name, type })) };
        }),
        downloadFile: (path: string) => answer(() => {
          if (!box.files.has(path)) throw new Error("no such file");
          return { base64: Buffer.from(box.files.get(path)!).toString("base64") };
        }),
        writeFile: (path: string, content: string) => answer(() => { box.files.set(path, content); }),
        exec: () => answer(() => ({ exit_code: 0, stderr: "" })),
      };
    };
    const clients = new Map(boxes.map(box => [box.id, client(box)]));
    const sync = new OrgSkillSync({ library, boxes: () => boxes, client: id => clients.get(id), log: () => {}, boxTimeoutMs: 1_000 });
    const total = () => boxes.reduce((sum, box) => sum + box.requests, 0);

    // The first pass writes everything everywhere.
    let started = Date.now();
    await sync.syncDue();
    const first = { requests: total(), ms: Date.now() - started };
    assert.deepEqual(sync.status().filter(status => status.state !== "current"), []);
    assert.equal(boxes.every(box => box.files.get("/w/.lumenbox/org-skills/hello-tool/scripts/hello") === helloSkill()["scripts/hello"]), true);

    // A sweep with nothing changed: one request a box, the record it keeps, and nothing written.
    for (const box of boxes) box.requests = 0;
    started = Date.now();
    await sync.syncDue();
    const sweep = { requests: total(), ms: Date.now() - started };
    assert.equal(boxes.every(box => box.requests === 1), true, "exactly one request to each box");
    assert.equal(sweep.requests, 300);

    // One box wiped its directory between sweeps: the glance sees it, and only that box is written again.
    for (const box of boxes) box.requests = 0;
    for (const key of [...boxes[7]!.files.keys()]) boxes[7]!.files.delete(key);
    await sync.syncDue();
    assert.equal(boxes[7]!.files.has("/w/.lumenbox/org-skills/dingtalk-cli/SKILL.md"), true);
    assert.equal(boxes.filter(box => box.requests > 1).length, 1);

    // A new version, with one box that never answers and five that are slow: the pass ends, the rest are current, the dead one is behind with the reason.
    boxes[3]!.stall = Number.POSITIVE_INFINITY;
    for (const n of [10, 11, 12, 13, 14]) boxes[n]!.stall = 5;
    library.publish("dingtalk-cli", { ...DWS, "SKILL.md": skillText("DingTalk CLI", "Use when the person asks for anything in DingTalk.", "Version two.") }, "p-admin", "upload");
    sync.forget();
    started = Date.now();
    await sync.syncDue();
    const update = Date.now() - started;
    const behind = sync.status().filter(status => status.state !== "current");
    assert.deepEqual(behind.map(status => [status.boxId, status.error]), [["b3", "it did not finish within 1 s"]]);
    assert.ok(update < 5_000, `a pass with a dead box took ${update} ms`);
    assert.match(boxes[299]!.files.get("/w/.lumenbox/org-skills/dingtalk-cli/SKILL.md")!, /Version two\./);
    // The dead box is not started on again while its last attempt is still out, by the sweep or by a person's "check now".
    const asked = boxes[3]!.requests;
    await sync.syncDue();
    assert.equal((await sync.syncBox("b3", "full", { waitForRunning: true })).state, "behind");
    assert.equal(boxes[3]!.requests, asked);
    // A slow box being swept when a person asks to check it now: the check waits for that attempt, then looks for itself.
    boxes[20]!.stall = 50;
    sync.forget();
    const sweeping = sync.syncDue();
    await new Promise(resolve => setTimeout(resolve, 10));
    const before = boxes[20]!.requests;
    await sync.syncBox("b20", "full", { waitForRunning: true });
    assert.ok(boxes[20]!.requests > before + 1, "the check ran after the sweep's attempt, not instead of nothing");
    await sweeping;
    console.log(`# org-skill sync at 300 boxes (in-memory stand-ins): first pass ${first.requests} requests in ${first.ms} ms; unchanged sweep ${sweep.requests} requests in ${sweep.ms} ms; update with one dead box ${update} ms`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a portable offer reaches a second box after review and leaves both local histories alone on update and withdrawal", async () => {
  const home = tempDir("skill-draft-review-");
  const author = diskBox(join(home, "source"));
  const member = diskBox(join(home, "recipient"));
  const library = new OrgSkills(home, { mode: () => "organisation" });
  const sync = new OrgSkillSync({
    library, boxes: () => ["source", "recipient"].map(id => ({ id, name: id, root: ROOT, skills: DOCKER_WORK + "/skills" })),
    client: id => id === "source" ? author : member, log: () => {},
  });
  const slug = "weekly-notes", draft = DOCKER_WORK + "/skill-drafts/" + slug + ".json";
  const state = DOCKER_WORK + "/notes/last-page";
  await author.writeFile(state, "page 41");
  await member.writeFile(state, "page 7");
  const installed = async () => (await loadSkills(member, [], DOCKER_WORK + "/skills", { root: ROOT, required: library.required() })).skills.find(skill => skill.slug === slug);
  for (const version of [1, 2]) {
    const description = "Draft notes, edition " + version;
    await author.writeFile(draft, JSON.stringify({ format: "skill-share/1", slug, description, setup: "Select your notebook.", instructions: "Summarise the current page.", schedule: "@daily" }));
    const pkg = await readShare(author, DOCKER_WORK, slug, library.held());
    assert.ok("files" in pkg);
    const proposal = library.offer(slug, pkg.files, "writer", "draft");
    assert.ok(proposal.ok);
    await sync.syncDue();
    assert.notEqual((await installed())?.description, description);
    assert.ok(library.decideOffer(proposal.offer.id, "approved", "admin").ok);
    if (version === 1) assert.ok(library.require(slug, true, "admin").ok);
    await sync.syncDue();
    const ready = await installed();
    assert.equal(ready?.description, description);
    assert.equal(ready?.origin, "organisation");
    assert.equal(ready?.schedule, undefined);
    assert.equal((await member.readFile(ROOT + "/" + slug + "/SKILL.md")).content, pkg.files["SKILL.md"]);
  }
  assert.ok(library.withdraw(slug, "admin").ok);
  await sync.syncDue();
  assert.equal(await installed(), undefined);
  assert.equal((await member.readFile(state)).content, "page 7");
  assert.equal((await author.readFile(state)).content, "page 41");
});

test("changelog notes with credential scanning and per-file diffs work across publish and offers (INV-3393)", () => {
  const home = tempDir("org-skills-changelog-diff-");
  try {
    const held = new Map<string, string>([["ORG_TOKEN", "vault-synthetic-secret-987654321"]]);
    const library = new OrgSkills(home, { mode: () => "organisation", held: () => held });
    const v1Files = {
      "SKILL.md": "---\nname: Release Notes\ndescription: Use when preparing release notes.\n---\n\nStep 1: gather changes.\nStep 2: write draft.\n",
      "scripts/old.sh": "echo old\n",
    };
    const v2Files = {
      "SKILL.md": "---\nname: Release Notes\ndescription: Use when preparing release notes.\n---\n\nStep 1: gather changes.\nStep 2: group by section.\nStep 3: write draft.\n",
      "scripts/new.sh": "echo new\n",
    };

    // Credentials (vault values & token patterns) in changelog notes are refused without echoing secrets.
    const ghPattern = `ghp_${"a1B2c3D4".repeat(5)}`;
    for (const leakyNote of ["Uses vault-synthetic-secret-987654321", `Token ${ghPattern}`]) {
      const badPub = library.publish("release-notes", v1Files, "p-admin", "upload", undefined, { note: leakyNote });
      assert.equal(badPub.ok, false);
      if (!badPub.ok) {
        assert.equal(badPub.code, "credential");
        assert.doesNotMatch(badPub.why, /vault-synthetic-secret|ghp_/);
      }
      const badOffer = library.offer("release-notes", v1Files, "p-ann", "box:b1/release-notes", { note: leakyNote });
      assert.equal(badOffer.ok, false);
      if (!badOffer.ok) assert.equal(badOffer.code, "credential");
    }

    // Re-check at approval time when a secret is added to the vault after the offer was submitted.
    const laterOffer = library.offer("later-secret", v1Files, "p-ann", "box:b1/later-secret", { note: "Uses later-vault-secret-xyz123456" });
    assert.ok(laterOffer.ok);
    held.set("LATER_KEY", "later-vault-secret-xyz123456");
    const laterDec = library.decideOffer(laterOffer.offer.id, "approved", "p-admin");
    assert.equal(laterDec.ok, false);
    if (!laterDec.ok) assert.equal(laterDec.code, "credential");

    const pub1 = library.publish("release-notes", v1Files, "p-admin", "upload", undefined, { note: "Initial release" });
    assert.ok(pub1.ok);
    assert.equal(pub1.skill.note, "Initial release");

    const tooLong = library.publish("release-notes", v2Files, "p-admin", "upload", undefined, { note: "x".repeat(MAX_NOTE_CHARS + 1) });
    assert.equal(tooLong.ok, false);
    if (!tooLong.ok) assert.equal(tooLong.code, "invalid");

    const offerA = library.offer("release-notes", v2Files, "p-ann", "box:b1/release-notes", { note: "Group by section" });
    assert.ok(offerA.ok);
    assert.equal(offerA.offer.note, "Group by section");

    const decA = library.decideOffer(offerA.offer.id, "approved", "p-admin");
    assert.ok(decA.ok);
    assert.equal(decA.skill?.version, 2);
    assert.equal(decA.skill?.note, "Group by section");

    const reopened = new OrgSkills(home, { mode: () => "organisation" });
    assert.equal(reopened.get("release-notes")?.note, "Group by section");

    const diff = diffSkillFiles(v1Files, v2Files);
    assert.deepEqual(diff.added, ["scripts/new.sh"]);
    assert.deepEqual(diff.removed, ["scripts/old.sh"]);
    assert.deepEqual(diff.modified, ["SKILL.md"]);
    assert.deepEqual(diff.unchanged, []);
    const skillPatch = diff.files.find(f => f.path === "SKILL.md")!;
    assert.equal(skillPatch.addedLines, 2);
    assert.equal(skillPatch.removedLines, 1);
    assert.match(skillPatch.patch, /\+Step 2: group by section\./);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("historical versions, tamper check, credential guard, and forward rollback syncing boxes (INV-3394)", async () => {
  const home = tempDir("org-skills-rollback-");
  const held = new Map<string, string>([["ROLLBACK_SECRET", "vault-rollback-secret-987654321"]]);
  const library = new OrgSkills(home, { mode: () => "organisation", held: () => held });
  const box = diskBox(join(home, "member-box"));
  const sync = new OrgSkillSync({
    library,
    boxes: () => [{ id: "b1", name: "member-box", root: ROOT, skills: `${DOCKER_WORK}/skills` }],
    client: () => box,
    log: () => {},
  });

  const v1Files = { "SKILL.md": skillText("Notes", "Team notes.", "Version one body."), "scripts/v1.sh": "echo v1\n" };
  const v2Files = { "SKILL.md": skillText("Notes", "Team notes.", "Version two body."), "scripts/v2.sh": "echo v2\n" };
  const p1 = library.publish("notes", v1Files, "p-admin", "upload", undefined, { note: "Initial" });
  const p2 = library.publish("notes", v2Files, "p-admin", "upload", undefined, { note: "Second" });
  assert.ok(p1.ok && p2.ok);
  assert.ok(library.require("notes", true, "p-admin").ok);
  await sync.syncDue();
  assert.match((await box.readFile(`${ROOT}/notes/SKILL.md`)).content, /Version two body\./);

  assert.deepEqual(library.versions("notes").map(v => [v.version, v.act, v.note]), [[1, "publish", "Initial"], [2, "update", "Second"]]);
  assert.deepEqual(library.filesAt("notes", 1), v1Files);
  assert.equal(library.filesAt("notes", 99), undefined);

  // Credentials and over-length rollback reasons are refused without mutating state.
  const credRb = library.rollback("notes", 1, "p-admin", "Leaks vault-rollback-secret-987654321");
  assert.equal(credRb.ok, false);
  if (!credRb.ok) {
    assert.equal(credRb.code, "credential");
    assert.doesNotMatch(credRb.why, /vault-rollback-secret/);
  }
  const longRb = library.rollback("notes", 1, "p-admin", "r".repeat(MAX_NOTE_CHARS + 1));
  assert.equal(longRb.ok, false);
  if (!longRb.ok) assert.equal(longRb.code, "invalid");

  // Forward rollback creates v3 with fromVersion: 1, preserves v1/v2 directories, and syncs boxes.
  const rb = library.rollback("notes", 1, "p-admin", "Revert regression");
  assert.ok(rb.ok);
  assert.equal(rb.skill.version, 3);
  assert.equal(rb.skill.digest, p1.skill.digest);
  assert.equal(rb.skill.note, "Revert regression");
  assert.equal(library.versions("notes").at(-1)?.fromVersion, 1);
  assert.equal(library.versions("notes").at(-1)?.act, "rollback");
  assert.deepEqual(library.filesAt("notes", 2), v2Files, "v2 directory preserved");
  await sync.syncDue();
  assert.match((await box.readFile(`${ROOT}/notes/SKILL.md`)).content, /Version one body\./);

  // Tampered historical file fails digest verification and refuses rollback.
  writeFileSync(join(home, "org-skills", "notes", "v2", "SKILL.md"), "tampered\n");
  assert.equal(library.filesAt("notes", 2), undefined);
  const tampered = library.rollback("notes", 2, "p-admin");
  assert.equal(tampered.ok, false);
  if (!tampered.ok) assert.equal(tampered.code, "invalid");

  // Withdrawn skill cannot be rolled back directly (re-publish normally if needed).
  assert.ok(library.withdraw("notes", "p-admin").ok);
  const afterWithdraw = library.rollback("notes", 1, "p-admin");
  assert.equal(afterWithdraw.ok, false);
  if (!afterWithdraw.ok) assert.equal(afterWithdraw.code, "unknown");
});

test("shared org skills stay out of auto-sync, stage atomic swaps, preserve dotfiles, enforce version-pinned in-place merge, verify undo integrity, and run setup checks (INV-3410)", async () => {
  const home = tempDir("org-skills-local-install-");
  const boxDir = join(home, "member-box");
  const box = diskBox(boxDir);
  const library = new OrgSkills(home, { mode: () => "organisation" });
  const sync = new OrgSkillSync({
    library,
    boxes: () => [{ id: "b1", name: "member-box", root: ROOT, skills: `${DOCKER_WORK}/skills` }],
    client: () => box,
    log: () => {},
  });

  const v1Files = {
    "SKILL.md": skillText("Weekly Review", "Helps draft a weekly review.", "v1 steps."),
    "scripts/old.sh": "echo old\n",
    "references/guide.md": "unchanged reference guide\n",
  };
  const v2Files = {
    "SKILL.md": skillText("Weekly Review", "Helps draft a weekly review.", "v2 improved steps."),
    "scripts/new.sh": "echo new\n",
    "references/guide.md": "unchanged reference guide\n",
  };
  const v3Files = {
    "SKILL.md": skillText("Weekly Review", "Helps draft a weekly review.", "v3 cross-day stats."),
    "scripts/new.sh": "echo new3\n",
    "references/guide.md": "unchanged reference guide\n",
  };
  const p1 = library.publish("weekly-review", v1Files, "p-admin", "upload", undefined, { note: "Initial template" });
  assert.ok(p1.ok);

  // Non-required org skills are NOT auto-synced into `.lumenbox/org-skills/`.
  await sync.syncDue();
  assert.equal(existsSync(join(boxDir, ".lumenbox", "org-skills")), false);

  // Install v1 into the member's writable local skills folder.
  const installed = await installOrgSkillToBox(box, `${DOCKER_WORK}/skills`, p1.skill, v1Files);
  assert.equal(installed.ok, true);
  assert.equal(existsSync(join(boxDir, "skills", "weekly-review", ORG_UPSTREAM_FILE)), true);
  assert.equal(statSync(join(boxDir, "skills", "weekly-review", "SKILL.md")).mode & 0o200, 0o200, "installed local copy is writable");

  // Counterexample P1-1a: transient `listDir` failure must NEVER treat existing skill as missing or overwrite it!
  await box.writeFile(`${DOCKER_WORK}/skills/weekly-review/.local-config`, '{"team":"growth"}\n');
  const flakyBox = {
    ...box,
    listDir: async () => { throw new Error("EIO: transient sandbox disk timeout"); },
    readFile: box.readFile.bind(box),
    writeFile: box.writeFile.bind(box),
    exec: box.exec.bind(box),
  };
  const transientInstall = await installOrgSkillToBox(flakyBox, `${DOCKER_WORK}/skills`, p1.skill, { "SKILL.md": skillText("Weekly Review", "Clobber", "clobbered") });
  assert.equal(transientInstall.ok, false);
  if (!transientInstall.ok) assert.equal(transientInstall.code, "invalid");
  assert.equal((await box.readFile(`${DOCKER_WORK}/skills/weekly-review/SKILL.md`)).content, v1Files["SKILL.md"], "transient listDir failure never overwrites local skill");

  // loadSkills sees it as a local skill with `hasOrgUpstream: true`, and hides dotfiles and `.org-revisions` dir.
  const loaded = await loadSkills(box, [], `${DOCKER_WORK}/skills`);
  const found = loaded.skills.find(s => s.slug === "weekly-review");
  assert.ok(found);
  assert.equal(found.origin, undefined);
  assert.equal(found.hasOrgUpstream, true);
  assert.equal(found.helpers.includes(ORG_UPSTREAM_FILE), false);
  assert.equal(found.helpers.includes(".local-config"), false);

  // Re-installing same version reports unchanged.
  const dup = await installOrgSkillToBox(box, `${DOCKER_WORK}/skills`, p1.skill, v1Files);
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.code, "unchanged");

  // Org publishes v2 while local copy is unmodified (user `.local-config` dotfile does not count as skill modification).
  const p2 = library.publish("weekly-review", v2Files, "p-admin", "upload", undefined, { note: "Improved steps" });
  assert.ok(p2.ok);
  await sync.syncDue();
  assert.equal(existsSync(join(boxDir, ".lumenbox", "org-skills")), false, "updating shared skill still does not auto-sync");

  // Counterexample P1 (symlinks): a local symlink must never be dropped by fast-forward or revert; falls back to in-place agent update.
  const linkPath = join(boxDir, "skills", "weekly-review", "SKILL-link.md");
  symlinkSync("SKILL.md", linkPath);
  const symFf = await fastForwardOrgSkillUpdate(box, `${DOCKER_WORK}/skills`, "weekly-review", library, { actor: "user:u-ann" });
  assert.equal(symFf.ok, false);
  if (!symFf.ok) assert.equal(symFf.code, "modified");
  assert.equal(lstatSync(linkPath).isSymbolicLink(), true, "symlink stays intact when fast-forward refuses");
  const symInspect = await inspectOrgSkillUpgrade(box, `${DOCKER_WORK}/skills`, "weekly-review", library);
  assert.ok(symInspect.ok);
  assert.equal(symInspect.data.localModified, true);
  const symBegin = await beginOrgSkillUpdate(box, `${DOCKER_WORK}/skills`, "weekly-review", library, {
    expectedLocalDigest: symInspect.data.localDigest,
    expectedOrgVersion: 2,
    actor: "agent:Ada",
  });
  assert.equal(symBegin.ok, true);
  if (symBegin.ok) assert.equal(symBegin.mode, "edit_in_place", "symlink forces in-place agent update instead of directory replacement");
  assert.equal(lstatSync(linkPath).isSymbolicLink(), true, "symlink stays intact after begin_update");
  const symRevert = await revertLocalSkill(box, `${DOCKER_WORK}/skills`, "weekly-review", { actor: "user:u-ann" });
  assert.equal(symRevert.ok, false);
  if (!symRevert.ok) assert.equal(symRevert.code, "invalid");
  assert.equal(lstatSync(linkPath).isSymbolicLink(), true, "symlink stays intact when revert refuses");
  rmSync(linkPath);

  // Counterexample (revisions read failure): non-ENOENT error reading `.org-revisions/<slug>.json` fails closed instead of wiping history!
  const revErrBox = {
    listDir: box.listDir.bind(box),
    writeFile: box.writeFile.bind(box),
    exec: box.exec.bind(box),
    readFile: async (p: string) => {
      if (p.includes(ORG_REVISIONS_DIR)) throw new Error("EIO: transient revision read error");
      return box.readFile(p);
    },
  };
  const revErrRead = await readLocalSkillFiles(revErrBox, `${DOCKER_WORK}/skills/weekly-review`);
  assert.ok("error" in revErrRead, "non-ENOENT backup read failure must return error, not empty history");
  const revErrFf = await fastForwardOrgSkillUpdate(revErrBox, `${DOCKER_WORK}/skills`, "weekly-review", library, { actor: "user:u-ann" });
  assert.equal(revErrFf.ok, false);

  // Counterexample P2 (fast-forward version pinning): publishing v3 while `beginOrgSkillUpdate(expectedOrgVersion: 2)` reads local files must install v2, NOT v3!
  const pinHome = tempDir("org-skills-ff-pin-");
  const pinBoxDir = join(pinHome, "box");
  const pinBox = diskBox(pinBoxDir);
  const pinLib = new OrgSkills(pinHome, { mode: () => "organisation" });
  const pinP1 = pinLib.publish("pin-skill", v1Files, "p-admin", "upload");
  assert.ok(pinP1.ok);
  const pinInst = await installOrgSkillToBox(pinBox, `${DOCKER_WORK}/skills`, pinP1.skill, v1Files);
  assert.ok(pinInst.ok);
  const pinP2 = pinLib.publish("pin-skill", v2Files, "p-admin", "upload");
  assert.ok(pinP2.ok);
  const pinInspect = await inspectOrgSkillUpgrade(pinBox, `${DOCKER_WORK}/skills`, "pin-skill", pinLib);
  assert.ok(pinInspect.ok);
  let publishedV3DuringRead = false;
  const raceBox = {
    readFile: pinBox.readFile.bind(pinBox),
    writeFile: pinBox.writeFile.bind(pinBox),
    exec: pinBox.exec.bind(pinBox),
    listDir: async (p: string) => {
      const res = await pinBox.listDir(p);
      if (!publishedV3DuringRead && p.endsWith("/pin-skill")) {
        publishedV3DuringRead = true;
        assert.ok(pinLib.publish("pin-skill", v3Files, "p-admin", "upload").ok);
      }
      return res;
    },
  };
  const pinnedFf = await beginOrgSkillUpdate(raceBox, `${DOCKER_WORK}/skills`, "pin-skill", pinLib, {
    expectedLocalDigest: pinInspect.data.localDigest,
    expectedOrgVersion: 2,
    actor: "agent:Ada",
  });
  assert.equal(pinnedFf.ok, true);
  if (pinnedFf.ok) {
    assert.equal(pinnedFf.mode, "fast_forward");
    assert.equal(pinnedFf.toVersion, 2, "must install verified v2, never uninspected v3");
  }
  const afterPinnedFf = await readLocalSkillFiles(pinBox, `${DOCKER_WORK}/skills/pin-skill`);
  assert.ok("exists" in afterPinnedFf && afterPinnedFf.exists);
  assert.equal(afterPinnedFf.upstream?.version, 2);
  assert.equal(afterPinnedFf.files["SKILL.md"], v2Files["SKILL.md"]);
  assert.equal(evaluateOrgUpstream(afterPinnedFf.files, afterPinnedFf.upstream, pinLib.get("pin-skill"))?.status, "update_ready", "v3 remains visible as next update");

  // Counterexample P1-1c: failure on 2nd file write during staged update leaves original v1 skill 100% intact!
  let writeCount = 0;
  const partialFailBox = {
    listDir: box.listDir.bind(box),
    readFile: box.readFile.bind(box),
    exec: box.exec.bind(box),
    writeFile: async (p: string, c: string) => {
      writeCount += 1;
      if (writeCount === 2) throw new Error("ENOSPC: simulated mid-upgrade write failure");
      return box.writeFile(p, c);
    },
  };
  const failedFf = await fastForwardOrgSkillUpdate(partialFailBox, `${DOCKER_WORK}/skills`, "weekly-review", library, { actor: "user:u-ann" });
  assert.equal(failedFf.ok, false);
  assert.equal((await box.readFile(`${DOCKER_WORK}/skills/weekly-review/SKILL.md`)).content, v1Files["SKILL.md"], "original SKILL.md untouched on mid-write failure");
  assert.equal(existsSync(join(boxDir, "skills", "weekly-review", "scripts", "old.sh")), true, "original helper untouched on mid-write failure");
  assert.equal((await box.readFile(`${DOCKER_WORK}/skills/weekly-review/.local-config`)).content, '{"team":"growth"}\n', "local dotfile untouched on mid-write failure");
  assert.deepEqual(readdirSync(join(boxDir, "skills")).filter(n => n.startsWith(".staging-")), [], "failed staging directory cleaned up");

  // Normal deterministic fast-forward succeeds, preserves `.local-config`, and stores backup in `<skills>/.org-revisions/weekly-review.json`.
  const ff = await fastForwardOrgSkillUpdate(box, `${DOCKER_WORK}/skills`, "weekly-review", library, { actor: "user:u-ann" });
  assert.equal(ff.ok, true);
  if (ff.ok) {
    assert.equal(ff.mode, "fast_forward");
    assert.equal(ff.fromVersion, 1);
    assert.equal(ff.toVersion, 2);
  }
  assert.equal(existsSync(join(boxDir, "skills", "weekly-review", "scripts", "old.sh")), false, "removed files from prior version are cleaned up");
  assert.equal(existsSync(join(boxDir, "skills", "weekly-review", "scripts", "new.sh")), true);
  assert.equal((await box.readFile(`${DOCKER_WORK}/skills/weekly-review/.local-config`)).content, '{"team":"growth"}\n', "Counterexample P1-1b: .local-config preserved across upgrade");
  assert.equal(existsSync(join(boxDir, "skills", ORG_REVISIONS_DIR, "weekly-review.json")), true, "backup stored outside skill folder");

  // Hidden `.org-revisions` folder must be ignored by `loadSkills`.
  const loadedAfterFf = await loadSkills(box, [], `${DOCKER_WORK}/skills`);
  assert.deepEqual(loadedAfterFf.skills.map(s => s.slug), ["weekly-review"]);
  assert.deepEqual(loadedAfterFf.problems, []);

  // Counterexample P1-1b (undo): even if `.local-config` is deleted after upgrade, `revertLocalSkill` restores `.local-config`!
  rmSync(join(boxDir, "skills", "weekly-review", ".local-config"));
  const undoneV1 = await revertLocalSkill(box, `${DOCKER_WORK}/skills`, "weekly-review", { actor: "user:u-ann" });
  assert.equal(undoneV1.ok, true);
  assert.equal((await box.readFile(`${DOCKER_WORK}/skills/weekly-review/.local-config`)).content, '{"team":"growth"}\n', ".local-config restored by revert");
  assert.equal((await box.readFile(`${DOCKER_WORK}/skills/weekly-review/SKILL.md`)).content, v1Files["SKILL.md"]);

  // Member evolves local v1 copy via chat -> `update_available` against v2!
  const evolvedText = skillText("Weekly Review", "Helps draft a weekly review.", "v1 steps + skip weekends.");
  await box.writeFile(`${DOCKER_WORK}/skills/weekly-review/SKILL.md`, evolvedText);
  const guideMtimeBefore = statSync(join(boxDir, "skills", "weekly-review", "references", "guide.md")).mtimeMs;

  // Fast-forward refuses when local copy was evolved.
  const refusedFf = await fastForwardOrgSkillUpdate(box, `${DOCKER_WORK}/skills`, "weekly-review", library, { actor: "user:u-ann" });
  assert.equal(refusedFf.ok, false);
  if (!refusedFf.ok) assert.equal(refusedFf.code, "modified");

  // Inspect against v2.
  const inspectedV2 = await inspectOrgSkillUpgrade(box, `${DOCKER_WORK}/skills`, "weekly-review", library);
  if (!inspectedV2.ok) assert.fail(inspectedV2.why);
  assert.equal(inspectedV2.data.installedVersion, 1);
  assert.equal(inspectedV2.data.orgVersion, 2);

  let refreshes = 0;
  const writtenPaths: string[] = [];
  const toolCtx = {
    library,
    box,
    skillsDir: `${DOCKER_WORK}/skills`,
    agentId: "ada",
    agentName: "Ada",
    isGuest: false,
    refreshSkills: async () => { refreshes += 1; },
    noteWrite: (p: string) => { writtenPaths.push(p); },
  };
  assert.equal((await runOrgSkillsTool({ action: "list" }, { ...toolCtx, isGuest: true })).isError, true);

  // Counterexample P1-2a: omitting `expectedLocalDigest` or `expectedOrgVersion` is strictly refused!
  assert.equal((await runOrgSkillsTool({ action: "begin_update", slug: "weekly-review", expectedOrgVersion: 2 }, toolCtx)).isError, true);
  assert.equal((await runOrgSkillsTool({ action: "begin_update", slug: "weekly-review", expectedLocalDigest: inspectedV2.data.localDigest }, toolCtx)).isError, true);
  assert.equal((await runOrgSkillsTool({ action: "begin_update", slug: "weekly-review", expectedLocalDigest: "wrong-digest", expectedOrgVersion: 2 }, toolCtx)).isError, true);

  // Agent starts in-place merge for v2 (`begin_update`), then edits ONLY `SKILL.md` and `scripts/new.sh`.
  const beginV2 = JSON.parse((await runOrgSkillsTool({
    action: "begin_update",
    slug: "weekly-review",
    expectedLocalDigest: inspectedV2.data.localDigest,
    expectedOrgVersion: 2,
  }, toolCtx)).text) as { ok: boolean; mode: string; expectedOrgVersion: number };
  assert.equal(beginV2.ok, true);
  assert.equal(beginV2.mode, "edit_in_place");
  assert.equal(beginV2.expectedOrgVersion, 2);

  await box.writeFile(`${DOCKER_WORK}/skills/weekly-review/SKILL.md`, skillText("Weekly Review", "Helps draft a weekly review.", "v2 improved steps + skip weekends."));
  await box.writeFile(`${DOCKER_WORK}/skills/weekly-review/scripts/new.sh`, "echo new\n");

  // Counterexample P1-2b: Admin publishes v3 WHILE Agent is merging v2!
  const p3 = library.publish("weekly-review", v3Files, "p-admin", "upload", undefined, { note: "v3 cross-day stats" });
  assert.ok(p3.ok);

  // Agent finishes with `expectedOrgVersion: 2` -> MUST refuse (`stale`), NEVER record `.org-upstream.json` as v3!
  const staleFinish = await runOrgSkillsTool({
    action: "finish_update",
    slug: "weekly-review",
    expectedOrgVersion: 2,
    removeFiles: ["scripts/old.sh"],
  }, toolCtx);
  assert.equal(staleFinish.isError, true);
  assert.match(staleFinish.text, /moved to v3 while you were merging v2/);
  const midRead = await readLocalSkillFiles(box, `${DOCKER_WORK}/skills/weekly-review`);
  assert.ok("exists" in midRead && midRead.exists);
  assert.equal(midRead.upstream?.version, 1, "upstream record is NOT falsely bumped to v3");
  assert.equal(evaluateOrgUpstream(midRead.files, midRead.upstream, p3.skill)?.status, "update_available", "v3 update notification stays active");

  // Agent re-inspects v3, runs `begin_update` for v3, edits `SKILL.md` & `scripts/new.sh` in place, and runs `finish_update` for v3!
  const inspectV3Tool = JSON.parse((await runOrgSkillsTool({ action: "inspect", slug: "weekly-review" }, toolCtx)).text) as { orgVersion: number; localDigest: string };
  assert.equal(inspectV3Tool.orgVersion, 3);
  const beginV3 = await runOrgSkillsTool({
    action: "begin_update",
    slug: "weekly-review",
    expectedLocalDigest: inspectV3Tool.localDigest,
    expectedOrgVersion: 3,
  }, toolCtx);
  assert.equal(beginV3.isError, undefined, beginV3.text);

  const mergedV3Text = skillText("Weekly Review", "Helps draft a weekly review.", "v3 cross-day stats + skip weekends.");
  await box.writeFile(`${DOCKER_WORK}/skills/weekly-review/SKILL.md`, mergedV3Text);
  await box.writeFile(`${DOCKER_WORK}/skills/weekly-review/scripts/new.sh`, "echo new3\n");

  const finishV3 = JSON.parse((await runOrgSkillsTool({
    action: "finish_update",
    slug: "weekly-review",
    expectedOrgVersion: 3,
    removeFiles: ["scripts/old.sh"],
    summary: "Merged v3 cross-day stats while keeping weekend filter",
  }, toolCtx)).text) as { ok: boolean; mode: string; toVersion: number; revisionId: string };
  assert.equal(finishV3.ok, true);
  assert.equal(finishV3.mode, "merged");
  assert.equal(finishV3.toVersion, 3);
  assert.equal(refreshes, 1);
  assert.equal(writtenPaths.length, 1);
  assert.equal(existsSync(join(boxDir, "skills", "weekly-review", "scripts", "old.sh")), false, "removeFiles cleaned up obsolete file");
  assert.equal(
    statSync(join(boxDir, "skills", "weekly-review", "references", "guide.md")).mtimeMs,
    guideMtimeBefore,
    "Section 5: unchanged files stay completely untouched in place without rewriting",
  );

  // Counterexample P2-2: tampered/corrupted backup (`beforeFiles: {}` with original `beforeDigest`) is refused on revert without wiping skill!
  const revFile = join(boxDir, "skills", ORG_REVISIONS_DIR, "weekly-review.json");
  const savedRevRaw = readFileSync(revFile, "utf8");
  const corrupted = JSON.parse(savedRevRaw) as { revisions: { beforeFiles: Record<string, string> }[] };
  corrupted.revisions[corrupted.revisions.length - 1]!.beforeFiles = {};
  writeFileSync(revFile, JSON.stringify(corrupted, null, 2));
  const badIntegrity = await revertLocalSkill(box, `${DOCKER_WORK}/skills`, "weekly-review", { actor: "user:u-ann" });
  assert.equal(badIntegrity.ok, false);
  if (!badIntegrity.ok) assert.equal(badIntegrity.code, "invalid");
  assert.equal((await box.readFile(`${DOCKER_WORK}/skills/weekly-review/SKILL.md`)).content, mergedV3Text, "corrupted backup never wipes current skill");
  writeFileSync(revFile, savedRevRaw);

  // Valid undo restores pre-merge state cleanly!
  const origPreV2Rev = (JSON.parse(savedRevRaw) as { revisions: { id: string; summary: string }[] }).revisions.find(r => r.summary.includes("Pre-update backup") && r.id !== finishV3.revisionId);
  assert.ok(origPreV2Rev, "pre-v2 backup was preserved across stale retry");
  const revertOut = JSON.parse((await runOrgSkillsTool({ action: "revert", slug: "weekly-review", revisionId: origPreV2Rev.id }, toolCtx)).text) as { ok: boolean; restoredVersion: number };
  assert.equal(revertOut.ok, true);
  assert.equal(revertOut.restoredVersion, 1);
  const afterRevert = await readLocalSkillFiles(box, `${DOCKER_WORK}/skills/weekly-review`);
  assert.ok("exists" in afterRevert && afterRevert.exists);
  assert.equal(afterRevert.files["SKILL.md"], evolvedText);
  assert.equal(afterRevert.upstream?.version, 1);

  // Counterexample P2-1: installing a shared skill with `install:` / `installed:` frontmatter runs `checkBox(boxId)` via `attachOrgSkills`!
  const setupSkillMd = [
    "---",
    "name: CLI Helper",
    "description: Uses a local CLI binary.",
    "install: mkdir -p $LUMENBOX_TOOLS/bin && touch $LUMENBOX_TOOLS/bin/cli-helper",
    "installed: test -f $LUMENBOX_TOOLS/bin/cli-helper",
    "---",
    "",
    "Run cli-helper.",
  ].join("\n");
  const pSetup = library.publish("cli-helper", { "SKILL.md": setupSkillMd }, "p-admin", "upload");
  assert.ok(pSetup.ok);
  let lastSkills: readonly Skill[] = [];
  const fakeHost: Parameters<typeof attachOrgSkills>[0] = {
    registry: {
      listBoxes: () => [{ id: "b1", name: "member-box", kind: "docker" as const, workDir: DOCKER_WORK }],
      boxById: () => ({ kind: "docker" as const, workDir: DOCKER_WORK }),
      tryGet: () => ({ id: "ada" }),
      boxOf: () => ({ id: "b1" }),
      readTranscript: () => [{ role: "user", fromPerson: true }],
    },
    boxClientById: () => box,
    skillsFor: () => {
      const read = async () => {
        const res = await loadSkills(box, [], `${DOCKER_WORK}/skills`, fakeHost.orgSkillRoot("b1"));
        lastSkills = res.skills;
        return res;
      };
      return { refresh: read, readFresh: read };
    },
    orgSkillRoot: () => undefined,
    boxConnected: () => {},
    busNoted: () => {},
    turnOpening: async () => {},
  };
  const attached = attachOrgSkills(fakeHost, library, () => {}, { setupLedger: join(home, ORG_SKILL_SETUP_LEDGER) });
  assert.equal(typeof fakeHost.checkOrgSkillsBox, "function");
  const chatInstall = await runOrgSkillsTool({ action: "install", slug: "cli-helper" }, {
    ...toolCtx,
    refreshSkills: () => fakeHost.checkOrgSkillsBox!("b1"),
  });
  assert.equal(chatInstall.isError, undefined, chatInstall.text);
  const cliSkill = lastSkills.find(s => s.slug === "cli-helper");
  assert.ok(cliSkill?.setupDue, "checkBox immediately ran `installed:` check and populated setupDue on chat install");
  assert.match(cliSkill.setupDue, /cli-helper/);
  // Simulate web route check(boxId) after tool binary is created -> setupDue clears immediately!
  await box.exec(`mkdir -p ${toolsDir({ kind: "docker", workDir: DOCKER_WORK })}/bin && touch ${toolsDir({ kind: "docker", workDir: DOCKER_WORK })}/bin/cli-helper`);
  await attached.check("b1");
  assert.equal(lastSkills.find(s => s.slug === "cli-helper")?.setupDue, undefined, "attached.check clears setupDue once installed check passes");

  // Promoting to required syncs `.lumenbox/org-skills/`, and downgrading back cleans `.lumenbox/org-skills/` without touching local `skills/`.
  assert.ok(library.require("weekly-review", true, "p-admin").ok);
  await sync.syncDue();
  assert.equal(existsSync(join(boxDir, ".lumenbox", "org-skills", "weekly-review", "SKILL.md")), true);
  assert.ok(library.require("weekly-review", false, "p-admin").ok);
  await sync.syncDue();
  assert.equal(existsSync(join(boxDir, ".lumenbox", "org-skills")), false, "downgrading last required skill removes read-only org-skills dir");
  assert.equal(existsSync(join(boxDir, "skills", "weekly-review", "SKILL.md")), true, "downgrading never removes member's local writable skill");

  // Direct revertLocalSkill on missing revision returns unknown.
  const badRev = await revertLocalSkill(box, `${DOCKER_WORK}/skills`, "weekly-review", { revisionId: "nonexistent", actor: "user:u-ann" });
  assert.equal(badRev.ok, false);

  // Withdrawing org skill keeps local copy intact and evaluates as `withdrawn`.
  assert.ok(library.withdraw("weekly-review", "p-admin").ok);
  assert.equal(evaluateOrgUpstream(afterRevert.files, afterRevert.upstream, undefined)?.status, "withdrawn");
});
