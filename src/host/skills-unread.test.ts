/** A skill whose file cannot be read is said, an offline box is not mistaken for one, and both clear by themselves (INV-3579). */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { BoxError } from "../box/client.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ExceptionLedger, retryException } from "./exceptions.ts";
import { SkillCache } from "./skill-cache.ts";
import { SKILLS_DIR, type SkillSource } from "./skills.ts";
import { UnreadNotes, unreadNames } from "./skills-unread.ts";

useTempDirCleanup();

const refuse = (path: string) => new BoxError(`/fs/read: EACCES: permission denied, open '${path}'`, 500, "crashed");
const gone = () => new BoxError("/fs/read lost contact with the box: fetch failed", undefined, "unreachable");

/** A box of skills by slug; `refused` and `offline` are paths it will not read, or during which it is not there. */
function box(files: Record<string, string>) {
  const at = { files, refused: new Set<string>(), offline: new Set<string>(), noFolder: false };
  const guard = (path: string) => { if (at.offline.has(path)) throw gone(); if (at.refused.has(path)) throw refuse(path); };
  const missing = (path: string) => new BoxError(`/fs/read: ENOENT: no such file or directory, open '${path}'`, 500, "crashed");
  const source: SkillSource = {
    async listDir(path) {
      guard(path);
      if (path === SKILLS_DIR && at.noFolder) throw missing(path);
      return { entries: path === SKILLS_DIR ? Object.keys(at.files).map(name => ({ name, type: "directory" })) : [] };
    },
    async readFile(path) {
      guard(path);
      const text = at.files[path.split("/").at(-2)!];
      if (text === undefined || text === "") throw missing(path);
      return { content: text };
    },
  };
  return { ...at, source, set: (change: Partial<typeof at>) => Object.assign(at, change) };
}
const file = (slug: string) => `${SKILLS_DIR}/${slug}/SKILL.md`;
const good = (name: string) => `---\nname: ${name}\ndescription: Does ${name}.\n---\nBody.\n`;

test("refused, unusable, missing and offline are four different things", async () => {
  const world = box({ digest: good("digest"), locked: good("locked"), broken: "---\nname: broken\n---\nBody.\n", notes: "" });
  world.refused.add(file("locked"));
  const cache = new SkillCache(() => world.source, () => [], 0);
  const read = async () => { const got = await cache.refresh(true); return { skills: got.skills.map(one => one.slug), unread: got.unread?.map(row => [row.slug ?? row.path, row.why]) }; };
  assert.deepEqual(await read(), { skills: ["digest"], unread: [["locked", "refused"], ["broken", "invalid"]] }, "a folder without a SKILL.md is not a skill gone missing");

  const before = await read();
  world.offline.add(file("digest"));
  assert.deepEqual(await read(), before, "a box that went away part-way says nothing about its files");
  world.offline.clear();
  world.offline.add(SKILLS_DIR);
  assert.deepEqual(await read(), before, "nor does one that does not answer at all");
  world.offline.clear();

  world.refused.add(SKILLS_DIR);
  assert.deepEqual(await read(), { skills: ["digest"], unread: [[SKILLS_DIR, "refused"]] }, "the folder is refused: what was read last stands, and it is said");
  const restarted = new SkillCache(() => world.source, () => [], 0);
  assert.deepEqual([(await restarted.refresh()).skills, restarted.current().unread], [[], [{ path: SKILLS_DIR, why: "refused" }]], "after a restart it is still said");
  world.refused.clear();
  assert.deepEqual(await read(), { skills: ["digest", "locked"], unread: [["broken", "invalid"]] }, "readable again: it is back and nothing is said of it");

  world.set({ noFolder: true });
  const fresh = new SkillCache(() => world.source, () => [], 0);
  assert.deepEqual((await fresh.refresh()).unread, [], "no folder is a fresh box, not a problem");
  assert.equal(new SkillCache(() => undefined).current().unread, undefined);
});

test("one entry per box follows what cannot be read: opened, reworded, closed by a good read, and never by an offline box", async () => {
  const path = join(tempDir("skills-unread-"), "exceptions.jsonl");
  let clock = Date.parse("2026-12-25T00:00:00Z");
  const ledger = new ExceptionLedger(path, { now: () => { clock += 1_000; return new Date(clock); } });
  const notes = () => new UnreadNotes(() => ledger, slug => slug === "digest");
  const open = () => ledger.list().filter(entry => entry.resolvedAt === undefined).map(entry => unreadNames(entry.reason));
  const refused = (slug: string) => ({ slug, path: file(slug), why: "refused" as const });
  const invalid = (slug: string) => ({ slug, path: file(slug), why: "invalid" as const, detail: "no description" });
  let at = notes();
  at.note("box1", [invalid("draft")]);
  assert.deepEqual(open(), [], "a draft that is not usable yet is the page's to show");
  at.note("box1", [refused("locked"), invalid("digest")]);
  at.note("box1", [refused("locked"), invalid("digest")]);
  assert.deepEqual(open(), ["digest, locked"], "with the routine the host has run");
  at.note("box1", [refused("locked")]);
  assert.deepEqual([open(), ledger.list()[0]!.attempt], [["locked"], 1], "the same entry, in the words that are true now");
  at.note("box1", undefined);
  assert.deepEqual(open(), ["locked"], "an offline box does not close it");
  at = notes(); // a restarted host
  at.note("box1", undefined);
  at.note("box1", [refused("locked")]);
  assert.deepEqual([open(), ledger.list().length], [["locked"], 1], "nor does a restart say it twice");

  const id = ledger.list()[0]!.id;
  assert.equal((await retryException(ledger, id, "Ada", { reconnectBox: () => { throw new Error("must not be asked"); } } as never)).ok, false, "a reachable box is no proof that the file can be read");
  ledger.dismiss(id, "Ada");
  at.note("box1", [refused("locked")]);
  at = notes();
  at.note("box1", [refused("locked")]);
  assert.deepEqual(open(), [], "dismissed as it stands is not said again");
  at.note("box1", [refused("locked"), refused("other")]);
  assert.deepEqual(open(), ["locked, other"], "another one is news");
  notes().note("box1", []); // read, or deleted on purpose, while the host was down
  assert.deepEqual([open(), ledger.list()[0]!.resolution], [[], "succeeded"]);
  at = notes();
  at.note("box1", [refused("locked"), refused("other")]);
  assert.deepEqual(open(), ["locked, other"], "and it opens again when it happens again");
});
