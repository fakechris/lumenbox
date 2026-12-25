import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { routineDefaultPath, routineDefault } from "../host/routine-default.ts";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { attachedBox } from "../box/boxes.ts";
import { AttachedBoxProvisioner } from "../box/provisioner.ts";
import { BOXD_PROTOCOL } from "../protocol/index.ts";
import { Principals } from "../host/principals.ts";
import { startWebServer } from "./server.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("automation saves refuse borrowed identities before writing, for timers and webhooks", async () => {
  const home = tempDir("automations-api-"), previous = process.env.AGENTBOX_HOME;
  const previousGateway = process.env.AGENTBOX_TRUST_GATEWAY_IDENTITY;
  const previousSkillTtl = process.env.AGENTBOX_SKILL_TTL_MS;
  process.env.AGENTBOX_HOME = home;
  process.env.AGENTBOX_TRUST_GATEWAY_IDENTITY = "1";
  process.env.AGENTBOX_SKILL_TTL_MS = "0";
  const files = new Map<string, string>();
  let connected = true;
  const daemon = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader("content-type", "application/json");
    if (!connected) { res.statusCode = 503; res.end(JSON.stringify({ error: "unavailable" })); return; }
    if (req.url === "/health") { res.end(JSON.stringify({ ok: true, protocol: BOXD_PROTOCOL })); return; }
    if (req.url === "/fs/write") files.set(body.path, body.content);
    if (req.url === "/fs/list") {
      const prefix = body.path.replace(/\/$/, "") + "/", entries = new Map<string, { name: string; type: string }>();
      for (const path of files.keys()) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length), name = rest.split("/")[0]!;
        entries.set(name, { name, type: rest.includes("/") ? "directory" : "file" });
      }
      res.end(JSON.stringify({ entries: [...entries.values()] })); return;
    }
    if (req.url === "/fs/read") {
      if (!files.has(body.path)) { res.statusCode = 500; res.end(JSON.stringify({ error: `ENOENT: no such file or directory, open '${body.path}'` })); return; }
      res.end(JSON.stringify({ content: files.get(body.path) })); return;
    }
    res.end(JSON.stringify({ entries: [], skills: [], recordings: [], sessions: [], stdout: "", stderr: "", exit_code: 0 }));
  });
  let stop: (() => void) | undefined;
  try {
    await new Promise<void>(resolve => daemon.listen(0, "127.0.0.1", resolve));
    const address = daemon.address();
    assert.ok(address && typeof address !== "string");
    const registry = new AgentRegistry();
    new Principals().save([{ id: "outsider", name: "Outsider", role: "driver", identities: ["web:outsider"] }]);
    registry.updateBox(registry.defaultBox().id, { members: [] });
    const ada = registry.create({ name: "Ada" }); registry.create({ name: "Quinn" });
    const tokenFile = join(home, "personal.token");
    writeFileSync(tokenFile, "test-daemon");
    const personal = registry.attachBox(attachedBox({ name: "Personal", workDir: "/personal", members: ["outsider"],
      baseUrl: `http://127.0.0.1:${address.port}`, tokenFile }));
    const assistant = registry.create({ name: "Assistant", boxId: personal.id, visibility: "shared", ownerUserId: "outsider" });
    let base = "";
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "fixture", onLog: () => {},
      boxProvisioner: new AttachedBoxProvisioner({ baseUrl: `http://127.0.0.1:${address.port}`, token: "daemon" }),
      onReady: url => { base = url; },
    });
    const headers = { authorization: "Bearer fixture", "content-type": "application/json" };
    const mode = await (await fetch(base + "/api/channels", { headers })).json();
    assert.equal(mode.installation.mode, "organisation");
    const save = (body: unknown) => fetch(base + "/api/automations", { method: "POST", headers, body: JSON.stringify(body) });
    assert.equal((await save({})).status, 400);
    assert.equal((await save({ name: "Empty", body: "" })).status, 400);
    for (const triggerType of ["schedule", "webhook"]) {
      const body = { name: `Routine ${triggerType}`, body: "Report status", triggerType, schedule: "0 * * * *", timezone: "UTC" };
      const skillFiles = () => [...files].filter(([path]) => path.endsWith("/SKILL.md"));
      const before = skillFiles();
      for (const deliver of ["mian", "unknown:orders", ":broken"]) {
        const refused = await save({ ...body, agent: "Ada", deliver });
        assert.equal(refused.status, 400);
        assert.equal((await refused.json()).code, "routine-target-invalid");
        assert.deepEqual(skillFiles(), before);
      }
      const noOwner = await save({ ...body, agent: "Ada", deliver: "main" });
      assert.equal(noOwner.status, 400);
      assert.equal((await noOwner.json()).code, "routine-main-unavailable");
      assert.deepEqual(skillFiles(), before);
      const denied = await save({ ...body, agent: "Quinn" });
      assert.equal(denied.status, 400);
      const said = (await denied.json()) as { error: string };
      assert.match(said.error, /^Quinn can't run this automation:/);
      assert.match(said.error, /borrow its permissions/); assert.match(said.error, /Choose Ada/);
      assert.doesNotMatch(said.error, /who wrote it/);
      assert.deepEqual(skillFiles(), before, "a refused save writes no routine");
      assert.equal((await save({ ...body, agent: "Ada" })).status, 200);
      assert.equal((await save({ ...body, agent: "Ada" })).status, 409, "creation cannot overwrite an existing skill");
      assert.equal((await save({ ...body, name: `Default ${triggerType}` })).status, 200);
      const added = skillFiles().filter(([path]) => !before.some(([old]) => path === old));
      assert.equal(added.length, 2);
      for (const [, file] of added) assert.ok(file.includes('agent: "' + ada.id + '"'), "both explicit and default saves pin the runner ID");
      const listed = await (await fetch(base + "/api/schedules", { headers })).json() as {
        schedules: { slug: string; kind: string; timezone?: string }[];
      };
      for (const slug of [`routine-${triggerType}`, `default-${triggerType}`]) {
        const routine = listed.schedules.find(entry => entry.slug === slug);
        assert.ok(routine, "a saved automation must be loadable and listed");
        assert.equal(routine.kind, triggerType);
        assert.equal(routine.timezone, triggerType === "schedule" ? "UTC" : undefined);
      }
    }
    const choices = await (await fetch(base + "/api/schedules", { headers })).json() as { runnerAgents: string[] };
    assert.deepEqual(choices.runnerAgents, ["Ada"], "the new-routine picker offers only a usable identity");
    const excluded = await fetch(base + "/api/schedules", {
      headers: { ...headers, "x-agentbox-user": "web:outsider", "x-agentbox-role": "member" },
    });
    assert.equal(excluded.status, 200);
    const hidden = await excluded.json() as { runnerAgents: string[]; boxes: { id: string }[]; routineTargets: { id: string }[] };
    assert.deepEqual(hidden.boxes.map(box => box.id), [personal.id], "this caller cannot read the default box");
    assert.deepEqual(hidden.runnerAgents, [], "the picker must not disclose its default agent's name");
    assert.deepEqual(hidden.routineTargets.map(agent => agent.id), [assistant.id]);
    const memberHeaders = { ...headers, "x-agentbox-user": "web:outsider", "x-agentbox-role": "member" };
    const main = await fetch(base + "/api/automations", { method: "POST", headers: memberHeaders, body: JSON.stringify({
      name: "Main report", body: "Report status", triggerType: "schedule", schedule: "0 9 * * 1", agentId: assistant.id, deliver: "main",
    }) });
    assert.equal(main.status, 200, await main.text());
    assert.match(files.get("/personal/skills/main-report/SKILL.md") ?? "", /^deliver: "main"$/m);
    const registered = await fetch(base + "/api/automations", { method: "POST", headers: memberHeaders, body: JSON.stringify({
      name: "Weekly notes", body: "Use the organisation notes skill.", triggerType: "schedule",
      schedule: "0 9 * * 1", timezone: "Asia/Shanghai", agentId: assistant.id,
    }) });
    const saved = await registered.json();
    assert.equal(registered.status, 200, JSON.stringify(saved));
    assert.equal(saved.boxId, personal.id);
    const file = files.get("/personal/skills/weekly-notes/SKILL.md");
    assert.ok(file);
    assert.ok(file.includes(`agent: "${assistant.id}"`));
    assert.match(file, /^paused: true$/m);
    assert.doesNotMatch(file, /^deliver:/m);
    const { schedules } = await (await fetch(base + "/api/schedules", { headers: memberHeaders })).json();
    const weekly = schedules.find((row: { slug: string }) => row.slug === "weekly-notes");
    assert.equal(weekly?.boxId, personal.id);
    assert.equal(weekly?.paused, true);
    assert.equal(weekly?.timezone, "Asia/Shanghai");
    assert.equal(weekly?.nextRun, undefined);
    const interrupted = { name: "After reconnect", body: "Report status", triggerType: "webhook" };
    connected = false;
    const lost = await save(interrupted);
    assert.equal(lost.status, 503);
    assert.equal((await lost.json()).code, "no-box", "the computer disappeared before the host's connection status caught up");
    connected = true;
    assert.equal((await save(interrupted)).status, 200, "the unchanged request can be retried after recovery");
    const bind = (agentId: string, asDriver = false) => fetch(base + "/api/schedules/default-runner", {
      method: "POST", headers: { ...headers, ...(asDriver ? { "x-agentbox-user": "web:outsider", "x-agentbox-role": "driver" } : {}) },
      body: JSON.stringify({ boxId: registry.box.id, agentId }),
    });
    const replacement = registry.resolve("Quinn").id;
    writeFileSync(routineDefaultPath(registry.root, registry.box.id), "{");
    assert.equal((await bind(replacement, true)).status, 403);
    assert.equal((await bind(assistant.id)).status, 403);
    assert.equal(routineDefault(registry), undefined);
    assert.equal((await bind(replacement)).status, 200);
    assert.equal(routineDefault(new AgentRegistry()), replacement);
    const changes = readFileSync(join(home, "administration.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(row => row.act === "routine.default");
    assert.deepEqual(changes.map(row => row.phase), ["requested", "completed"]);
    assert.ok(changes.every(row => row.by === "operator" && row.after === replacement && row.box === registry.box.id));
  } finally {
    stop?.(); await new Promise<void>(resolve => daemon.close(() => resolve()));
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    if (previousGateway === undefined) delete process.env.AGENTBOX_TRUST_GATEWAY_IDENTITY;
    else process.env.AGENTBOX_TRUST_GATEWAY_IDENTITY = previousGateway;
    if (previousSkillTtl === undefined) delete process.env.AGENTBOX_SKILL_TTL_MS;
    else process.env.AGENTBOX_SKILL_TTL_MS = previousSkillTtl;
    rmSync(home, { recursive: true, force: true });
  }
});
