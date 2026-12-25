import { test } from "node:test";
import assert from "node:assert/strict";
import { DOCKER_BOX_PATHS } from "../host/box-paths.ts";
import { SkillCache } from "../host/skill-cache.ts";
import { CATALOG_EXPERTS } from "../host/catalog.ts";
import { catalogTemplate } from "../host/template.ts";
import { SharedBoxStart } from "./shared-box-start.ts";
import { seedConnectedStarterSkills } from "./starter-skills-on-box-connect.ts";
import { registerTemplateStagedNotification, type StagedTemplate, type TemplateStagedEvent } from "./template-staged-notification.ts";

function memorySkillsBox() {
  const files = new Map<string, string>();
  const directories = new Set<string>();
  let failMkdir = false;
  const box = {
    listDir: async (path: string) => {
      const prefix = `${path.replace(/\/+$/, "")}/`;
      const entries = new Map<string, string>();
      for (const directory of directories) {
        const rest = directory.startsWith(prefix) ? directory.slice(prefix.length) : "";
        if (rest !== "" && !rest.includes("/")) entries.set(rest, "directory");
      }
      for (const file of files.keys()) {
        const rest = file.startsWith(prefix) ? file.slice(prefix.length) : "";
        if (rest !== "" && !rest.includes("/")) entries.set(rest, "file");
      }
      return { entries: [...entries].map(([name, type]) => ({ name, type })) };
    },
    readFile: async (path: string) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`no file ${path}`);
      return { content };
    },
    uploadFile: async (path: string, base64: string) => {
      files.set(path, Buffer.from(base64, "base64").toString("utf8"));
    },
    exec: async (command: string) => {
      if (command.startsWith("cat ")) {
        const path = command.slice(4).split(/\s/, 1)[0]!;
        return { stdout: files.get(path) ?? "" };
      }
      if (command.startsWith("mkdir -p ")) {
        if (failMkdir) throw new Error("mkdir denied");
        for (const path of command.slice(9).split(/\s+/)) {
          let current = "";
          for (const part of path.split("/").filter(Boolean)) {
            current += `/${part}`;
            directories.add(current);
          }
        }
      }
      return { stdout: "" };
    },
  };
  return { box, files, setFailMkdir: (value: boolean) => { failMkdir = value; } };
}

test("INV-2041 / INV-2595: shared startup rejects duplicates and a late Box start seeds skills", async () => {
  let release!: (result: { connected: boolean; detail: string }) => void;
  const gate = new Promise<{ connected: boolean; detail: string }>(resolve => { release = resolve; });
  let finish!: () => void;
  const completed = new Promise<void>(resolve => { finish = resolve; });
  let starts = 0;
  const service = new SharedBoxStart({
    kubernetes: false,
    current: () => ({ connected: false, detail: "offline" }),
    up: () => { starts++; return gate; },
    broadcast: event => {
      assert.equal(service.starting, !event.done);
      if (event.done) finish();
    },
  });
  assert.equal(service.request().status, 202);
  assert.equal(service.starting, true);
  assert.equal(service.request().status, 409);
  assert.equal(starts, 1);
  release({ connected: false, detail: "start failed" });
  await completed;
  assert.equal(service.starting, false);

  const skillsDir = DOCKER_BOX_PATHS.skills;
  const memory = memorySkillsBox();
  let connected = false;
  const stagedEvents: TemplateStagedEvent[] = [];
  const stagedLogs: string[] = [];
  const stagingHost: { onTemplateStaged: ((staged: StagedTemplate) => void) | undefined } = { onTemplateStaged: undefined };
  registerTemplateStagedNotification(stagingHost, id => id === "personal" ? "Personal" : undefined, event => stagedEvents.push(event), line => stagedLogs.push(line));
  assert.equal(connected, false);
  assert.equal(typeof stagingHost.onTemplateStaged, "function", "template notifications are wired before the Box connects");
  const cache = new SkillCache(() => connected ? memory.box : undefined, () => [], 5_000, Date.now, () => skillsDir);
  const host = {
    boxStatus: () => [{ id: "personal", name: "Personal", connected }],
    boxClientById: () => connected ? memory.box : undefined,
    skillsFor: () => cache,
  };
  let finishSeed!: () => void;
  let finalStart: { done?: boolean; ok?: boolean; line: string } | undefined;
  const started = new SharedBoxStart({
    kubernetes: false,
    current: () => ({ connected, detail: connected ? "ready" : "offline" }),
    up: async () => {
      connected = true;
      return { connected: true, detail: "box ready" };
    },
    afterConnected: () => seedConnectedStarterSkills(host, () => skillsDir, () => {}),
    broadcast: event => {
      if (event.done) {
        finalStart = event;
        finishSeed();
      }
    },
  });
  const requestStart = async () => {
    const finished = new Promise<void>(resolve => { finishSeed = resolve; });
    assert.equal(started.request().status, 202, "the visible Box-start action begins setup");
    await finished;
  };

  const previousGate = process.env.AGENTBOX_TEMPLATES;
  try {
    process.env.AGENTBOX_TEMPLATES = "1";
    await cache.refresh(true);
    assert.equal(cache.current().skills.length, 0, "the initially offline Box has no discovered skills");
    assert.equal(memory.files.size, 0, "startup with the Box offline leaves its skill directory untouched");

    await requestStart();
    const exportSkillPath = `${skillsDir}/export-template/SKILL.md`;
    const exportSkill = memory.files.get(exportSkillPath);
    assert.ok(exportSkill, "starting the previously-offline Box seeds the real export-template skill");
    assert.match(exportSkill, /name: export-template/);
    assert.ok(cache.current().skills.some(skill => skill.slug === "export-template"), "the refreshed cache makes it available to the next model turn without a Web restart");
    assert.deepEqual([finalStart?.done, finalStart?.ok], [true, true]);
    const template = catalogTemplate(CATALOG_EXPERTS[0]!);
    stagingHost.onTemplateStaged!({ agentId: "personal", id: "staged-template", version: 1, template });
    assert.deepEqual([stagedEvents[0]?.type, stagedEvents[0]?.agentName, stagedEvents[0]?.id], ["template_staged", "Personal", "staged-template"]);
    assert.match(stagedLogs[0] ?? "", /staged template version 1/);

    const ownerEdit = `${memory.files.get(exportSkillPath)}\nA personal addition.\n`;
    memory.files.set(exportSkillPath, ownerEdit);
    connected = false;
    await requestStart();
    assert.equal(memory.files.get(exportSkillPath), ownerEdit, "a later seed does not overwrite the user's edited skill");

    const fresh = memorySkillsBox();
    const freshCache = new SkillCache(() => fresh.box, () => [], 5_000, Date.now, () => skillsDir);
    await seedConnectedStarterSkills({
      boxStatus: () => [...host.boxStatus(), { id: "fresh", name: "New personal box", connected: true }],
      boxClientById: id => { assert.equal(id, "fresh"); return fresh.box; },
      skillsFor: () => freshCache,
    }, () => skillsDir, () => {}, "fresh");
    assert.match(fresh.files.get(exportSkillPath) ?? "", /name: export-template/);
    assert.ok(freshCache.current().skills.some(skill => skill.slug === "export-template"));

    process.env.AGENTBOX_TEMPLATES = "0";
    const disabled = memorySkillsBox();
    const disabledCache = new SkillCache(() => disabled.box, () => [], 5_000, Date.now, () => skillsDir);
    const disabledHost = {
      boxStatus: () => [{ id: "disabled", name: "Disabled", connected: true }],
      boxClientById: () => disabled.box,
      skillsFor: () => disabledCache,
    };
    await seedConnectedStarterSkills(disabledHost, () => skillsDir, () => {});
    assert.equal(disabled.files.has(exportSkillPath), false, "disabled template sharing still filters out the export skill");
  } finally {
    if (previousGate === undefined) delete process.env.AGENTBOX_TEMPLATES;
    else process.env.AGENTBOX_TEMPLATES = previousGate;
  }

  const failed = memorySkillsBox();
  failed.setFailMkdir(true);
  const failedCache = new SkillCache(() => failed.box, () => [], 5_000, Date.now, () => skillsDir);
  const failedLogs: string[] = [];
  let failedConnected = false;
  let finishFailedStart!: () => void;
  let failedStartResult: { done?: boolean; ok?: boolean; line: string } | undefined;
  const failedHost = {
    boxStatus: () => [{ id: "failed", name: "Failed seed", connected: failedConnected }],
    boxClientById: () => failedConnected ? failed.box : undefined,
    skillsFor: () => failedCache,
  };
  const failedStart = new SharedBoxStart({
    kubernetes: false,
    current: () => ({ connected: failedConnected, detail: failedConnected ? "ready" : "offline" }),
    up: async () => {
      failedConnected = true;
      return { connected: true, detail: "box ready" };
    },
    afterConnected: () => seedConnectedStarterSkills(failedHost, () => skillsDir, line => failedLogs.push(line)),
    broadcast: event => {
      if (event.done) {
        failedStartResult = event;
        finishFailedStart();
      }
    },
  });
  const failedCompletion = new Promise<void>(resolve => { finishFailedStart = resolve; });
  assert.equal(failedStart.request().status, 202);
  await failedCompletion;
  assert.equal(failedStartResult?.ok, true, "a skills-seeding failure does not mark a connected Box as failed");
  assert.ok(failedLogs.some(line => line.includes("could not seed starter skills: mkdir denied")), "a failed seed remains visible in the server log");
});
