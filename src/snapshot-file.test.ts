/**
 * A snapshot is replaced whole or not at all, and an unreadable one is kept, not overwritten (INV-2848).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { readJsonObject, setAside, writeSnapshot } from "./snapshot-file.ts";

import { tempDir, useTempDirCleanup } from "./testing/temp-dir.ts";

useTempDirCleanup();

test("the file holds the new text, and nothing is left beside it", () => {
  const dir = tempDir("snapshot-");
  try {
    const path = join(dir, "state.json");
    writeSnapshot(path, "one\n");
    assert.equal(readFileSync(path, "utf8"), "one\n");
    writeSnapshot(path, "two\n");
    assert.equal(readFileSync(path, "utf8"), "two\n");
    assert.deepEqual(readdirSync(dir), ["state.json"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a write that stops half way leaves the old file whole and no half file beside it", () => {
  const dir = tempDir("snapshot-");
  try {
    const path = join(dir, "config.json");
    writeFileSync(path, '{"provider":"kept"}\n');
    const half = { write: (fd: number, text: string) => { writeSync(fd, text.slice(0, 5)); throw new Error("the disk is full"); }, rename: () => assert.fail("a half file is never renamed") };
    assert.throws(() => writeSnapshot(path, '{"provider":"new","model":"x"}\n', 0o600, half), /the disk is full/);
    assert.equal(readFileSync(path, "utf8"), '{"provider":"kept"}\n');
    assert.deepEqual(readdirSync(dir), ["config.json"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a stop between the write and the rename leaves the old file whole", () => {
  const dir = tempDir("snapshot-");
  try {
    const path = join(dir, "config.json");
    writeFileSync(path, "old\n");
    let written = "";
    const stopped = { write: (fd: number, text: string) => { writeSync(fd, text); written = text; }, rename: () => { throw new Error("stopped before the rename"); } };
    assert.throws(() => writeSnapshot(path, "new\n", undefined, stopped), /stopped before the rename/);
    assert.equal(written, "new\n", "the new text had been written in full beside the old file");
    assert.equal(readFileSync(path, "utf8"), "old\n");
    assert.deepEqual(readdirSync(dir), ["config.json"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the mode asked for is the mode the file ends with; without one, the file keeps the mode it had", { skip: process.platform === "win32" }, () => {
  const dir = tempDir("snapshot-");
  try {
    const secret = join(dir, "tokens.json");
    writeSnapshot(secret, "[]", 0o600);
    assert.equal(statSync(secret).mode & 0o777, 0o600, "a new file gets the mode asked for");
    chmodSync(secret, 0o644);
    writeSnapshot(secret, "[1]", 0o600);
    assert.equal(statSync(secret).mode & 0o777, 0o600, "a file that had drifted is put back");

    const kept = join(dir, "state.jsonl");
    writeFileSync(kept, "a\n", { mode: 0o640 });
    chmodSync(kept, 0o640);
    writeSnapshot(kept, "b\n");
    assert.equal(statSync(kept).mode & 0o777, 0o640);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readJsonObject tells a missing file from one that is there and cannot be read", () => {
  const dir = tempDir("snapshot-");
  try {
    const path = join(dir, "config.json");
    assert.equal(readJsonObject(path), "absent");
    writeFileSync(path, '{"provider":"a"}');
    assert.deepEqual(readJsonObject(path), { provider: "a" });
    for (const damaged of ["", '{"provider":"a', "[]", "null", '"text"']) {
      writeFileSync(path, damaged);
      assert.equal(readJsonObject(path), "unreadable", JSON.stringify(damaged));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an unreadable file is moved beside itself with its bytes intact, and the move is said", () => {
  const dir = tempDir("snapshot-");
  try {
    const path = join(dir, "config.json");
    const said: string[] = [];
    assert.equal(setAside(path, message => said.push(message)), undefined, "nothing to move");
    const at = new Date("2026-12-10T03:04:05.006Z");
    writeFileSync(path, '{"env":{"KEY":"sk-half');
    const first = setAside(path, message => said.push(message), at)!;
    assert.equal(first, `${path}.unreadable-2026-12-10T03-04-05-006Z`);
    assert.equal(readFileSync(first, "utf8"), '{"env":{"KEY":"sk-half');
    assert.equal(existsSync(path), false);
    writeFileSync(path, "again{");
    const second = setAside(path, message => said.push(message), at)!;
    assert.equal(second, `${first}-2`, "an earlier kept file is never replaced");
    assert.equal(readFileSync(first, "utf8"), '{"env":{"KEY":"sk-half');
    assert.equal(said.length, 2);
    assert.match(said[0]!, /config\.json could not be read and was not overwritten: it is kept as .*unreadable-2026-12-10T03-04-05-006Z/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
