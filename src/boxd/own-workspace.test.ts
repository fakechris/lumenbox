/** A refused write asks for the path once and tries once more; any other failure is not repeated. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { writable } from "./own-workspace.ts";

useTempDirCleanup();

test("a write refused by the file's owner goes through once the path is given back", async () => {
  const path = join(tempDir("agentbox-own-"), "SKILL.md");
  writeFileSync(path, "old");
  chmodSync(path, 0o444);
  const asked: string[] = [];
  await writable(path, () => writeFile(path, "new"), async refused => { asked.push(refused); chmodSync(refused, 0o644); });
  assert.deepEqual(asked, [path]);
  assert.equal(readFileSync(path, "utf8"), "new");
});

test("a path that stays refused answers with the refusal, after one more try", async () => {
  const path = join(tempDir("agentbox-own-"), "kept");
  writeFileSync(path, "old");
  chmodSync(path, 0o444);
  let tries = 0;
  await assert.rejects(writable(path, () => { tries++; return writeFile(path, "new"); }, async () => {}), { code: "EACCES" });
  assert.equal(tries, 2);
});

test("a failure that is not about permission is not tried again", async () => {
  let tries = 0;
  const full = Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC" });
  await assert.rejects(writable("/x", async () => { tries++; throw full; }, async () => assert.fail("nothing to give back")), full);
  assert.equal(tries, 1);
});
