import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SkillProvenance, skillSlugOf, skillsWrittenBy } from "./skill-provenance.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("a path names its skill only when it is under the skills directory", () => {
  assert.equal(skillSlugOf("/home/box/work/skills/weekly-retro/SKILL.md"), "weekly-retro");
  assert.equal(skillSlugOf("~/work/skills/weekly-retro/helper.sh"), "weekly-retro");
  assert.equal(skillSlugOf("/home/box/work/skills"), undefined);
  assert.equal(skillSlugOf("/home/box/work/notes/skills/x/SKILL.md"), undefined);
  assert.equal(skillSlugOf("/etc/skills/x/SKILL.md"), undefined);
});

test("a shell command is attributed when it looks like a write into a skill", () => {
  assert.deepEqual(skillsWrittenBy("cat > ~/work/skills/retro/SKILL.md <<'EOF'\n---\nagent: Ada\n---\nEOF"), ["retro"]);
  assert.deepEqual(skillsWrittenBy("sed -i 's/x/y/' /home/box/work/skills/a/SKILL.md; cp x /home/box/work/skills/b/run.sh"), ["a", "b"]);
  assert.deepEqual(skillsWrittenBy("cat /home/box/work/skills/retro/SKILL.md"), [], "a read is not a write");
  assert.deepEqual(skillsWrittenBy("echo hi > /tmp/out"), []);
});

test("the last writer is remembered across a restart, and the ledger tolerates a torn line", () => {
  const root = tempDir("agentbox-prov-");
  try {
    const path = join(root, "skill-provenance.jsonl");
    const first = new SkillProvenance(path);
    assert.equal(first.noteWrite({ path: "/home/box/work/skills/retro/SKILL.md", agentId: "bob", agentName: "Bob", tool: "write_file" }), "retro");
    assert.equal(first.noteWrite({ path: "/home/box/work/notes.md", agentId: "bob", agentName: "Bob", tool: "write_file" }), undefined);
    assert.deepEqual(first.noteCommand({ command: "echo x >> ~/work/skills/retro/SKILL.md", agentId: "ada", agentName: "Ada" }), ["retro"]);
    assert.equal(first.writerOf("retro")?.agentName, "Bob");
    assert.equal(first.writerOf("retro")?.tool, "write_file");

    appendFileSync(path, "{torn");
    const second = new SkillProvenance(path);
    assert.equal(second.writerOf("retro")?.agentId, "bob");
    assert.equal(second.writerOf("nothing"), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("legacy shell guesses never establish writer authority on upgrade", () => {
  const path = join(tempDir("upgrade-"), "prov.jsonl");
  appendFileSync(path, JSON.stringify({ agentId: "ada", slug: "old", tool: "bash" }) + "\n");
  assert.equal(new SkillProvenance(path).writerOf("old"), undefined);
});

test("the writer's own legacy shell command leaves the skill theirs; somebody else's does not (INV-3416)", () => {
  const home = tempDir("own-shell-");
  const ledger = (name: string, rows: [string, string, string?][]) => {
    const path = join(home, name);
    for (const [agentId, tool, boxId] of rows) appendFileSync(path, JSON.stringify({ slug: "watch", agentId, agentName: agentId, tool, boxId }) + "\n");
    const book = new SkillProvenance(path);
    book.boxOf = () => "east";
    return [book.writerOf("watch")?.agentId, book.writerOf("watch", "east")?.agentId];
  };
  assert.deepEqual(ledger("own", [["bo", "write_file"], ["bo", "bash"]]), ["bo", "bo"]);
  assert.deepEqual(ledger("own-box", [["bo", "write_file", "east"], ["bo", "bash", "east"]]), ["bo", "bo"]);
  assert.deepEqual(ledger("other", [["bo", "write_file"], ["ada", "bash"]]), [undefined, undefined]);
  assert.deepEqual(ledger("other-then-own", [["bo", "write_file"], ["ada", "bash"], ["bo", "bash"]]), [undefined, undefined], "a guess never brings a writer back");
});

test("two sandboxes writing a skill of the same name keep independent writers across restart", () => {
  const path = join(tempDir("writers-"), "provenance.jsonl");
  const load = () => {
    const book = new SkillProvenance(path);
    book.boxOf = id => id === "a" ? "east" : "west";
    return book;
  };
  const book = load();
  for (const id of ["a", "b"]) book.noteWrite({ path: "/home/box/work/skills/digest/SKILL.md", agentId: id, agentName: id, tool: "write_file" });
  for (const ledger of [book, load()]) {
    assert.equal(ledger.writerOf("digest", "east")?.agentId, "a");
    assert.equal(ledger.writerOf("digest", "west")?.agentId, "b");
    assert.equal(ledger.writerOf("digest", "elsewhere"), undefined);
  }
});

test("a new scoped writer does not erase the last independently verified legacy writer in another sandbox", () => {
  const path = join(tempDir("writers-"), "provenance.jsonl");
  const legacy = new SkillProvenance(path);
  const write = (book: SkillProvenance, id: string) => book.noteWrite({ path: "/home/box/work/skills/brief/SKILL.md", agentId: id, agentName: id, tool: "write_file" });
  write(legacy, "a");
  const load = () => {
    const book = new SkillProvenance(path);
    book.boxOf = id => id === "a" ? "east" : "west";
    return book;
  };
  write(load(), "b");
  assert.equal(load().writerOf("brief", "east")?.agentId, "a");
  assert.equal(load().writerOf("brief", "west")?.agentId, "b");
});
