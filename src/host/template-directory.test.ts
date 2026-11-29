/**
 * Directory-based template format: round-trip between BotTemplate ↔ directory ↔ zip,
 * and the shelf scanner that discovers directory templates beside JSON ones.
 */

import { test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import {
  type BotTemplate,
  TEMPLATE_FORMAT,
  parseTemplate,
} from "./template.ts";
import {
  fromDirectory,
  toDirectory,
  isTemplateDirectory,
  fromZip,
  readTemplatePath,
  saveTemplate,
  toZip,
  directoryShelfTemplates,
} from "./template-directory.ts";

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), "tpl-dir-test-"));
}

const MINIMAL_TEMPLATE: BotTemplate = {
  format: TEMPLATE_FORMAT,
  profile: {
    name: "Test Bot",
    description: "A test bot for directory round-trip.",
  },
  memory: [
    { kind: "fact", text: "I am a test bot." },
    { kind: "pitfall", text: "Never trust test data." },
  ],
  skills: [
    {
      slug: "hello-world",
      name: "Hello world",
      description: "Says hello.",
      files: {
        "SKILL.md": "---\nname: Hello world\ndescription: Says hello.\nscope: global\n---\n\nSay hello to the user.\n",
      },
    },
    {
      slug: "multi-file",
      name: "Multi-file skill",
      description: "A skill with references.",
      files: {
        "SKILL.md": "---\nname: Multi-file skill\ndescription: A skill with references.\nscope: global\n---\n\nRead the references first.\n",
        "references/playbooks.md": "# Playbooks\n\n- Run step 1\n- Run step 2\n",
        "references/tools.md": "# Tools\n\n- Tool A\n- Tool B\n",
      },
    },
  ],
  routines: [
    {
      slug: "daily-check",
      name: "Daily check",
      description: "Runs every morning.",
      files: {
        "SKILL.md": "---\nname: Daily check\ndescription: Runs every morning.\nschedule: \"0 9 * * *\"\ntimezone: \"{timezone}\"\npaused: true\n---\n\nDo the daily check.\n\nAsk the importing user for:\n- Timezone (`{timezone}`)\n",
      },
      fillIns: [{ id: "timezone", label: "Timezone" }],
    },
  ],
  connectors: ["dingtalk"],
  meta: {
    createdAt: "2026-11-29T00:00:00.000Z",
    sourceName: "Test Bot",
  },
};

test("isTemplateDirectory returns false for non-directory", () => {
  const tmp = tmpDir();
  assert.strictEqual(isTemplateDirectory(join(tmp, "nope")), false);
  rmSync(tmp, { recursive: true });
});

test("isTemplateDirectory returns true when template.json exists", () => {
  const tmp = tmpDir();
  const dir = join(tmp, "my-tpl");
  mkdirSync(dir);
  writeFileSync(join(dir, "template.json"), "{}");
  assert.strictEqual(isTemplateDirectory(dir), true);
  rmSync(tmp, { recursive: true });
});

test("toDirectory writes the right structure", () => {
  const tmp = tmpDir();
  const dir = join(tmp, "out");
  toDirectory(MINIMAL_TEMPLATE, dir);

  // template.json exists
  const manifest = JSON.parse(readFileSync(join(dir, "template.json"), "utf8"));
  assert.strictEqual(manifest.format, "lumenbox-template/2");
  assert.strictEqual(manifest.profile.name, "Test Bot");
  assert.strictEqual(manifest.memory.length, 2);

  // skills
  const skillMd = readFileSync(join(dir, "skills/hello-world/SKILL.md"), "utf8");
  assert.ok(skillMd.includes("Says hello."));
  const refMd = readFileSync(join(dir, "skills/multi-file/references/playbooks.md"), "utf8");
  assert.ok(refMd.includes("Run step 1"));

  // routines
  const routineMd = readFileSync(join(dir, "routines/daily-check/SKILL.md"), "utf8");
  assert.ok(routineMd.includes("schedule:"));

  rmSync(tmp, { recursive: true });
});

test("fromDirectory reads back what toDirectory wrote", () => {
  const tmp = tmpDir();
  const dir = join(tmp, "roundtrip");
  toDirectory(MINIMAL_TEMPLATE, dir);
  const result = fromDirectory(dir);
  assert.ok(!("problem" in result), `fromDirectory failed: ${"problem" in result ? result.problem : ""}`);

  const t = result.template;
  assert.strictEqual(t.profile.name, "Test Bot");
  assert.strictEqual(t.memory.length, 2);
  assert.strictEqual(t.skills.length, 2);
  assert.strictEqual(t.routines.length, 1);
  assert.strictEqual(t.connectors[0], "dingtalk");

  // multi-file skill has references
  const mf = t.skills.find(s => s.slug === "multi-file");
  assert.ok(mf !== undefined);
  assert.ok("references/playbooks.md" in mf.files);
  assert.ok("references/tools.md" in mf.files);

  // routine fillIns parsed from "Ask the importing user for:" block
  assert.strictEqual(t.routines[0]!.fillIns.length, 1);
  assert.strictEqual(t.routines[0]!.fillIns[0]!.id, "timezone");

  rmSync(tmp, { recursive: true });
});

test("fromDirectory rejects directory without template.json", () => {
  const tmp = tmpDir();
  const result = fromDirectory(tmp);
  assert.ok("problem" in result);
  assert.ok(result.problem.includes("template.json"));
  rmSync(tmp, { recursive: true });
});

test("toZip → fromZip round-trip preserves the template", () => {
  const zip = toZip(MINIMAL_TEMPLATE);
  assert.ok(zip.length > 100, "zip should be non-trivial");
  assert.ok(zip[0] === 0x50 && zip[1] === 0x4b, "should start with PK");

  const result = fromZip(zip);
  assert.ok(!("problem" in result), `fromZip failed: ${"problem" in result ? result.problem : ""}`);

  const t = result.template;
  assert.strictEqual(t.profile.name, "Test Bot");
  assert.strictEqual(t.skills.length, 2);
  assert.strictEqual(t.routines.length, 1);
  assert.strictEqual(t.memory.length, 2);

  // multi-file skill references survived zip round-trip
  const mf = t.skills.find(s => s.slug === "multi-file");
  assert.ok(mf !== undefined);
  assert.ok(mf.files["references/playbooks.md"]?.includes("Run step 1"));
});

test("fromZip rejects a zip without template.json", () => {
  const tmp = tmpDir();
  mkdirSync(join(tmp, "empty-dir"));
  writeFileSync(join(tmp, "empty-dir/README.md"), "nothing here");
  // Create a zip of this directory manually using toZip of a minimal template, then modify
  // Actually let's just test with a nearly-empty zip
  const result = fromZip(Buffer.from("504b0506000000000000000000000000000000000000", "hex"));
  assert.ok("problem" in result);
  rmSync(tmp, { recursive: true });
});

test("directoryShelfTemplates discovers directory templates", () => {
  const tmp = tmpDir();
  const dir = join(tmp, "my-tpl");
  toDirectory(MINIMAL_TEMPLATE, dir);

  const templates = directoryShelfTemplates(tmp);
  assert.strictEqual(templates.length, 1);
  assert.strictEqual(templates[0]!.slug, "my-tpl");
  assert.strictEqual(templates[0]!.name, "Test Bot");
  assert.strictEqual(templates[0]!.skills.length, 2);
  assert.strictEqual(templates[0]!.routines.length, 1);
  assert.strictEqual(templates[0]!.memoryCount, 2);

  rmSync(tmp, { recursive: true });
});

test("directoryShelfTemplates ignores directories without template.json", () => {
  const tmp = tmpDir();
  mkdirSync(join(tmp, "not-a-template"));
  writeFileSync(join(tmp, "not-a-template/README.md"), "not a template");

  const templates = directoryShelfTemplates(tmp);
  assert.strictEqual(templates.length, 0);
  rmSync(tmp, { recursive: true });
});

// The page takes an archive a person was sent, so an archive is not ours to trust: one that claims,
// or turns out, to unpack to more than a template may hold is refused as a problem and not thrown.
test("an archive that unpacks to more than a template may hold is refused: by what it claims, and by what it turns out to be", () => {
  const entry = (name: string, raw: Buffer, claimed: number) => {
    const data = deflateRawSync(raw), header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(8, 8);
    header.writeUInt32LE(data.length, 18); header.writeUInt32LE(claimed, 22); header.writeUInt16LE(Buffer.byteLength(name), 26);
    return Buffer.concat([header, Buffer.from(name), data]);
  };
  const big = Buffer.alloc(5 * 1024 * 1024, 0x61); // 5 MB of one letter: a few kilobytes deflated
  const honest = fromZip(entry("t/template.json", big, big.length));
  assert.ok("problem" in honest && /more than a template file may be/.test(honest.problem), JSON.stringify(honest));
  const lying = fromZip(entry("t/template.json", big, 10)); // the header says ten bytes
  assert.ok("problem" in lying && /could not be unpacked within/.test(lying.problem), JSON.stringify(lying));
  assert.ok(entry("t/template.json", big, 10).length < 64 * 1024, "the refused archive is itself small: the cap is on what comes out");
});

test("a template is read from wherever a person has it and saved the way the flags say: one file, a directory, a zip", () => {
  const dir = tmpDir(), text = JSON.stringify(MINIMAL_TEMPLATE);
  try {
    const file = join(dir, "bot.lumenbox-template.json");
    assert.deepEqual(saveTemplate(text, "bot", ["-o", file], ["--dir", "--zip"]), { said: `Saved ${file} (${text.length} bytes). Hand it to someone; they import it the same way.` });
    const tree = join(dir, "tree"), zip = join(dir, "bot.zip");
    assert.match((saveTemplate(text, "bot", ["-o", tree, "--dir"], ["--dir", "--zip"]) as { said: string }).said, /Saved directory template to .*tree\//);
    assert.match((saveTemplate(text, "bot", ["--zip", "-o", zip], ["--dir", "--zip"]) as { said: string }).said, /bot\.zip \(\d+ bytes\)/);
    for (const path of [file, tree, zip]) {
      const read = readTemplatePath(path);
      assert.ok("text" in read, JSON.stringify(read));
      assert.equal((JSON.parse(read.text) as { profile: { name: string } }).profile.name, "Test Bot", path);
    }
    assert.deepEqual(readTemplatePath(join(dir, "missing.json")), { problem: `${join(dir, "missing.json")}: no such file or directory.` });
    assert.match((readTemplatePath(dir) as { problem: string }).problem, /^Directory template: /, "a directory with no template.json says so");
    assert.match((saveTemplate("{not a template", "bot", ["--zip"], ["--dir", "--zip"]) as { problem: string }).problem, /^Template parse error: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
