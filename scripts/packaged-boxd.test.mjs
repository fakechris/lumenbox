/**
 * The box daemon in the packaged app (INV-2390): the packing rule this repository has carries the
 * bundle at the path the code starts it from, and the release check finds it — or says it is
 * missing — in a built app, and starts what it found headless. 0.4.15 packed none.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { boxdBundleRelative, packagedBundles, packingProblem, startsHeadless } from "./packaged-boxd.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("this repository packs the daemon where the code starts it from, and a packing that drops it is refused", () => {
  const relative = boxdBundleRelative(root);
  assert.equal(relative, "docker/box/boxd.cjs");
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const dist = readFileSync(join(root, "scripts/dist.mjs"), "utf8");
  assert.equal(packingProblem(manifest, dist, relative), undefined);

  const without = { ...manifest, build: { ...manifest.build, files: manifest.build.files.filter(entry => entry !== relative) } };
  assert.match(packingProblem(without, dist, relative) ?? "", /does not name docker\/box\/boxd\.cjs/, "the 0.4.15 packing");
  const asar = { ...manifest, build: { ...manifest.build, asar: true } };
  assert.match(packingProblem(asar, dist, relative) ?? "", /asar/);
  const dropped = { ...manifest, build: { ...manifest.build, files: [...manifest.build.files, "!docker/**"] } };
  assert.match(packingProblem(dropped, dist, relative) ?? "", /excludes it again/);
  assert.match(packingProblem(manifest, dist.replace('["run", "build:boxd"]', '["run", "nothing"]'), relative) ?? "", /does not build the daemon/);
});

test("a built app is read where the code looks, a zip without the daemon is named, and what is found starts headless", async t => {
  const dist = mkdtempSync(join(tmpdir(), "inv2390-dist-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  const app = join(dist, "mac-arm64", "LumenBox.app", "Contents", "Resources", "app");
  mkdirSync(join(app, "docker", "box"), { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ version: "9.9.9" }));
  // A stand-in daemon: answers /health headless on the port it was given, the way boxd does.
  writeFileSync(join(app, "docker", "box", "boxd.cjs"), `require("node:http").createServer((q, s) => { s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ ok: true, headless: process.env.BOXD_HEADLESS === "1" })); }).listen(Number(process.env.BOXD_PORT), process.env.BOXD_BIND);`);
  writeFileSync(join(dist, "LumenBox-9.9.9-arm64-mac.zip"), "");
  writeFileSync(join(dist, "LumenBox-9.9.9-mac.zip"), "");
  const listings = { "LumenBox-9.9.9-arm64-mac.zip": "LumenBox.app/Contents/Resources/app/docker/box/boxd.cjs\nLumenBox.app/Contents/Resources/app/package.json\n", "LumenBox-9.9.9-mac.zip": "LumenBox.app/Contents/Resources/app/package.json\n" };
  const found = packagedBundles(dist, "9.9.9", "docker/box/boxd.cjs", zip => listings[zip.slice(dist.length + 1)]);
  assert.deepEqual(found.map(entry => [entry.name, entry.path?.slice(dist.length + 1), entry.entry]), [
    ["mac-arm64/LumenBox.app", "mac-arm64/LumenBox.app/Contents/Resources/app/docker/box/boxd.cjs", undefined],
    ["LumenBox-9.9.9-arm64-mac.zip", undefined, "LumenBox.app/Contents/Resources/app/docker/box/boxd.cjs"],
    ["LumenBox-9.9.9-mac.zip", undefined, undefined],
  ]);
  assert.equal((await startsHeadless(found[0].path, { runtime: found[0].runtime })).headless, true, "no Electron in the stand-in app: node starts it");

  const broken = join(dist, "broken.cjs");
  writeFileSync(broken, `console.error("[boxd] refusing to start: no token"); process.exit(1);`);
  await assert.rejects(startsHeadless(broken, { timeoutMs: 5_000 }), /exited 1\).*refusing to start/);
});
