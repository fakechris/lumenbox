/**
 * A box without a desktop, and the directories it may touch.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Roots, headlessRefusal, parseRepositories, rootsFrom } from "./headless.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("repositories come from JSON in the environment; anything malformed is no restriction", () => {
  assert.deepEqual(parseRepositories(undefined), []);
  assert.deepEqual(parseRepositories("not json"), []);
  assert.deepEqual(parseRepositories('{"path":"/x"}'), []);
  const parsed = parseRepositories('[{"path":"/tmp/a","mode":"ro"},{"path":"/tmp/b"},{"nope":1}]');
  assert.deepEqual(parsed.map(r => [r.path, r.mode]), [["/tmp/a", "ro"], ["/tmp/b", "rw"]]);
});

test("inside an rw root is fine, inside an ro root refuses writes, outside refuses everything, a symlink out is outside", () => {
  const dir = realpathSync(tempDir("agentbox-roots-"));
  try {
    const rw = join(dir, "proj");
    const ro = join(dir, "docs");
    const elsewhere = join(dir, "else");
    for (const d of [rw, ro, elsewhere]) mkdirSync(d);
    writeFileSync(join(rw, "a.txt"), "x");
    symlinkSync(elsewhere, join(rw, "escape"));
    const roots = new Roots([{ path: rw, mode: "rw" }, { path: ro, mode: "ro" }]);
    assert.equal(roots.restricted, true);
    assert.equal(roots.refusal(join(rw, "a.txt"), "rw"), undefined);
    assert.equal(roots.refusal(join(rw, "new", "deep", "file.txt"), "rw"), undefined, "a path that does not exist yet is judged by its ancestor");
    assert.equal(roots.refusal(rw, "ro"), undefined, "the root itself");
    assert.match(roots.refusal(join(ro, "readme.md"), "rw") ?? "", /may only read/);
    assert.equal(roots.refusal(join(ro, "readme.md"), "ro"), undefined);
    assert.match(roots.refusal(join(elsewhere, "x"), "ro") ?? "", /outside the directories this box may touch/);
    assert.match(roots.refusal(join(rw, "escape", "x"), "ro") ?? "", /outside/, "a symlink inside pointing out is outside");
    assert.match(roots.refusal(`${rw}-sibling/x`, "ro") ?? "", /outside/, "a sibling with the root as a prefix is not inside");
    symlinkSync(join(elsewhere, "com.x.plist"), join(rw, "notes.plist"));
    assert.match(roots.refusal(join(rw, "notes.plist"), "rw") ?? "", /outside/, "a dangling link is judged by the file it would create");
    symlinkSync(join(elsewhere, "missing-dir"), join(rw, "later"));
    assert.match(roots.refusal(join(rw, "later", "x"), "rw") ?? "", /outside/, "so is a dangling link in the middle of the path");
    symlinkSync("../proj/new.txt", join(rw, "fine.txt"));
    assert.equal(roots.refusal(join(rw, "fine.txt"), "rw"), undefined, "a dangling link that would create a file inside is inside");
    symlinkSync("loop-b", join(rw, "loop-a"));
    symlinkSync("loop-a", join(rw, "loop-b"));
    assert.match(roots.refusal(join(rw, "loop-a"), "rw") ?? "", /cannot be resolved/, "a loop of links is refused, not judged by where it sits");
    assert.equal(new Roots([]).refusal("/anything", "rw"), undefined, "no roots, no restriction");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a headless box refuses the desktop routes with a sentence and serves the rest", () => {
  for (const route of ["POST /computer", "POST /browser", "POST /displays/ensure", "POST /displays/control", "GET /displays", "POST /record/start", "GET /recordings", "POST /clipboard/read", "POST /teach/claim", "POST /xwatchdog/events"]) {
    assert.match(headlessRefusal(route) ?? "", /no desktop/, route);
  }
  for (const route of ["POST /exec", "POST /fs/read", "POST /fs/write", "POST /fs/list", "POST /jobs", "POST /jobs/wait", "GET /health"]) {
    assert.equal(headlessRefusal(route), undefined, route);
  }
});

test("the app's daemon reads its roots from a file and sees a change on the next call; an unreadable or empty file is the work directory alone, never unrestricted", () => {
  const dir = realpathSync(tempDir("agentbox-roots-file-"));
  try {
    const work = join(dir, "work"), ada = join(dir, "ada"), file = join(dir, "roots.json");
    for (const d of [work, ada]) mkdirSync(d);
    const roots = rootsFrom({ BOXD_REPOSITORIES: "[]", BOXD_REPOSITORIES_FILE: file, AGENTBOX_WORK_DIR: work });
    assert.match(roots().refusal(join(ada, "a"), "ro") ?? "", /outside/, "no file yet: only the work directory");
    assert.equal(roots().refusal(join(work, "a"), "rw"), undefined);
    writeFileSync(file, JSON.stringify([{ path: work, mode: "rw" }, { path: ada, mode: "ro" }]));
    assert.equal(roots().refusal(join(ada, "a"), "ro"), undefined, "a folder connected later is seen without a restart");
    assert.match(roots().refusal(join(ada, "a"), "rw") ?? "", /may only read/);
    writeFileSync(file, "[]");
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    assert.equal(roots().restricted, true, "an empty list is not \"unrestricted\"");
    assert.match(roots().refusal(join(ada, "a"), "ro") ?? "", /outside/, "disconnected: refused on the next call");
    assert.deepEqual(rootsFrom({ BOXD_REPOSITORIES: JSON.stringify([{ path: ada, mode: "ro" }]) })().list(), [{ path: ada, mode: "ro" }], "without a file, the environment's list as before");
    // One call narrowed to one agent's folders (INV-2394): only what the box holds, never wider, and nothing left is nothing.
    writeFileSync(file, JSON.stringify([{ path: work, mode: "rw" }, { path: ada, mode: "ro" }]));
    utimesSync(file, new Date(), new Date(Date.now() + 10_000));
    assert.deepEqual(roots().narrowed([{ path: ada, mode: "rw" }, { path: join(dir, "elsewhere"), mode: "rw" }]).list(), [{ path: ada, mode: "ro" }]);
    const none = roots().narrowed([]);
    assert.equal(none.restricted, true, "narrowed to nothing is not unrestricted");
    assert.match(none.refusal(join(work, "a"), "ro") ?? "", /outside/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
