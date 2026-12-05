/**
 * The network for commands on this computer (INV-2391): the desktop app's own relay, whose one box
 * reaches the list Settings → 本机 keeps — the default until edited, nothing when emptied — and no
 * relay at all where the installation is not the personal desktop one and none is configured.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { identify, permitted } from "../egress/relay.ts";
import { BundleStore } from "./bundles.ts";
import { DEFAULT_HOSTS, hostEntry, hostNetwork, NOTHING, setThisComputerHosts, thisComputerHosts } from "./local-egress.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("this computer's box reaches the list and nothing else; an emptied list reaches nothing, not anywhere", () => {
  const dir = tempDir("local-egress-");
  try {
    const bundles = new BundleStore(join(dir, "bundles.json"));
    assert.deepEqual(thisComputerHosts(bundles), [...DEFAULT_HOSTS]);
    const box = { name: "this-computer", token: "b".repeat(48), get allow() { return thisComputerHosts(bundles); } };
    const options = { token: "r".repeat(48), allow: [NOTHING], boxes: [box] };
    const reach = (host: string) => permitted({ host, port: 443 }, identify(box.token, options)!.allow);
    assert.equal(reach("registry.npmjs.org"), true);
    assert.equal(reach("evil.example"), false);
    setThisComputerHosts(bundles, ["*.internal.example"]);
    assert.equal(reach("git.internal.example"), true, "an edit is read on the next connection");
    assert.equal(reach("registry.npmjs.org"), false);
    setThisComputerHosts(bundles, []);
    assert.equal(reach("registry.npmjs.org"), false, "an empty list reaches nothing");
    assert.equal(identify("someone-else".repeat(4), options), undefined, "a stream without this computer's token is nobody's");
    assert.equal(hostEntry("https://GitHub.com/org/repo"), "github.com");
    for (const bad of ["", "a b", "x;y", NOTHING, "http://"]) assert.equal(hostEntry(bad), undefined, bad);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no relay configured: the desktop app runs its own; anything else has none, as before", async () => {
  const lines: string[] = [];
  const none = hostNetwork({ configured: undefined, personal: false, hosts: () => [], log: line => lines.push(line) });
  assert.equal(await none.relay, undefined);
  assert.equal(await none.egress, undefined);
  const own = hostNetwork({ configured: undefined, personal: true, hosts: () => ["github.com"], log: line => lines.push(line) });
  const relay = await own.relay;
  assert.match(relay?.relay ?? "", /^127\.0\.0\.1:\d+$/, lines.join("\n"));
  const egress = await own.egress;
  assert.ok(egress !== undefined && egress.port > 0, "host processes get a proxy port to reach");
  egress.close();
  relay?.close?.();
  const configured = hostNetwork({ configured: { relay: "10.0.0.2:8790", token: "c".repeat(32) }, personal: true, hosts: () => [], log: () => {} });
  assert.deepEqual(await configured.relay, { relay: "10.0.0.2:8790", token: "c".repeat(32) }, "an operator's relay is used as it was");
  (await configured.egress)?.close();
});
