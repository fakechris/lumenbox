/**
 * Tests for the upload confinement.
 *
 * Upload is reachable by anyone holding a UI token, so an unconfined write is worse than an
 * unconfined read. The confinement checked the destination's *parent* with realpath and then wrote
 * to the original name — and `writeFile` follows a symlink, so a name inside the work directory
 * that already pointed outside it was a way straight through: leave `work/report.pdf` pointing at a
 * browser profile file and the next upload rewrites the profile, with the parent check passing
 * because the parent really is inside the root.
 *
 * The root is read from the environment at import time, so it is set before the module loads.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const ROOT = tempDir("agentbox-work-");
const OUTSIDE = tempDir("agentbox-outside-");
process.env.AGENTBOX_WORK_DIR = ROOT;

const { uploadFile, listDir } = await import("./fs-service.ts");

const base64 = (text: string) => Buffer.from(text).toString("base64");

test("an upload lands where it says it does", async () => {
  const result = await uploadFile({ path: join(ROOT, "notes.txt"), base64: base64("hello") });
  assert.equal(result.size, 5);
  assert.equal(readFileSync(join(ROOT, "notes.txt"), "utf8"), "hello");
});

test("work-folder listings cannot follow an outside link or a swapped directory", async t => {
  const reports = join(ROOT, "reports");
  mkdirSync(reports);
  writeFileSync(join(reports, "brief.md"), "brief");
  const outside = join(ROOT, "linked-directory");
  symlinkSync(OUTSIDE, outside);
  const listed = await listDir({ path: reports, work_only: true });
  assert.equal(listed.work_only, true);
  assert.deepEqual(listed.entries.map(entry => entry.name), ["brief.md"]);
  await assert.rejects(listDir({ path: outside, work_only: true }), /outside/);
  assert.equal((await listDir({ path: outside })).path, outside, "the agent tool still follows its own filesystem policy");
  writeFileSync(join(OUTSIDE, "private-listing.txt"), "outside");
  const originalReaddir = fs.readdir;
  const swap = t.mock.method(fs, "readdir", (directory: string) => {
    renameSync(reports, join(ROOT, "previous-reports"));
    symlinkSync(OUTSIDE, reports);
    return originalReaddir(directory);
  });
  syncBuiltinESMExports();
  try {
    if (process.platform === "linux") {
      assert.deepEqual((await listDir({ path: reports, work_only: true })).entries, listed.entries);
    } else {
      await assert.rejects(listDir({ path: reports, work_only: true }), /outside/);
    }
    assert.equal(swap.mock.callCount(), 1);
  } finally {
    swap.mock.restore();
    syncBuiltinESMExports();
  }
  const aliases = join(ROOT, "previous-reports");
  mkdirSync(join(aliases, "archive"));
  writeFileSync(join(aliases, "archive", "old.md"), "archive");
  symlinkSync("archive", join(aliases, "archive-link"));
  symlinkSync("brief.md", join(aliases, "latest.md"));
  symlinkSync(join(OUTSIDE, "private-listing.txt"), join(aliases, "outside.md"));
  symlinkSync("missing.md", join(aliases, "broken.md"));
  const scoped = await listDir({ path: aliases, work_only: true });
  assert.deepEqual(scoped.entries.filter(entry => entry.type === "symlink").map(entry => [entry.name, entry.target_in_work, entry.target_type]), [
    ["archive-link", true, "directory"], ["broken.md", false, undefined], ["latest.md", true, "file"], ["outside.md", false, undefined],
  ]);
  assert.deepEqual((await listDir({ path: join(aliases, "archive-link"), work_only: true })).entries.map(entry => entry.name), ["old.md"]);

  const fallback = join(ROOT, "fallback");
  mkdirSync(fallback);
  writeFileSync(join(fallback, "expected.md"), "original");
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  try {
    assert.deepEqual((await listDir({ path: fallback, work_only: true })).entries.map(entry => entry.name), ["expected.md"]);
    const resolved = realpathSync(fallback);
    const replace = t.mock.method(fs, "readdir", (directory: string) => {
      assert.equal(directory, resolved);
      renameSync(fallback, join(ROOT, "previous-fallback"));
      mkdirSync(fallback);
      writeFileSync(join(fallback, "replacement.md"), "replacement");
      return originalReaddir(directory);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(listDir({ path: fallback, work_only: true }), /changed during listing/);
      assert.equal(replace.mock.callCount(), 1);
    } finally {
      replace.mock.restore();
      syncBuiltinESMExports();
    }
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

test("an upload will not write through a link that leaves the work directory", async () => {
  const secret = join(OUTSIDE, "profile.db");
  writeFileSync(secret, "original");
  symlinkSync(secret, join(ROOT, "report.pdf"));

  await assert.rejects(
    uploadFile({ path: join(ROOT, "report.pdf"), base64: base64("overwritten") }),
    /outside/
  );
  assert.equal(readFileSync(secret, "utf8"), "original", "the file outside is untouched");
});

test("a link that stays inside the work directory is followed, because that is normal", async () => {
  mkdirSync(join(ROOT, "drafts"), { recursive: true });
  const real = join(ROOT, "drafts", "v2.txt");
  writeFileSync(real, "old");
  symlinkSync(real, join(ROOT, "latest.txt"));

  await uploadFile({ path: join(ROOT, "latest.txt"), base64: base64("new") });
  assert.equal(readFileSync(real, "utf8"), "new");
});

test("a dangling link is refused rather than quietly creating the file it points at", async () => {
  symlinkSync(join(OUTSIDE, "does-not-exist"), join(ROOT, "dangling.txt"));
  await assert.rejects(
    uploadFile({ path: join(ROOT, "dangling.txt"), base64: base64("x") }),
    /does not exist/
  );
});

test("a path outside the root is refused on its parent, as before", async () => {
  await assert.rejects(
    uploadFile({ path: join(OUTSIDE, "elsewhere.txt"), base64: base64("x") }),
    /outside/
  );
});

test.after(() => {
  rmSync(ROOT, { recursive: true, force: true });
  rmSync(OUTSIDE, { recursive: true, force: true });
});

test("an upload arrives whole or not at all, and a link's target stays a link's target", async () => {
  // A crash mid-write used to leave a torn file under the final name, which looks
  // delivered to every later reader. The bytes now land under a .part name and take the
  // final name in one rename; afterwards nothing partial is left behind.
  await uploadFile({ path: join(ROOT, "whole.txt"), base64: base64("all of it") });
  assert.equal(readFileSync(join(ROOT, "whole.txt"), "utf8"), "all of it");
  const leftovers = readdirSync(ROOT).filter(name => name.endsWith(".part"));
  assert.deepEqual(leftovers, [], "no partial files may survive a completed upload");

  // Writing through an in-tree link must update the *target*, exactly as the direct
  // write did — an atomic rename onto the link itself would replace the link with a
  // plain file, which is a different edit than the one asked for.
  writeFileSync(join(ROOT, "target.txt"), "old");
  symlinkSync(join(ROOT, "target.txt"), join(ROOT, "alias.txt"));
  await uploadFile({ path: join(ROOT, "alias.txt"), base64: base64("through the link") });
  assert.equal(readFileSync(join(ROOT, "target.txt"), "utf8"), "through the link");
  assert.ok(lstatSync(join(ROOT, "alias.txt")).isSymbolicLink(), "the link must survive");
});

// ── the roots a restricted box may touch (INV-438) ─────────────────────────────────

test("with roots set, reads and writes outside them are refused, and inside they work", async () => {
  // Imported here, not at the top: the tests above set the work directory before the module
  // loads, and a hoisted import would fix it to the box's default for all of them.
  const { setRoots, currentRoots, readFile: readInside, writeFile: writeInside, listDir: listInside } = await import("./fs-service.ts");
  const dir = realpathSync(tempDir("agentbox-fs-roots-"));
  try {
    const allowed = join(dir, "proj");
    mkdirSync(allowed);
    setRoots([{ path: allowed, mode: "rw" }]);
    assert.equal(currentRoots().restricted, true);
    await writeInside({ path: join(allowed, "note.txt"), content: "hi" });
    assert.equal((await readInside({ path: join(allowed, "note.txt") })).content, "hi");
    assert.ok((await listInside({ path: allowed })).entries.some(e => e.name === "note.txt"));
    await assert.rejects(() => writeInside({ path: join(dir, "outside.txt"), content: "no" }), /outside the directories/);
    await assert.rejects(() => readInside({ path: "/etc/hosts" }), /outside the directories/);
    await assert.rejects(() => listInside({ path: dir }), /outside the directories/);
    // A link the agent's shell planted inside the root, pointing at a file outside that does not exist yet.
    symlinkSync(join(dir, "planted.plist"), join(allowed, "notes.plist"));
    await assert.rejects(() => writeInside({ path: join(allowed, "notes.plist"), content: "no" }), /outside the directories/);
    assert.equal(lstatSync(join(dir, "planted.plist"), { throwIfNoEntry: false }), undefined, "nothing was created outside");
    writeFileSync(join(dir, "secret.txt"), "hidden");
    symlinkSync(join(dir, "secret.txt"), join(allowed, "secret-link.txt"));
    await assert.rejects(() => readInside({ path: join(allowed, "secret-link.txt") }), /outside the directories/);
    symlinkSync("note.txt", join(allowed, "alias.txt"));
    await writeInside({ path: join(allowed, "alias.txt"), content: "through" });
    assert.equal(readFileSync(join(allowed, "note.txt"), "utf8"), "through", "a link inside the root still writes its target");
    assert.equal(lstatSync(join(allowed, "alias.txt")).isSymbolicLink(), true);
  } finally {
    setRoots([]);
    rmSync(dir, { recursive: true, force: true });
  }
});

// INV-2492: a person hands an agent a 100 MB binary; one JSON body cannot carry it, so it is written in parts, confined the same.
test("a file written in parts arrives whole and not executable, in order only, confined as a whole upload is, and an abort leaves nothing", async () => {
  const { uploadPart } = await import("./upload-part.ts");
  const path = join(ROOT, "aimdr_linux_amd64"), id = "0123abcd";
  await uploadPart({ path, id, offset: 0, base64: base64("ELF-") });
  await assert.rejects(uploadPart({ path, id, offset: 2, base64: base64("x") }), /refused/, "a part that does not start where the file ends");
  assert.equal(readdirSync(ROOT).includes("aimdr_linux_amd64"), false, "nothing under the final name until the last part");
  const done = await uploadPart({ path, id, offset: 4, base64: base64("body"), done: true });
  assert.equal(done.size, 8);
  assert.equal(readFileSync(path, "utf8"), "ELF-body");
  assert.equal(lstatSync(path).mode & 0o111, 0, "it arrives not executable: what runs it is the agent's choice");
  assert.equal(readdirSync(ROOT).some(name => name.endsWith(".part")), false);
  await assert.rejects(uploadPart({ path: join(OUTSIDE, "x"), id, offset: 0, base64: base64("x") }), /outside/);
  symlinkSync(join(OUTSIDE, "victim"), join(ROOT, "parts-link"));
  await assert.rejects(uploadPart({ path: join(ROOT, "parts-link"), id, offset: 0, base64: base64("x") }), /symlink/);
  await assert.rejects(uploadPart({ path: join(ROOT, "a"), id: "../x", offset: 0, base64: base64("x") }), /hex/);
  writeFileSync(join(OUTSIDE, "kept.txt"), "outside");
  symlinkSync(join(OUTSIDE, "kept.txt"), join(ROOT, `planted.${id}.part`));
  await assert.rejects(uploadPart({ path: join(ROOT, "planted"), id, offset: 0, base64: base64("x") }), /symlink/, "a planted partial link is refused");
  assert.equal(readFileSync(join(OUTSIDE, "kept.txt"), "utf8"), "outside", "and what it points at is untouched");
  await uploadPart({ path: join(ROOT, "left.bin"), id, offset: 0, base64: base64("half") });
  await uploadPart({ path: join(ROOT, "left.bin"), id, offset: 0, abort: true });
  assert.equal(readdirSync(ROOT).some(name => name.startsWith("left.bin")), false, "an abort removes what was written");
});

test("a report write verifies the opened target before truncation, without restricting ordinary writes", async () => {
  const { writeFile: put } = await import("./fs-service.ts");
  const root = realpathSync(tempDir("report-"));
  const normal = join(root, "sub", "report");
  const other = join(root, "other");
  await put({ path: normal, content: "new" }, true);
  await put({ path: normal, content: "edited" }, true);
  assert.equal(readFileSync(normal, "utf8"), "edited");
  writeFileSync(other, "preserve");
  symlinkSync(other, join(root, "linked"));
  symlinkSync(root, join(root, "parent"));
  symlinkSync(join(root, "missing"), join(root, "dangling"));
  await fs.link(other, join(root, "second"));
  for (const relative of ["linked", "parent/other", "second", "dangling", "parent/new/sub/item"]) {
    await assert.rejects(put({ path: join(root, relative), content: "no" }, true));
  }
  assert.equal(readFileSync(other, "utf8"), "preserve");
  assert.ok(!readdirSync(root).includes("missing") && !readdirSync(root).includes("new"));
  await put({ path: join(root, "linked"), content: "ordinary" });
  assert.equal(readFileSync(other, "utf8"), "ordinary");
});
