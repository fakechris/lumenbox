/** The one box-update sequence (INV-1538): wait for work, recreate keeping volumes, verify, go back by image id. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { applyUpdate, imageState, needsBoxUpgrade, updateAdvice, type ImageState, type UpdateDeps } from "./box-update.ts";
import type { DockerRunner } from "./box-network.ts";
import { BoxManager, RecreateRefusedError } from "./docker.ts";

const OLD: ImageState = { runningRef: "fakechris/lumenbox:0.3.9", runningId: "sha256:old0000000000000", containerId: "c-old", expectedRef: "fakechris/lumenbox:0.3.10", expectedId: "sha256:new", available: true, needsPull: false };

function fake(overrides: Partial<{ state: ImageState | ImageState[]; busy: string[][]; verify: (string | Error | undefined)[]; recreateFails: number; recreateError: Error }> = {}) {
  const recreated: (string | undefined)[] = [];
  const said: string[] = [];
  let backedUp = false;
  const busy = overrides.busy ?? [[]];
  const verify = overrides.verify ?? [undefined];
  const states = [...(Array.isArray(overrides.state) ? overrides.state : [overrides.state ?? OLD])];
  let failures = overrides.recreateFails ?? 0;
  const deps: UpdateDeps = {
    state: async () => states.length > 1 ? states.shift()! : states[0]!,
    busy: async () => busy.length > 1 ? busy.shift()! : busy[0]!,
    recreate: async image => { recreated.push(image); if (failures-- > 0) throw overrides.recreateError ?? new Error("pull failed"); return { containerName: "agentbox-box", state: "running" } as never; },
    verify: async () => { const v = verify.length > 1 ? verify.shift() : verify[0]; if (v instanceof Error) throw v; return v; },
    backup: async () => { backedUp = true; return ["work.tar", "config.tar"]; },
    onOutput: line => said.push(line),
    sleep: async () => {},
  };
  return { deps, recreated, said, backedUp: () => backedUp };
}

test("nothing to do when the box already runs the expected image, unless forced", async () => {
  const f = fake({ state: { ...OLD, available: false } });
  assert.equal((await applyUpdate(f.deps)).outcome, "current");
  assert.deepEqual(f.recreated, []);
  assert.equal((await applyUpdate(f.deps, { force: true })).outcome, "updated", "box up --recreate forces it");
});

test("work in flight: an update waits rather than interrupting, or waits it out when asked to", async () => {
  const now = fake({ busy: [["1 turn(s) in progress"]] });
  const waiting = await applyUpdate(now.deps);
  assert.deepEqual([waiting.outcome, waiting.busy], ["waiting", ["1 turn(s) in progress"]]);
  assert.deepEqual(now.recreated, [], "nothing was recreated");
  const idle = fake({ busy: [["job j1: npm test"], ["job j1: npm test"], []] });
  const touched: number[] = [];
  const done = await applyUpdate({ ...idle.deps, recreate: async (image, out) => { touched.push(idle.recreated.length); return idle.deps.recreate(image, out); } },
    { whenIdle: true, beforeRecreate: () => touched.push(-1) });
  assert.equal(done.outcome, "updated", "waited until the job ended, then updated");
  assert.deepEqual(idle.recreated, [undefined]);
  assert.deepEqual(touched, [-1, 0], "the box is said to be changing only once the wait is over, just before the re-create (INV-2953)");
  let clock = 0;
  const forever = fake({ busy: [["job j2: sleep"]] });
  let changed = false;
  const timedOut = await applyUpdate({ ...forever.deps, now: () => (clock += 60_000) }, { whenIdle: true, maxWaitMs: 5 * 60_000, beforeRecreate: () => { changed = true; } });
  assert.equal(timedOut.outcome, "waiting", "the wait has an end");
  assert.equal(changed, false, "a wait that ran out never changed the box");
});

test("no backup unless asked; the volumes are not touched by an update", async () => {
  const plain = fake();
  await applyUpdate(plain.deps);
  assert.equal(plain.backedUp(), false);
  const asked = fake();
  await applyUpdate(asked.deps, { backup: true });
  assert.equal(asked.backedUp(), true);
});

test("a box that comes back broken goes back to the image it had, by id; when that fails too, it says so", async () => {
  const broken = fake({ verify: ["the browser could not be driven", undefined] });
  const rolled = await applyUpdate(broken.deps);
  assert.equal(rolled.outcome, "rolled_back");
  assert.deepEqual(broken.recreated, [undefined, "sha256:old0000000000000"], "back to the old image id, not a :previous tag");
  assert.match(rolled.detail, /browser could not be driven.*back on the image it had/);
  const unreachable = fake({ verify: [new Error("the box is not running"), undefined] });
  assert.equal((await applyUpdate(unreachable.deps)).outcome, "rolled_back", "a box that cannot be connected to is broken, and goes back");
  const worse = fake({ verify: ["no", "still no"] });
  assert.equal((await applyUpdate(worse.deps)).outcome, "failed");
  const pullFails = fake({ recreateFails: 1 });
  const afterPull = await applyUpdate(pullFails.deps);
  assert.deepEqual([afterPull.outcome, pullFails.recreated], ["failed", [undefined]], "an image that never arrived leaves the running box alone: nothing to go back to (INV-2801)");
  assert.match(afterPull.detail, /left untouched/);
  const lost = fake({ recreateFails: 1, state: [OLD, { ...OLD, runningRef: undefined, runningId: undefined, containerId: undefined, available: false, needsPull: true }] });
  const afterLoss = await applyUpdate(lost.deps);
  assert.deepEqual([afterLoss.outcome, lost.recreated], ["rolled_back", [undefined, "sha256:old0000000000000"]], "a recreate that took the container down still goes back");
  // `box up --recreate` on the image it already runs: the old container is gone and the new one, of the same image, did not
  // come up. Same image id, another container: not "left untouched", and it goes back (INV-2822).
  const sameImage = fake({ recreateFails: 1, state: [{ ...OLD, available: false }, { ...OLD, available: false, containerId: "c-new" }] });
  const afterSameImage = await applyUpdate(sameImage.deps, { force: true });
  assert.deepEqual([afterSameImage.outcome, sameImage.recreated], ["rolled_back", [undefined, "sha256:old0000000000000"]]);
  assert.doesNotMatch(afterSameImage.detail, /left untouched/);
  const platformMessage = "Cannot start image image:1: its platform is linux/arm64, but the Docker server platform is linux/amd64.";
  const refused = fake({ recreateFails: 1, recreateError: new RecreateRefusedError(platformMessage) });
  const afterRefusal = await applyUpdate(refused.deps);
  assert.equal(afterRefusal.outcome, "failed");
  assert.ok(afterRefusal.detail.includes(platformMessage));
  assert.deepEqual(refused.recreated, [undefined], "a refusal before removal must not recreate the working box as a rollback");
  const fresh = fake({ state: { expectedRef: "fakechris/lumenbox:0.3.10", available: false, needsPull: true }, verify: ["no"] });
  assert.equal((await applyUpdate(fresh.deps, { force: true })).outcome, "failed", "no box before: nothing to go back to");
});

test("a person who chose Update now is not made to wait, and a refusal says how to go on (INV-1551)", async () => {
  const busy = fake({ busy: [["job j1: npm test"]] });
  assert.equal((await applyUpdate(busy.deps, { interrupt: true })).outcome, "updated", "interrupt does not wait");
  const refused = await applyUpdate(fake({ busy: [["job j1: npm test"]] }).deps);
  assert.match(refused.detail, /not updated.*Update now/, "the refusal names the way forward");
});

/** A Docker that answers what imageState asks of it; `undefined` is a command that fails. */
function dockerSaying(answers: { running?: string; imageId?: string; imagePlatform?: string; server?: string }): DockerRunner {
  const answer = (value: string | undefined) => value === undefined ? Promise.reject(new Error("docker failed")) : Promise.resolve(value);
  return async args => {
    if (args[0] === "inspect") return answer(answers.running);
    if (args[0] === "image" && args.includes("{{.Id}}")) return answer(answers.imageId);
    if (args[0] === "image" && args.includes("{{.Os}}/{{.Architecture}}")) return answer(answers.imagePlatform);
    if (args[0] === "version") return answer(answers.server);
    throw new Error(`unexpected docker ${args.join(" ")}`);
  };
}

test("an expected image that is here but made for another platform has to be pulled, like a missing one (INV-2896)", async () => {
  const manager = new BoxManager({ containerName: "agentbox-box", image: "fakechris/lumenbox:0.4.28", token: "t", host: "127.0.0.1", boxdPort: 0, displayWidth: 1280, displayHeight: 800, runArgs: [] });
  const running = "fakechris/lumenbox:0.4.25|sha256:running";
  const state = (answers: Parameters<typeof dockerSaying>[0]) => imageState(manager, dockerSaying({ running, ...answers }));

  const fits = await state({ imageId: "sha256:expected", imagePlatform: "linux/arm64", server: "linux/arm64" });
  const named = await imageState(manager, dockerSaying({ running: `${running}|c0ffee`, imageId: "sha256:expected", imagePlatform: "linux/arm64", server: "linux/arm64" }));
  assert.equal(named.containerId, "c0ffee", "the container is read with its image, so a failed recreate can tell it was replaced (INV-2822)");
  assert.deepEqual([fits.available, fits.needsPull], [true, false], "the right platform is ready as it is");

  const wrong = await state({ imageId: "sha256:expected", imagePlatform: "linux/amd64", server: "linux/arm64" });
  assert.deepEqual([wrong.available, wrong.needsPull], [true, true], "the tag is here but cannot start here: an update, and a download first");
  assert.equal(wrong.expectedId, "sha256:expected", "the image on disk is still named, not hidden");

  const absent = await state({ server: "linux/arm64" });
  assert.deepEqual([absent.available, absent.needsPull], [true, true], "not here at all");

  for (const unreadable of [{ server: "linux/arm64" }, { imagePlatform: "linux/amd64" }, { imagePlatform: "", server: "linux/arm64" }, { imagePlatform: "linux/amd64", server: "  " }]) {
    const unknown = await state({ imageId: "sha256:expected", ...unreadable });
    assert.equal(unknown.needsPull, false, `a platform that cannot be read is no mismatch: ${JSON.stringify(unreadable)}`);
  }

  const noBox = await imageState(manager, dockerSaying({ imageId: "sha256:expected", imagePlatform: "linux/amd64", server: "linux/arm64" }));
  assert.deepEqual([noBox.available, noBox.needsPull, noBox.runningId], [false, true, undefined], "with no box, a wrong-platform image is still not startable");

  const said = fake({ state: { ...OLD, needsPull: true } });
  await applyUpdate(said.deps);
  assert.ok(said.said.some(line => line.startsWith("pulling and recreating the box")), "the update says it is pulling first");
});

test("only incompatible old boxes need attention, and an older host cannot replace a newer-only daemon", async () => {
  for (const health of [undefined, {}, { protocol: 1 }, { protocol: 2 }, { protocol: 2, protocolMin: 1 }]) {
    const state = updateAdvice(OLD, health);
    assert.equal(state.available, true);
    assert.equal(needsBoxUpgrade(state), false);
  }
  assert.equal(needsBoxUpgrade(updateAdvice(OLD, { protocol: 0 })), true);
  const ahead = updateAdvice({ ...OLD, expectedVersion: "0.5.2", runningVersion: "0.5.10" }, { protocol: 1 });
  assert.equal(ahead.available, false);
  assert.equal((await applyUpdate(fake({ state: ahead }).deps)).outcome, "current");
  const config = fake({ state: { ...ahead, needsPull: true } });
  const result = await applyUpdate(config.deps, { force: true });
  assert.ok(result.status);
  assert.deepEqual(config.recreated, [OLD.runningId]);
  assert.ok(!config.said.join(" ").includes("pulling"));
  const future = updateAdvice(OLD, { protocol: 2, protocolMin: 2 });
  assert.equal(future.available, false);
  const f = fake({ state: future });
  assert.equal((await applyUpdate(f.deps, { force: true })).outcome, "failed");
  assert.deepEqual(f.recreated, []);
});
