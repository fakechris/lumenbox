import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { AgentRegistry } from "../agents/registry.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { publishBinding, routineDefault, routineDefaultPath, resolveRoutineAgent, type RunnerHistory } from "./routine-default.ts";
import { Scheduler } from "./schedule.ts";

useTempDirCleanup();

test("real roster: an earlier name, a rename and restart cannot redirect existing routines", () => {
  const root = tempDir("routine-roster-");
  const registry = new AgentRegistry(root);
  const boxId = registry.box.id;
  const owner = registry.create({ name: "Publisher" });
  const scheduled = { slug: "digest", boxId, runAs: "Publisher" };
  function runner(r: AgentRegistry) {
    return new Scheduler({ path: null, due: async () => [], run: async () => {},
      defaultAgent: box => routineDefault(r, box), resolveAgent: (name, box) => resolveRoutineAgent(r, name, box) });
  }
  const scheduler = runner(registry);
  assert.equal(scheduler.runnerDecision(scheduled).agent, owner.id);
  const newer = registry.create({ name: "Alpha" });
  assert.equal(registry.agentsIn(boxId)[0]?.id, newer.id);
  assert.equal(scheduler.runnerDecision(scheduled).agent, owner.id);
  registry.update(owner.id, { name: "Writer" });
  const restarted = runner(new AgentRegistry(root));
  assert.equal(restarted.runnerDecision(scheduled).agent, owner.id);
  assert.equal(restarted.runnerDecision({ slug: "plain", boxId }).agent, owner.id);
  assert.equal(restarted.runnerDecision({ ...scheduled, runAs: "Alpha" }).agent, undefined);
  registry.create({ name: "Publisher" });
  assert.equal(restarted.runnerDecision(scheduled).agent, undefined, "a reused name is not a transfer");
  rmSync(owner.dir, { recursive: true });
  assert.equal(routineDefault(new AgentRegistry(root), boxId), undefined, "deletion never elects a successor");
});

test("empty, foreign and corrupted bindings do not borrow the installation's agent", () => {
  const registry = new AgentRegistry(tempDir("routine-scope-"));
  const first = registry.create({ name: "Reader" });
  const box = registry.attachBox({ id: "other", name: "other", kind: "attached", members: "everyone", displayFloor: 1, workDir: "/work", createdAt: "2026-01-01" });
  assert.equal(routineDefault(registry, box.id), undefined);
  const local = registry.create({ name: "Reader", boxId: box.id });
  assert.equal(resolveRoutineAgent(registry, "Reader", box.id), local.id);
  assert.equal(resolveRoutineAgent(registry, first.id, box.id), undefined);
  const path = routineDefaultPath(registry.root, box.id);
  writeFileSync(path, JSON.stringify({ box: box.id, name: "Reader", agent: first.id }));
  assert.equal(routineDefault(registry, box.id), undefined);
  writeFileSync(path, "{");
  assert.equal(routineDefault(registry, box.id), undefined);
});

test("first lookup without history is independent of display order, including before any run", () => {
  const root = tempDir("routine-cold-");
  const registry = new AgentRegistry(root);
  const original = registry.create({ name: "Zulu" });
  const next = registry.create({ name: "Alpha" });
  assert.equal(registry.list()[0]?.id, next.id);
  const cold = new AgentRegistry(root);
  assert.equal(routineDefault(cold), original.id);
  cold.update(next.id, { name: "Beta" });
  assert.equal(routineDefault(new AgentRegistry(root)), original.id);
});

test("an upgrade keeps the previous default, ignoring explicit, foreign, and writer runs", () => {
  const registry = new AgentRegistry(tempDir("upgrade-"));
  const older = registry.create({name:"Zulu"}), previous = registry.create({name:"Alpha"});
  const path = join(registry.root, "ledger");
  const rows = [
    { slug: "digest", agent: previous.id },
    { slug: "named", agent: older.id },
    { slug: "digest", agent: older.id, box: "another" },
    { slug: "written", agent: older.id },
    { slug: "digest", agent: older.id, runnerSelection: "explicit" },
  ];
  writeFileSync(path, rows.map((row, i) => JSON.stringify({ ...row, at: new Date(i).toISOString(), event: "started" })).join("\n"));
  const history: RunnerHistory = { path, results:{list:()=>[]}, writer: slug => slug === "written" ? older.id : undefined,
    skills: {read:true, problems:[], skills: ["digest","named","written"].map(slug => ({ slug, webhook:true, runAs: slug === "named" ? older.id : undefined })) as RunnerHistory["skills"]["skills"] } };
  assert.equal(routineDefault(registry, registry.box.id, history), previous.id);
  assert.equal(routineDefault(new AgentRegistry(registry.root)), previous.id);
  rmSync(routineDefaultPath(registry.root, registry.box.id));
  rmSync(previous.dir, { recursive:true });
  assert.equal(routineDefault(registry, registry.box.id, history), undefined);
  const scheduler = new Scheduler({ path:null, due:async()=>[], run:async()=>{}, defaultAgent: () => routineDefault(registry, registry.box.id, history) });
  assert.match(scheduler.runnerDecision({ slug:"digest" }).reason!, /POST .*default-runner/);
});

test("first publication never replaces the concurrent winner, and torn staging files do not prevent recovery", () => {
  const registry = new AgentRegistry(tempDir("publish-"));
  const first = registry.create({name:"First"}), other = registry.create({name:"Other"});
  const box = registry.box.id, path = routineDefaultPath(registry.root, box);
  writeFileSync(path + ".partial.tmp", "{");
  assert.equal(routineDefault(registry), first.id);
  assert.equal(publishBinding(path, { box, agent: other.id, name: "Other" }, false).agent, first.id);
  assert.equal(routineDefault(registry), first.id);
  assert.equal(readdirSync(registry.root).filter(name => name.endsWith(".tmp")).length, 1);
});
