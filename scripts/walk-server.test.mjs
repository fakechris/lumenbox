/**
 * What the release walk's server may see of the machine it runs on (INV-2882). The walk is an environment built from nothing;
 * `docker` is on PATH, and on a machine with a real box the host listed "The box can be updated" in the walk's own ledger.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CONTAINER } from "../src/box/docker.ts";
import { WALK_BOX, walkEnv } from "./lib/walk-server.mjs";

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
