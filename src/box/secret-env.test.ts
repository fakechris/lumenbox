/** A box token never becomes text: not in docker's argv, not in a failed run's error (INV-1560). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, statSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { docker } from "./docker.ts";
import { secretsOutOfArgs } from "./secret-env.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const TOKEN = "f3dd28f5d86ddc329b27f0d54a797e7e72abfa8e8db8ebcfd8ae69fd1abc6520";

test("all assigned values travel privately, independent of names and option spelling", () => {
  const launch = secretsOutOfArgs(["run", "--env", "PATH=container", "-e", "USER_DATA=space = value", "--env=FLAG=", "-eX=alpha", "img"]);
  const file = launch.args[2]!;
  try {
    assert.deepEqual(launch.args, ["run", "--env-file", file, "img"]);
    assert.equal(statSync(file).mode & 0o077, 0);
    assert.equal(readFileSync(file, "utf8"), "PATH=container\nUSER_DATA=space = value\nFLAG=\nX=alpha\n");
    assert.equal(launch.redact("error space = value"), "error ***");
  } finally { launch.cleanup(); }
  assert.ok(!existsSync(file));
  assert.throws(() => secretsOutOfArgs(["run", "--env", "X=one\nY=two"]));
});

test("a docker run that fails says why without the token, and docker still receives it", async () => {
  const dir = tempDir("agentbox-secret-env-");
  const previousPath = process.env.PATH;
  try {
    // Fails the worst way: echoing its whole command line back on stderr.
    writeFileSync(join(dir, "docker"), `#!/bin/sh\necho "$@" > "${dir}/argv"\ncat "$3" > "${dir}/env"\necho "docker: bad flag in $*" >&2\nexit 125\n`);
    chmodSync(join(dir, "docker"), 0o755);
    process.env.PATH = `${dir}:${previousPath ?? ""}`;
    const error = await docker(["run", "--detach", "--env", `BOXD_TOKEN=${TOKEN}`, "img"]).then(() => undefined, (e: unknown) => e as Error);
    assert.ok(error, "the run failed");
    assert.doesNotMatch(error.message, new RegExp(TOKEN), "not in the error a person or a page sees");
    assert.doesNotMatch(readFileSync(join(dir, "argv"), "utf8"), new RegExp(TOKEN), "not on the command line (ps)");
    assert.equal(readFileSync(join(dir, "env"), "utf8").trim(), "BOXD_TOKEN=" + TOKEN, "the box still gets its token");
  } finally {
    process.env.PATH = previousPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
