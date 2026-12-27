/**
 * The version line's three sources, in order. The packaged stamp exists because a user's
 * /Applications sits nowhere near a .git directory — 0.3.1 shipped "unknown" there and the
 * page's own answer to "which code is this" was no answer (INV-876).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packagedBox, readBuildInfo } from "./build-info.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("the published LumenBox CLI reads its own version from the scoped npm package", () => {
  const dir = tempDir("lumenbox-buildinfo-");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@lumenopen/lumenbox", version: "0.5.23" }));
  assert.equal(readBuildInfo(join(dir, "dist"), {}).version, "0.5.23");
});

test("the packaged buildCommit stamps the answer on a machine with no git", () => {
  const dir = tempDir("agentbox-buildinfo-");
  try {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "agentbox", version: "0.3.1", buildCommit: "1b5152c" })
    );
    const info = readBuildInfo(dir, {});
    assert.deepEqual(info, { version: "0.3.1", commit: "1b5152c" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AGENTBOX_BUILD pins it over the packaged stamp", () => {
  const dir = tempDir("agentbox-buildinfo-");
  try {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "agentbox", version: "0.3.1", buildCommit: "1b5152c" }));
    assert.equal(readBuildInfo(dir, { AGENTBOX_BUILD: "deadbee" }).commit, "deadbee");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no stamp and no git is said plainly, not invented", () => {
  const dir = tempDir("agentbox-buildinfo-");
  try {
    const info = readBuildInfo(dir, {});
    assert.equal(info.version, "0.0.0");
    assert.equal(info.commit, "unknown");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("build info skips an unrelated nested package and ignores a malformed commit", () => {
  const dir = tempDir("agentbox-buildinfo-");
  try {
    const nested = join(dir, "dist");
    mkdirSync(nested);
    writeFileSync(join(nested, "package.json"), JSON.stringify({ name: "other", version: "9.9.9" }));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "agentbox", version: "0.3.1", buildCommit: "invalid" }));
    assert.deepEqual(readBuildInfo(nested, {}), { version: "0.3.1", commit: "unknown" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the app keeps a separate Box version and rejects malformed release pins", () => {
  const dir = tempDir("box-pin-");
  const store = (digest: string) => writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "agentbox", version: "0.5.8", boxImage: { version: "0.5.2", digest },
  }));
  const digest = `sha256:${"a".repeat(64)}`;
  store(digest);
  assert.deepEqual(packagedBox(dir), { version: "0.5.2", digest });
  store("latest");
  assert.throws(() => packagedBox(dir), /Invalid packaged Box/);
});
