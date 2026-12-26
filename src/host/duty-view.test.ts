import assert from "node:assert/strict";
import test from "node:test";
import type { BoxClient } from "../box/client.ts";
import { dutyViews } from "./duty-view.ts";
import { residenceActor, residenceFrom } from "./skill-residence.ts";
import { jobsTool } from "./jobs-tool.ts";
import type { ToolContext } from "./tools.ts";

import { parseSkillFile } from "./skills.ts";

const { meta } = parseSkillFile("---\ndaemon: sh scripts/watch.sh\nprogress_report: offsets\n---\n");
const daemon = { slug: "build", path: "build/SKILL.md", ...residenceFrom("build", meta) };
const observedAt = Date.now() - 1000;
const report = { service: "build", source: 3, processed: 1, observedAt, private: "omit", delivery: "confirmed" };
const place = { kind: "docker" } as const;
function reader(data: unknown = report, owner = residenceActor("build")) {
  return {
    jobs: async () => ({ jobs: [{ owner, running: true, started_at: new Date(observedAt - 50).toISOString() }] }),
    readFile: async (path: string) => {
      assert.match(path, /\/state\/build\/progress.json$/);
      return { content: JSON.stringify(data) };
    },
  } as unknown as BoxClient;
}

test("Jobs duty only observes the scoped catalogue, without settling or starting jobs", async () => {
  const box = reader();
  const ctx = { duty: { skills: [daemon] }, offeredTools: [{ name: "read_file" }], boxKind: "docker" } as unknown as ToolContext;
  const result = await jobsTool({ action: "duty" }, ctx, box, () => false);
  const expected = await dutyViews([daemon], box, place, true);
  assert.deepEqual(JSON.parse(result.text).services, expected);
  assert.deepEqual(expected[0], { slug: "build", restart: "always", process: "listed", progress: "behind",
    reportedBySkill: { observedAt, processed: 1, source: 3 }, delivery: "unverified" });
});

test("only a coherent sample in this process lifetime can show parity", async () => {
  const state = async (fields: object) => (await dutyViews([daemon], reader({ ...report, ...fields }), place, true))[0]?.progress;
  assert.equal(await state({ processed: 3 }), "caught_up_at_sample");
  for (const fields of [{ service: "other" }, { observedAt: 0 }, { observedAt: Date.now() + 60000 },
    { processed: 4 }, { processed: -1 }, { source: null }, { source: "3" }]) assert.equal(await state(fields), "unknown");
});

test("a missing job or inaccessible Box does not imply a stopped service", async () => {
  const other = await dutyViews([daemon], reader(report, "agent:build"), place, true);
  assert.equal(other[0]?.process, "not_listed");
  assert.equal(other[0]?.progress, "unknown");
  assert.equal((await dutyViews([daemon], undefined, place, true))[0]?.process, "unknown");
});

test("no reads outside the declared scope, no restart on inspection", async () => {
  let reads = 0;
  const box = reader();
  box.readFile = async () => { reads++; throw Error("unexpected"); };
  assert.deepEqual(await dutyViews([daemon], box, { kind: "host" }, true), []);
  assert.deepEqual(await dutyViews([{ ...daemon, origin: "organisation" }, { ...daemon, slug: "../escape" }], box, place, true), []);
  const [paused] = await dutyViews([{ ...daemon, paused: true }], box, place, false);
  assert.equal(paused?.process, "listed");
  assert.equal(paused?.restart, "disabled");
  assert.equal(paused?.progress, "unknown");
  assert.equal(reads, 0);
});

test("duty cannot read through a revoked file grant or a read_file hook", async () => {
  for (const phase of ["listing", "blocked", "hook", "reading"]) {
    const box = reader();
    let grant = true, reads = 0, hooks = 0;
    const list = box.jobs, read = box.readFile;
    box.jobs = async () => {
      if (phase === "listing") grant = false;
      return list();
    };
    box.readFile = async path => {
      reads++;
      if (phase === "reading") grant = false;
      return read(path);
    };
    const context = {
      boxKind: "docker", agent: { profile: { name: "Ada" } },
      executionCheck: { current: () => true, tools: () => grant ? ["Jobs", "read_file"] : ["Jobs"] },
      offeredTools: [{ name: "Jobs" }, { name: "read_file" }],
      duty: { skills: [daemon], hooks: {
        has: (event: string, tool: string) => event === "PreToolUse" && tool === "read_file",
        run: async () => { hooks++; if (phase === "hook") grant = false; return { blocked: phase === "blocked" }; },
      } },
    } as unknown as ToolContext;
    const result = await jobsTool({ action: "duty" }, context, box, () => false);
    const [view] = JSON.parse(result.text).services;
    assert.equal(view.process, "listed");
    assert.equal(view.progress, "unknown");
    assert.equal(view.reportedBySkill, undefined);
    assert.equal(reads, phase === "reading" ? 1 : 0);
    assert.equal(hooks, phase === "listing" ? 0 : 1);
  }
});
