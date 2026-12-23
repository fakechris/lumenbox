import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { legacyWriters, SkillProvenance, skillSlugOf, skillsWrittenBy } from "./skill-provenance.ts";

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

test("the ledger keeps what it saw and decides nothing; its old reading survives for the one-time upgrade", () => {
  const root = tempDir("agentbox-prov-");
  try {
    const path = join(root, "skill-provenance.jsonl");
    const book = new SkillProvenance(path);
    book.boxOf = id => id === "bob" ? "east" : "west";
    assert.equal(book.noteWrite({ path: "/home/box/work/skills/retro/SKILL.md", agentId: "bob", agentName: "Bob", tool: "write_file" }), "retro");
    assert.equal(book.noteWrite({ path: "/home/box/work/notes.md", agentId: "bob", agentName: "Bob", tool: "write_file" }), undefined);
    assert.deepEqual(book.noteCommand({ command: "echo x >> ~/work/skills/retro/SKILL.md", agentId: "ada", agentName: "Ada" }), ["retro"]);
    appendFileSync(path, JSON.stringify({ slug: "old", agentId: "ada", tool: "bash" }) + "\n" + JSON.stringify({ slug: "brief", agentId: "ada", agentName: "Ada", tool: "write_file" }) + "\n{torn");
    const wrote = legacyWriters(path, id => id === "bob" ? "east" : "west");
    assert.equal(wrote("retro", "east"), "bob");
    assert.equal(wrote("retro", "west"), undefined, "another sandbox's skill of the same name is not this one");
    assert.equal(wrote("old", "west"), undefined, "a shell guess was never a writer");
    assert.equal(wrote("brief", "west"), "ada", "a row from before rows named a sandbox follows its agent");
    assert.equal(legacyWriters(null, () => undefined)("retro", "east"), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an agent's save of a skill's own file is passed on with what it wrote; any other file is only recorded", () => {
  const book = new SkillProvenance(null), saved: unknown[] = [];
  book.routineSaved = input => saved.push(input);
  book.noteWrite({ path: "/home/box/work/skills/digest/README.md", agentId: "bo", agentName: "Bo", tool: "edit_file", content: "notes" });
  book.noteWrite({ path: "/home/box/work/skills/digest/SKILL.md", agentId: "mia", agentName: "Mia", tool: "write_file", content: "---\nagent: Mia\n---\n", born: true });
  assert.deepEqual(saved, [{ slug: "digest", agentId: "mia", agentName: "Mia", content: "---\nagent: Mia\n---\n", born: true }]);
});
