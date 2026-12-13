/**
 * Tests for where a box comes from.
 *
 * The point of these is the seam itself: the core must be able to reach a box it did not
 * start, on a machine with no Docker, because that is what every deployment other than a
 * developer's laptop looks like.
 */

import { test } from "node:test";
import { assertCompatible } from "./client.ts";
import { BOXD_PROTOCOL, BOXD_PROTOCOL_MIN } from "../protocol/index.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AttachedBoxProvisioner,
  DockerBoxProvisioner,
  resolveBoxProvisioner,
} from "./provisioner.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** A home with a token in it, so the token file path is exercised too. */
function withTokenFile(token: string): void {
  const home = tempDir("agentbox-prov-");
  process.env.AGENTBOX_HOME = home;
  writeFileSync(join(home, "token"), `${token}\n`, "utf8");
  delete process.env.AGENTBOX_TOKEN;
}

test("a URL selects the attached provisioner, with no Docker involved", async () => {
  withTokenFile("token-from-file");
  process.env.AGENTBOX_TOKEN = "token-for-their-box";
  process.env.AGENTBOX_BOXD_URL = "http://box.agentbox.svc:1337";

  const provisioner = resolveBoxProvisioner();
  assert.equal(provisioner.kind, "attached");
  assert.match(provisioner.label, /box\.agentbox\.svc:1337/);
  assert.deepEqual(await provisioner.endpoint(), {
    baseUrl: "http://box.agentbox.svc:1337",
    token: "token-for-their-box",
  });
});

test("attaching never sends this machine's own box key to somebody else's URL", async () => {
  // This test used to assert the opposite, which is how the leak survived: attaching read
  // the local token file and sent that key, in full, to whatever URL was typed. Attaching
  // is by definition talking to a box this process does not run, so the local key is both
  // wrong for the endpoint and ours to protect. Refusing is the honest outcome — a token
  // cannot be invented for somebody else's box — and the message says which variable to set.
  withTokenFile("this-machines-own-key");
  delete process.env.AGENTBOX_TOKEN;
  process.env.AGENTBOX_BOXD_URL = "http://someone-elses-box.example:1337";

  assert.throws(() => resolveBoxProvisioner(), /AGENTBOX_TOKEN/);
});

test("no URL falls back to Docker", () => {
  withTokenFile("token-from-file");
  delete process.env.AGENTBOX_BOXD_URL;

  const provisioner = resolveBoxProvisioner();
  assert.equal(provisioner.kind, "docker");
  assert.match(provisioner.label, /docker \(/);
});

test("a trailing slash does not become a double slash in every request path", async () => {
  const provisioner = new AttachedBoxProvisioner({
    baseUrl: "http://box:1337/",
    token: "t",
  });
  assert.equal((await provisioner.endpoint()).baseUrl, "http://box:1337");
});

test("attaching without a token fails immediately, not on the first tool call", () => {
  const home = tempDir("agentbox-prov-empty-");
  process.env.AGENTBOX_HOME = home;
  delete process.env.AGENTBOX_TOKEN;

  assert.throws(
    () => new AttachedBoxProvisioner({ baseUrl: "http://box:1337" }),
    /No box token/
  );
});

test("the Docker provisioner reports no endpoint rather than throwing", async () => {
  // What a machine with no engine, or no container yet, looks like. The caller says
  // "box unavailable" once; it does not need to tell those apart.
  const provisioner = new DockerBoxProvisioner({
    containerName: "agentbox-does-not-exist",
    image: "agentbox/box:latest",
    boxdPort: 0,
    token: "t".repeat(20),
    host: "127.0.0.1",
    displayWidth: 1280,
    displayHeight: 800,
    runArgs: [],
  });

  assert.equal(await provisioner.endpoint(), undefined);
  assert.equal(provisioner.image, "agentbox/box:latest");
});

test("announced disjoint protocols direct the user to upgrade the correct side", () => {
  // `box down` + `box up` restarts the existing container, so a box this host can
  // recreate has to say so. A URL cannot recreate anything, and must not suggest it.
  const older = () => assertCompatible({ protocol: BOXD_PROTOCOL_MIN - 1 } as never, "the box", true);
  assert.throws(older, /older than this host/);
  assert.throws(older, /--recreate/);
  assert.throws(older, /box down.*will not fix this/s);

  const remote = () => assertCompatible({ protocol: 0 } as never, "the box", false);
  assert.throws(remote, /older than this host/);
  assert.throws(remote, /whoever runs it must upgrade/);
  assert.throws(remote, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /--recreate/);
    return true;
  });

  assert.throws(() => assertCompatible({ protocol: 2, protocolMin: 2 } as never, "future", true), /Upgrade this app/);
  assert.doesNotThrow(() => assertCompatible({ protocol: 2, protocolMin: 1 } as never, "dual", true));
  // Missing, current, and newer all connect. NaN is not an announced number.
  for (const health of [{}, { protocol: BOXD_PROTOCOL_MIN }, { protocol: BOXD_PROTOCOL }, { protocol: BOXD_PROTOCOL + 1 }, { protocol: Number.NaN }]) {
    assert.doesNotThrow(() => assertCompatible(health as never, "the box", true));
  }
});

test("a placed pod is told to recreate; a URL is told the daemon is too old", async () => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: true, protocol: 0, version: "old", display: "" }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await assert.rejects(new AttachedBoxProvisioner({ baseUrl, token: "t", canRecreate: true }).connect(), /--recreate/);
    const remote = new AttachedBoxProvisioner({ baseUrl, token: "t" });
    await assert.rejects(remote.connect(), /whoever runs it must upgrade/);
    await assert.rejects(remote.connect(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /--recreate/);
      return true;
    });
    assert.equal(remote.observedIdentity?.protocol, 0);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
