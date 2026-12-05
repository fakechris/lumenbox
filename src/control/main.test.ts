/**
 * Tests for control-plane assembly: `startControlPlane` wiring options and environment into an
 * allocator, gateway and store.
 *
 * The kubernetes path is exercised with an injected in-memory `KubeApi` (a smaller twin of the
 * one in kubernetes.test.ts — duplicated deliberately, because one test file importing another
 * re-runs the imported file's tests in this process). The point here is not allocation semantics
 * but assembly: that `--allocator kubernetes` constructs a working allocator, and that
 * `AGENTBOX_K8S_NAMESPACE` reaches it, since the namespace is encoded in every box address.
 */

import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_NAMESPACE } from "./kubernetes.ts";
import { type RunningControlPlane, startControlPlane } from "./main.ts";
import { fakeKubeApi } from "./testing/fake-kube.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

async function withControlPlane(
  env: Record<string, string | undefined>,
  fn: (plane: RunningControlPlane) => Promise<void>
): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const dir = tempDir("agentbox-main-");
  let plane: RunningControlPlane | undefined;
  try {
    plane = await startControlPlane({
      // Port 0: the OS picks, and no test ever fights another for a port.
      port: 0,
      host: "127.0.0.1",
      allocator: "kubernetes",
      image: "agentbox/box:test",
      kubeApi: fakeKubeApi().api,
      users: "admin:pw:default",
      statePath: dir,
      sweepSeconds: 0,
      out: () => {},
    });
    await fn(plane);
  } finally {
    await plane?.close();
    rmSync(dir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("startControlPlane assembles the kubernetes allocator and honours AGENTBOX_K8S_NAMESPACE", async () => {
  await withControlPlane({ AGENTBOX_K8S_NAMESPACE: "fleet" }, async plane => {
    assert.equal(plane.allocator.kind, "kubernetes");
    assert.match(plane.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(plane.collector, undefined, "sweepSeconds: 0 disables the collector");

    // The env var reached the allocator: the namespace is encoded in the box's address.
    const tenant = plane.store.upsertTenant({ name: "acme" });
    const handle = await plane.allocator.allocate(tenant.id, { image: "agentbox/box:test" });
    assert.equal(handle.boxdUrl, `http://${handle.externalId}.fleet.svc:1337`);
  });
});

test("the namespace defaults when AGENTBOX_K8S_NAMESPACE is unset", async () => {
  await withControlPlane({ AGENTBOX_K8S_NAMESPACE: undefined }, async plane => {
    const tenant = plane.store.upsertTenant({ name: "acme" });
    const handle = await plane.allocator.allocate(tenant.id, { image: "agentbox/box:test" });
    assert.equal(handle.boxdUrl, `http://${handle.externalId}.${DEFAULT_NAMESPACE}.svc:1337`);
  });
});

test("the packaged deployment gets its token key from a Secret, and a start says which key it got (INV-579)", async () => {
  // Part one: the manifest. When AGENTBOX_CONTROL_KEY is unset the control plane mints a key onto
  // the same PVC as the database, so on Kubernetes the encryption protects nothing a snapshot
  // does not already carry. This secretRef is not `optional:` on purpose.
  const manifest = readFileSync(new URL("../../deploy/kubernetes/control-plane.yaml", import.meta.url), "utf8");
  const ref = manifest.indexOf("name: agentbox-control-key");
  assert.ok(ref > 0, "control-plane.yaml pulls in the agentbox-control-key Secret");
  assert.ok(
    !/name: agentbox-control-key\s*\n\s*optional: true/.test(manifest),
    "and requires it, unlike the users Secret — a key cannot be fixed after the tokens are encrypted with the wrong one"
  );
  const readme = readFileSync(new URL("../../deploy/kubernetes/README.md", import.meta.url), "utf8");
  assert.ok(readme.includes("create secret generic agentbox-control-key"), "and the README says how to make it");

  // Part two: what a start says. Not silent either way — an operator should be able to read one
  // line and know whether the tokens' key is on the same disk as the tokens.
  const home = tempDir("agentbox-key-");
  const previous = process.env.AGENTBOX_CONTROL_KEY;
  delete process.env.AGENTBOX_CONTROL_KEY;
  const lines: string[] = [];
  let running: RunningControlPlane | undefined;
  try {
    running = await startControlPlane({ host: "127.0.0.1", port: 0, allocator: "compose", image: "agentbox/box:latest", statePath: home, sweepSeconds: 0, out: line => lines.push(line) });
    assert.ok(lines.some(line => /key .*a copy of that directory is a copy of every stored token/.test(line)), "the default start warns");
    await running.close();
    running = undefined;

    lines.length = 0;
    process.env.AGENTBOX_CONTROL_KEY = "bb".repeat(32);
    running = await startControlPlane({ host: "127.0.0.1", port: 0, allocator: "compose", image: "agentbox/box:latest", statePath: join(home, "env"), sweepSeconds: 0, out: line => lines.push(line) });
    assert.ok(lines.some(line => line.includes("AGENTBOX_CONTROL_KEY (not on disk)")), "and a configured one is confirmed rather than assumed");
  } finally {
    await running?.close();
    if (previous === undefined) delete process.env.AGENTBOX_CONTROL_KEY;
    else process.env.AGENTBOX_CONTROL_KEY = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
