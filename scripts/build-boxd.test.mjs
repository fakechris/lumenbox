import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hermeticEnv } from "./test-env.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("boxd builds from an exported source tree without Git metadata", t => {
  const dir = mkdtempSync(join(tmpdir(), "lumenbox-boxd-export-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = execFileSync("git", ["archive", "HEAD"], { cwd: root, maxBuffer: 128 * 1024 * 1024 });
  execFileSync("tar", ["-xf", "-", "-C", dir], { input: archive });
  const script = join(dir, "scripts/build-boxd.mjs");
  writeFileSync(script, readFileSync(join(root, "scripts/build-boxd.mjs")));
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");

  assert.equal(existsSync(join(dir, ".git")), false);
  execFileSync(process.execPath, [script], { cwd: dir, env: hermeticEnv(), timeout: 60_000 });
  const version = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
  const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(readFileSync(join(dir, "docker/box/boxd.cjs"), "utf8"), new RegExp(`version:\\s*"${escapedVersion}",\\s*commit:\\s*"unknown"`));
});
