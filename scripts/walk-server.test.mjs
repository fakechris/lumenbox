/**
 * What the release walk's server may see of the machine it runs on (INV-2882). The walk is an environment built from nothing;
 * `docker` is on PATH, and on a machine with a real box the host listed "The box can be updated" in the walk's own ledger.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_CONTAINER } from "../src/box/docker.ts";
import { startFixture, WALK_BOX, walkEnv } from "./lib/walk-server.mjs";

test("the walk's host asks Docker about a box that exists nowhere, never about the installation's own", () => {
  const env = walkEnv("/tmp/home", "en", "/tmp/root");
  assert.equal(env.AGENTBOX_CONTAINER, WALK_BOX);
  assert.notEqual(env.AGENTBOX_CONTAINER, DEFAULT_CONTAINER);
});

test("the walk's environment still carries nothing of the operator's own", () => {
  const env = walkEnv("/tmp/home", "zh", "/tmp/root");
  assert.equal(env.HOME, "/tmp/home");
  assert.ok(!("AGENTBOX_TOKEN" in env) && !("AGENTBOX_BOXD_URL" in env), "no token or box address reaches the fixture");
});

test("stopping an isolated walk fixture removes its process exit hook", async t => {
  const root = mkdtempSync(join(tmpdir(), "walk-stop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fixture = join(root, "fixture.mjs");
  writeFileSync(fixture, 'console.log(JSON.stringify({base: "fixture"})); setInterval(() => {}, 1000);');
  const before = process.listenerCount("exit");
  const server = await startFixture({ root, fixture, lang: "en" });
  await server.stop();
  assert.equal(process.listenerCount("exit"), before);
});
