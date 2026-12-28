/**
 * Where a new agent is made (INV-2420), through the routes that make one. 2026-11-30: on a personal install with
 * an attached sandbox "grok" that was stopped, the page sent grok's id because one of grok's agents was open, and
 * the server made the agent there, with no environment to run in. And the sidebar called the owner's only sandbox
 * a team sandbox.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import type { BoxProvisioner } from "../box/provisioner.ts";
import { Principals } from "../host/principals.ts";
import { CATALOG_CREWS } from "../host/catalog.ts";
import { catalogMembers } from "../host/catalog-install.ts";
import { recipeDirFor } from "../host/template.ts";
import { agentTarget } from "./agent-target.ts";
import { startWebServer } from "./server.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("nobody named a sandbox: the person's own, else the installation's, else the first that runs — never one that does not", () => {
  const { defaultTargetOf, targetRefusalOf } = agentTarget;
  const grok = { id: "grok", connected: false }, lab = { id: "lab", connected: true };
  assert.equal(defaultTargetOf([grok, lab, { id: "mine", connected: false, yours: true }], "own"), "mine", "their own, even stopped: it is started from where it is");
  assert.equal(defaultTargetOf([grok, { id: "own", connected: true }, lab], "own"), "own");
  assert.equal(defaultTargetOf([grok, lab], "own"), "lab");
  assert.equal(defaultTargetOf([grok], "own"), "");
  assert.deepEqual([grok, lab, { id: "own" }, { id: "mine", yours: true }].map(box => targetRefusalOf(box, "own")), ["stopped", "", "", ""]);
});

test("the routes that make an agent use the page's rule: their own sandbox by default, a stopped one refused in words, a team template too", async () => {
  const home = tempDir("agent-target-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined;
  try {
    new Principals().save([{ id: "chris", name: "Chris", role: "admin", identities: ["web:chris"] }]);
    const roster = join(home, "principals.json");
    writeFileSync(roster, JSON.stringify({ ...JSON.parse(readFileSync(roster, "utf8")), installation: { mode: "single-machine", ownerId: "chris" } }));
    const registry = new AgentRegistry(join(home, "agents"));
    const grok = registry.attachBox({ id: "grok", name: "grok", kind: "attached", members: "everyone", displayFloor: 1, workDir: "/work", createdAt: "2026-11-30" });
    registry.create({ name: "Bot Boss", boxId: grok.id });
    let base = "";
    const files = new Map<string, string>();
    const writes: string[] = [];
    const box = new Proxy({
      health: async () => ({ ok: true, resolution: undefined, contract: undefined }),
      listDir: async (path: string) => {
        const entries = new Map<string, string>();
        for (const file of files.keys()) {
          if (!file.startsWith(`${path}/`)) continue;
          const rest = file.slice(path.length + 1);
          entries.set(rest.split("/")[0]!, rest.includes("/") ? "directory" : "file");
        }
        return { path, entries: [...entries].map(([name, type]) => ({ name, type, size: 0 })) };
      },
      exec: async () => ({ stdout: "", stderr: "", exit_code: 0 }),
      uploadFile: async (path: string, content: string) => { files.set(path, Buffer.from(content, "base64").toString("utf8")); },
      readFile: async (path: string) => {
        if (!files.has(path)) throw new Error("ENOENT");
        return { content: files.get(path) };
      },
      writeFile: async (path: string, content: string) => { writes.push(path); files.set(path, content); return { path, bytes_written: content.length }; },
    }, { get: (target, key) => key === "then" ? undefined : key in target ? target[key as keyof typeof target] : async () => ({}) }) as unknown as BoxClient;
    const boxProvisioner = { kind: "docker", label: "fake", boxName: "agentbox-box", endpoint: async () => undefined, connect: async () => box } satisfies BoxProvisioner;
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "target-fixture", useBox: true, boxProvisioner, onLog: () => {}, onReady: url => { base = url; } });
    const call = async (path: string, body?: unknown, lang = "en") => {
      const response = await fetch(`${base}${path}?lang=${lang}`, { method: body === undefined ? "GET" : "POST", headers: { authorization: "Bearer target-fixture", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, data: await response.json() as Record<string, unknown> };
    };
    const boxOf = (id: unknown) => new AgentRegistry(join(home, "agents")).boxOf(String(id)).id;

    const ledger = join(home, "administration.jsonl");
    const prior = existsSync(ledger) ? readFileSync(ledger) : undefined;
    rmSync(ledger, { force: true });
    mkdirSync(ledger);
    const count = registry.list().length;
    assert.equal((await call("/api/agents", { name: "Unrecorded" })).status, 503);
    assert.equal(registry.list().length, count);
    rmSync(ledger, { recursive: true });
    if (prior) writeFileSync(ledger, prior);
    const made = await call("/api/agents", { name: "Newbie", tags: ["north"], provider: "openai", model: "primary", fallbackProviders: ["deepseek", "minimax"] });
    assert.equal(made.status, 200);
    assert.equal(boxOf(made.data.id), registry.box.id, "no sandbox named: the person's own");
    const readAgent = async () => {
      const rows = (await call("/api/state")).data.agents as Array<{ id: string; fallbackProviders?: string[] }>;
      return rows.find(row => row.id === made.data.id)!;
    };
    const update = (changes: object) => call("/api/agents/update", { id: made.data.id, ...changes });
    assert.deepEqual((await readAgent()).fallbackProviders, ["deepseek", "minimax"]);
    assert.equal((await update({ title: "Reviewer", tags: ["South", "south", "Night shift"] })).status, 200);
    const changes = readFileSync(join(home, "administration.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(row => row.agentId === made.data.id);
    assert.deepEqual(changes.map(row => [row.act, row.phase]), [["agent.create","requested"],["agent.create","completed"],["agent.update","requested"],["agent.update","completed"]]);
    assert.ok(changes.every(row => row.by === "operator" && row.door === "local-owner" && row.connectionId && row.box === registry.box.id && row.requestId));
    assert.equal(changes[0].requestId, changes[1].requestId);
    assert.notEqual(changes[1].requestId, changes[2].requestId);
    assert.doesNotMatch(JSON.stringify(changes), /Reviewer|Newbie/);
    assert.equal(changes[3].before, "north");
    assert.equal(changes[3].after, "south, night-shift");
    const other = await call("/api/agents", { name: "Second", tags: ["south"] });
    const rename = (to: string) => call("/api/teams/rename", { from: "south", to });
    assert.equal((await rename("night-shift")).status, 400);
    const savedLedger = readFileSync(ledger);
    rmSync(ledger); mkdirSync(ledger);
    assert.equal((await rename("海·港")).status, 503);
    assert.deepEqual(registry.get(String(other.data.id)).profile.tags, ["south"]);
    rmSync(ledger, { recursive: true }); writeFileSync(ledger, savedLedger);
    const renamed = await rename("海·港");
    assert.equal(renamed.data.team, "海港");
    const batch = readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line)).slice(-4);
    assert.equal(new Set(batch.map(row => row.requestId)).size, 1);
    for (const id of [made.data.id, other.data.id]) {
      const lines = batch.filter(row => row.agentId === id);
      assert.deepEqual(lines.map(row => [row.act, row.phase]), [["agent.update", "requested"], ["agent.update", "completed"]]);
      assert.equal(lines[1].before, id === made.data.id ? "south, night-shift" : "south");
      assert.equal(lines[1].after, registry.get(String(id)).profile.tags!.join(", "));
    }
    assert.deepEqual((await readAgent()).fallbackProviders, ["deepseek", "minimax"]);
    for (const invalid of [["unknown-choice"], ["openai"], ["deepseek", "deepseek"], ["deepseek", "minimax", "glm", "kimi"]]) {
      assert.equal((await update({ fallbackProviders: invalid })).status, 400);
    }
    assert.equal((await update({ fallbackProviders: ["kimi"] })).status, 200);
    assert.deepEqual(new AgentRegistry(join(home, "agents")).get(String(made.data.id)).profile.fallbackProviders, ["kimi"]);
    assert.equal((await update({ fallbackProviders: [] })).status, 200);
    assert.equal((await readAgent()).fallbackProviders, undefined);
    // Two windows started from the same profile. An unrelated rename survives
    // a role edit, and a competing edit of that role is rejected as a whole.
    assert.equal((await update({ name: "Aster", expected: { name: "Newbie" } })).status, 200);
    assert.equal((await update({ title: "Editor", expected: { title: "Reviewer" } })).status, 200);
    const recorded = readFileSync(ledger);
    const stale = await update({ title: "Sales", name: "Other", expected: { title: "Reviewer", name: "Aster" } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code, "agent-edit-conflict");
    assert.deepEqual(readFileSync(ledger), recorded);
    assert.equal(registry.get(String(made.data.id)).profile.name, "Aster");
    assert.equal((await update({ title: "Sales", expected: { title: "Editor" } })).status, 200);
    assert.equal((await update({ tools: null, expected: { tools: ["read_file"] } })).status, 409);
    assert.equal((await update({ toolPermissions: {}, expected: { toolPermissions: { fullAccess: true } } })).status, 409);
    const before = new AgentRegistry(join(home, "agents")).list().length;
    const refused = await call("/api/agents", { name: "Stray", boxId: grok.id });
    assert.deepEqual([refused.status, refused.data.code, refused.data.error], [409, "box-cannot-take-agent", "grok is not running, so no agent can be made in it. Start it first, or make the agent in your sandbox."]);
    assert.equal((await call("/api/agents", { name: "Stray", boxId: grok.id }, "zh")).data.error, "grok 没有在运行，不能在里面新建智能体。请先启动它，或者建在你的沙盒。");
    const crew = CATALOG_CREWS[0]!;
    assert.equal((await call("/api/templates/stamp", { catalogSlug: crew.slug, boxId: grok.id })).status, 409, "a team template is refused whole");
    assert.equal(new AgentRegistry(join(home, "agents")).list().length, before, "and nothing was made in a sandbox that does not run");
    const team = await call("/api/templates/stamp", { catalogSlug: crew.slug });
    assert.equal(team.status, 200);
    const created = team.data.created as { id: string }[];
    assert.equal(created.length, crew.members.length);
    assert.deepEqual([...new Set(created.map(row => boxOf(row.id)))], [registry.box.id], "every member of the team in the person's own sandbox");

    const conflictCrew = CATALOG_CREWS.find(candidate => candidate.slug === "sales-desk")!;
    const conflictMember = catalogMembers(conflictCrew.slug)![1]!;
    const conflictDir = recipeDirFor(conflictMember.template.profile.name, registry.defaultBox());
    files.set(`${conflictDir}/recipe.json`, "stamp sentinel bytes");
    const beforeConflictAgents = new AgentRegistry(join(home, "agents")).list().map(agent => agent.id);
    const beforeConflictFiles = [...files];
    const beforeConflictWrites = writes.length;
    const refusedTeam = await call("/api/templates/stamp", { catalogSlug: conflictCrew.slug });
    assert.equal(refusedTeam.status, 409);
    assert.match(String(refusedTeam.data.error), /Nothing was changed/);
    assert.deepEqual(new AgentRegistry(join(home, "agents")).list().map(agent => agent.id), beforeConflictAgents);
    assert.deepEqual([...files], beforeConflictFiles);
    assert.equal(files.get(`${conflictDir}/recipe.json`), "stamp sentinel bytes");
    assert.equal(writes.length, beforeConflictWrites);

    // "Team sandbox" is said only when more than one person can enter: the owner alone is not a team.
    const shared = async () => ((await call("/api/boxes")).data.boxes as { id: string; shared?: boolean }[]).map(box => box.shared === true);
    assert.deepEqual(await shared(), [false, false]);
    const { installation: _personal, ...organisation } = JSON.parse(readFileSync(roster, "utf8")); // a personal install has one person; an organisation may have two
    writeFileSync(roster, JSON.stringify(organisation));
    new Principals().save([{ id: "chris", name: "Chris", role: "admin", identities: ["web:chris"] }, { id: "dana", name: "Dana", role: "driver", identities: ["web:dana"] }]);
    await call("/api/boxes/update", { name: "grok", members: ["chris"] });
    assert.deepEqual(await shared(), [true, false], "a second person enters the open one; the one only Chris is in stays his");
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
