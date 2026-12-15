import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { personalBoxConfig } from "./personal.ts";
import { BoxManager } from "./docker.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("personal Docker configuration never inherits installation credentials, host runtime or publication overrides", () => {
  const home = tempDir("personal-config-");
  const previous = { ...process.env };
  try {
    process.env.AGENTBOX_HOME = home;
    process.env.AGENTBOX_TOKEN = "installation-fixture";
    process.env.AGENTBOX_EGRESS_RELAY = "http://installation.invalid";
    process.env.AGENTBOX_EGRESS_TOKEN = "installation-egress-fixture";
    process.env.AGENTBOX_BOXD_PUBLISH_ADDRESS = "0.0.0.0";
    const tokenFile = join(home, "personal.token");
    writeFileSync(tokenFile, "unique-personal-fixture");
    const config = personalBoxConfig({
      id: "box_fixture",
      name: "personal-fixture",
      owner: "alice",
      request: "one",
      tokenFile,
      status: "provisioning",
      createdAt: new Date().toISOString(),
    });
    const args = new BoxManager(config).runArguments();
    assert.equal(config.withHost, false);
    assert.deepEqual(config.runArgs, []);
    assert.ok(args.includes("BOXD_TOKEN=unique-personal-fixture"));
    assert.ok(args.includes("127.0.0.1::1337"));
    assert.ok(!args.join(" ").includes("installation"));
    assert.ok(!args.includes("--privileged"));
    assert.ok(!args.some((a) => a.includes("docker.sock")));
  } finally {
    process.env = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

import { personalDockerInstance } from "./personal-instance.ts";

test("Docker isolation is determined by the current deployment, including volume consumers and instance changes", async () => {
  const name = "personal-example";
  const endpoint = "http://127.0.0.1:46000";
  const image = "box-test";
  const record = { id: "box_example", name, owner: "alice", request: "one", tokenFile: "", status: "ready" as const, createdAt: "", image };
  const base = {
    name: "/" + name, image, id: "id-1", started: "start-1", state: "running", ipc: "private", pid: "", uts: "",
    privileged: false, env: ["BOXD_TOKEN"], networks: { [name + "-net"]: { NetworkID: "net-1" } },
    ports: { "1337/tcp": [{ HostIp: "127.0.0.1", HostPort: "46000" }] },
    mounts: ["work", "config"].map(suffix => ({
      Destination: "/home/box/" + (suffix === "work" ? suffix : ".config"), Name: name + "-" + suffix, Type: "volume", RW: true,
    })),
  };
  const defaults = { volume: "local 0\nlocal 0", network: "bridge id-1", ps: "id-1" };
  const query = (change = {}, inventory = {}, later = {}) => {
    const reads: Record<string, string> = { ...defaults, ...inventory };
    let count = 0;
    return personalDockerInstance(record, endpoint, async ([op]) => op === "container"
      ? JSON.stringify({ ...base, ...change, ...(count++ === 0 ? {} : later) })
      : reads[op!]!);
  };
  const first = await query();
  assert.ok(first);
  const next = await query({ started: "start-2" });
  assert.ok(next && next !== first);
  for (const change of [
    { privileged: true }, { cap: ["SYS_ADMIN"] }, { pid: "host" }, { state: "restarting" }, { image: "different" },
    { env: ["AGENTBOX_UI_TOKEN"] }, { env: ["AGENTBOX_HOST_ENABLED"] }, { networks: {} },
    { mounts: [...base.mounts, { Type: "bind" }] }, { mounts: base.mounts.map(m => ({ ...m, Name: "shared" })) },
    { ports: { "1337/tcp": [{ HostIp: "0.0.0.0", HostPort: "46000" }] } },
  ]) assert.equal(await query(change), undefined);
  for (const inventory of [{ ps: "id-1\nid-2" }, { network: "bridge id-1 id-2" }, { volume: "local 0\nlocal 2" }])
    assert.equal(await query({}, inventory), undefined);
  assert.equal(await query({}, {}, { id: "replaced" }), undefined);
});
