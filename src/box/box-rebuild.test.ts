/** Rebuild (INV-2732): same image by id, volumes kept, said before, confirmed, refused while a job runs. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { REBUILD_KEEPS_AND_LOSES, type RebuildDeps, rebuildBox } from "./box-rebuild.ts";
import type { ImageState } from "./box-update.ts";
import type { Preflight } from "./preflight.ts";

// A newer image is on this machine: a rebuild still uses the one the box runs.
const RUNNING: ImageState = { runningRef: "fakechris/lumenbox:0.4.21", runningId: "sha256:running000000", expectedRef: "fakechris/lumenbox:0.4.22", expectedId: "sha256:newer", available: true, needsPull: false };
const QUIET: Preflight = { runningJobs: [], strayFiles: [], moreStrayFiles: false };

function fake(overrides: Partial<{ state: ImageState; preflight: Preflight; verify: string | undefined; recreateError: Error }> = {}) {
  const recreated: string[] = [];
  const said: string[] = [];
  const deps: RebuildDeps = {
    state: async () => overrides.state ?? RUNNING,
    preflight: async () => overrides.preflight ?? QUIET,
    recreate: async image => {
      recreated.push(image);
      if (overrides.recreateError !== undefined) throw overrides.recreateError;
      return { containerName: "agentbox-box", state: "running" } as never;
    },
    verify: async () => overrides.verify,
    onOutput: line => said.push(line),
  };
  return { deps, recreated, said };
}

test("a rebuild says what it keeps and loses, and does nothing until confirmed", async () => {
  const f = fake({ preflight: { ...QUIET, strayFiles: ["/home/box/report.pdf"] } });
  const answer = await rebuildBox(f.deps, { confirmed: false });
  assert.equal(answer.outcome, "confirm");
  assert.deepEqual(f.recreated, [], "nothing was recreated");
  assert.equal(f.said[0], REBUILD_KEEPS_AND_LOSES, "said before anything else");
  assert.match(REBUILD_KEEPS_AND_LOSES, /Kept: \/home\/box\/work and \/home\/box\/\.config/);
  assert.match(answer.detail, /\/home\/box\/report\.pdf/, "what it found that would be lost is named");
});

test("a rebuild is refused while a job runs, confirmed or not", async () => {
  const busy = fake({ preflight: { ...QUIET, runningJobs: [{ id: "j1", command: "npm test" }] } });
  const answer = await rebuildBox(busy.deps, { confirmed: true });
  assert.equal(answer.outcome, "busy");
  assert.match(answer.detail, /j1\s+npm test/);
  assert.deepEqual(busy.recreated, []);
});

test("confirmed, it recreates on the image the box runs, by id, and checks what came back", async () => {
  const ok = fake();
  const done = await rebuildBox(ok.deps, { confirmed: true });
  assert.equal(done.outcome, "rebuilt");
  assert.deepEqual(ok.recreated, ["sha256:running000000"], "the running image, not the newer one on disk");
  const broken = fake({ verify: "the browser could not be driven" });
  const failed = await rebuildBox(broken.deps, { confirmed: true });
  assert.equal(failed.outcome, "failed");
  assert.match(failed.detail, /browser could not be driven/);
  const unreachable = fake({ preflight: { ...QUIET, unknown: "the box is not running" } });
  assert.equal((await rebuildBox(unreachable.deps, { confirmed: true })).outcome, "rebuilt", "a box too broken to inspect is the one a rebuild repairs");
  const refused = fake({ recreateError: new Error("pull failed") });
  assert.equal((await rebuildBox(refused.deps, { confirmed: true })).outcome, "failed");
});

test("no box, nothing to rebuild", async () => {
  const none = fake({ state: { expectedRef: "fakechris/lumenbox:0.4.22", available: false, needsPull: true } });
  const answer = await rebuildBox(none.deps, { confirmed: true });
  assert.equal(answer.outcome, "no-box");
  assert.deepEqual([none.recreated, none.said], [[], []]);
});
