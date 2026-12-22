/** Run the real stable/current clients and daemon images on disposable Docker volumes.
 * Usage: node --experimental-transform-types scripts/box-version-matrix.mjs <stable checkout> <current image> <report> */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BoxManager } from "../src/box/docker.ts";
import { applyUpdate, dockerUpdateDeps, updateAdvice } from "../src/box/box-update.ts";
import { verifyBox } from "../src/box/preflight.ts";
import { BoxClient, assertCompatible } from "../src/box/client.ts";

// The release a user upgrades from: v0.5.17's commit, and its Box image as its release notes list it.
const stableCommit = "0eb163b93f11c06094176c63d0eebe8d9f15fd44";
const published = "fakechris/lumenbox@sha256:83691d50927ef04a38779033ce6152a78c243bee7267cedd25d809895faa67d7";
const [checkout, candidate, report, local] = process.argv.slice(2);
assert.ok(checkout && candidate && report);
if (local) assert.ok(!process.env.CI && /^p1-local-[a-z0-9.-]+:old$/.test(local));
const stable = local ?? published;
const git = dir => execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
assert.equal(git(checkout), stableCommit);
const stableClient = await import(pathToFileURL(resolve(checkout, "src/box/client.ts")));
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
if (!local) docker("pull", published);
const imageId = ref => docker("image", "inspect", "--format", "{{.Id}}", ref);
const oldId = imageId(stable), newId = imageId(candidate);
assert.notEqual(oldId, newId);
const containerName = "box-matrix-" + randomUUID();
const token = randomUUID();
const config = { containerName, token, host: "127.0.0.1", boxdPort: 0, isolated: true,
  displayWidth: 1280, displayHeight: 800, runArgs: [] };
const original = new BoxManager({ ...config, image: stable });
const target = new BoxManager({ ...config, image: candidate });
const inspect = key => docker("inspect", "--format", "{{." + key + "}}", containerName);
const results = { stable, candidate, combinations: [], checks: [], runtime: local ? "local daemon overlay" : "published baseline" };
const save = () => writeFileSync(report, JSON.stringify(results, null, 2) + "\n");
const check = label => { results.checks.push(label); console.log(label); save(); };
const version = dir => JSON.parse(readFileSync(join(dir, "package.json"))).version;
const currentCommit = git(".");
const home = mkdtempSync(join(tmpdir(), "box-matrix-"));
process.env.AGENTBOX_HOME = home;

let oldCapabilities;
async function exercise(legacy, image) {
  const host = legacy ? stableClient : { BoxClient, assertCompatible };
  const baseUrl = (await target.status()).boxdUrl;
  assert.ok(baseUrl);
  const client = new host.BoxClient({ baseUrl, token });
  const dir = legacy ? checkout : ".";
  const clientDigest = "sha256:" + createHash("sha256").update(readFileSync(join(dir, "src/box/client.ts"))).digest("hex");
  const row = { host: { version: version(dir), commit: legacy ? stableCommit : currentCommit, clientDigest },
    image: inspect("Image"), result: "failed" };
  results.combinations.push(row);
  save();
  const health = await client.health();
  Object.assign(row, { box: health.build, protocol: health.protocol, selected: client.identity?.selectedProtocol ?? null,
    capabilities: health.capabilities ?? null });
  save();
  assert.equal(row.image, image);
  assert.equal(health.build.commit, image === oldId ? stableCommit : currentCommit);
  host.assertCompatible(health, "matrix");
  if (!legacy) assert.equal(row.selected, 1);
  // Both advertise what they can do since v0.5.11; the current Box keeps every capability the one it replaces had.
  assert.ok(health.capabilities.includes("fs.upload-part"));
  if (image === oldId) oldCapabilities = health.capabilities;
  else for (const capability of oldCapabilities ?? []) assert.ok(health.capabilities.includes(capability), `the new Box still offers ${capability}`);
  assert.ok(Array.isArray((await client.jobs()).jobs));
  if (!legacy) {
    const upload = await client.uploadPart({ path: "/home/box/work/matrix.txt", id: "12345678", offset: 0, base64: "b2s=", done: true });
    assert.equal(upload.size, 2);
  }
  assert.equal((await client.exec("printf matrix")).stdout, "matrix");
  if (image === newId && !legacy) {
    const response = await fetch(baseUrl + "/jobs", { method: "POST",
      headers: { authorization: "Bearer " + token, "x-lumenbox-protocol": "9999" }, body: "{}" });
    assert.equal(response.status, 400);
  }
  row.result = "passed";
  save();
  return client;
}

const markers = ["work", ".config"].map(dir => "/home/box/" + dir + "/.matrix");
function checkVolumes() {
  for (const path of markers) assert.equal(docker("exec", containerName, "cat", path), containerName);
}

try {
  await original.up();
  const id = inspect("Id");
  const first = await exercise(false, oldId);
  for (const path of markers) docker("exec", "--user", "box", containerName, "sh", "-c", 'echo "$1" > "$2"', "marker", containerName, path);
  const reuse = await new BoxManager({ ...config, image: candidate }).up({ onOutput: line => assert.doesNotMatch(line, /pulling|removing existing container/) });
  assert.equal(reuse.status.state, "running");
  assert.equal(inspect("Id"), id);
  check("App-only reconnect preserved the running container");
  let inject = true;
  const deps = dockerUpdateDeps(target, {
    busy: async () => (await (await target.connect()).jobs()).jobs.filter(job => job.running).map(job => job.job_id),
    verify: async () => {
      const client = await target.connect();
      if (inject) {
        assert.equal(inspect("Image"), newId);
        inject = false;
        docker("stop", "-t", "1", containerName);
      }
      return verifyBox(client);
    },
    onOutput: () => {},
  });
  const job = await first.exec("sleep 20", { foregroundMs: 100 });
  assert.ok(job.still_running);
  const waiting = await applyUpdate(deps);
  assert.equal(waiting.outcome, "waiting");
  assert.ok(waiting.busy.includes(job.still_running.job_id));
  assert.equal(inspect("Id"), id);
  check("Running job deferred recreation");
  const restored = await applyUpdate(deps, { whenIdle: true, pollMs: 1000, maxWaitMs: 60000 });
  assert.equal(restored.outcome, "rolled_back", restored.detail);
  assert.equal(inject, false);
  assert.equal(inspect("Image"), oldId);
  checkVolumes();
  check("Stopped candidate failed verification, old daemon and both volumes recovered");
  const updated = await applyUpdate(deps);
  assert.equal(updated.outcome, "updated", updated.detail);
  await exercise(true, newId);
  await exercise(false, newId);
  checkVolumes();
  const state = updateAdvice({ ...await deps.state(), available: true, runningVersion: "1.0.1", expectedVersion: "1.0.0" }, { protocol: 1 });
  const before = inspect("Id");
  assert.equal((await applyUpdate({ ...deps, state: async () => state })).outcome, "current");
  assert.equal(inspect("Id"), before);
  check("A simulated older recommendation left the upgraded container in place");
} finally {
  save();
  try { await original.down({ remove: true }); }
  finally {
    rmSync(home, { recursive: true, force: true });
    docker("volume", "rm", containerName + "-work", containerName + "-config");
  }
}
