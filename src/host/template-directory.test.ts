/**
 * Directory-based template format: round-trip between BotTemplate ↔ directory ↔ zip, the shelf
 * scanner that discovers directory templates beside JSON ones, and every refusal that keeps a
 * folder or a zip from reading outside itself, from blowing up, or from carrying what a v1 file
 * could not (INV-2372).
 */

import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { crc32, deflateRawSync } from "node:zlib";
import { type BotTemplate, TEMPLATE_FORMAT } from "./template.ts";
import {
  fromDirectory,
  toDirectory,
  isTemplateDirectory,
  fromZip,
  readTemplateAt,
  readTemplatePath,
  saveTemplate,
  toZip,
  directoryShelfTemplates,
} from "./template-directory.ts";
import { legacyTemplatePaths, shelfTemplates } from "./catalog.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** Every template that ships: the ones on the list, and the ported ones kept in `legacy/` (INV-2371). */
function shipped(): { slug: string; path: string }[] {
  return [...shelfTemplates().map(({ slug, path }) => ({ slug, path })), ...legacyTemplatePaths().map(path => ({ slug: `legacy/${path.split("/").pop()!.replace(/\.lumenbox-template\.json$/, "")}`, path }))];
}

function tmpDir(): string {
  return tempDir("tpl-dir-test-");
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
  // A real archive (central directory and all): rawZip, below, builds one byte by byte.
  const entry = (name: string, raw: Buffer, claimed: number) => rawZip([{ name, data: raw, method: 8, size: claimed }]);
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

// ── loading: no import cycle ────────────────────────────────────────────────────────

test("catalog.ts loads first without the template module cycle throwing (INV-2372)", () => {
  // A fresh process: in this one the modules are already loaded in a safe order.
  const catalog = fileURLToPath(new URL("./catalog.ts", import.meta.url));
  const template = fileURLToPath(new URL("./template.ts", import.meta.url));
  const script = `await import(${JSON.stringify(catalog)}); const t = await import(${JSON.stringify(template)}); console.log(t.TOOL_TIERS.desk.length > 0);`;
  const run = spawnSync(process.execPath, ["--experimental-transform-types", "--no-warnings", "--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "true");
});

// ── the shelf ───────────────────────────────────────────────────────────────────────

test("every template that ships reads through the path the server stamps with: the list's, and the legacy ones by path", () => {
  const shelf = shipped();
  assert.ok(shelfTemplates().length > 0 && legacyTemplatePaths().length === 56, "a list to pick from, and the 56 ported templates kept beside it");
  for (const entry of shelf) {
    const read = readTemplateAt(entry.path);
    assert.ok(!("problem" in read), `${entry.slug}: ${"problem" in read ? read.problem : ""}`);
  }
});

test("a template folder on the shelf is stamped from the folder, not read as a file", () => {
  const tmp = tmpDir();
  const dir = join(tmp, "folder-bot");
  toDirectory(MINIMAL_TEMPLATE, dir);
  const read = readTemplateAt(dir);
  assert.ok(!("problem" in read), "problem" in read ? read.problem : "");
  assert.equal(read.template.skills.length, 2);
  rmSync(tmp, { recursive: true });
});

// ── a folder: contained, bounded, the same rules as a v1 file ───────────────────────

function writtenFolder(): { tmp: string; dir: string } {
  const tmp = tmpDir();
  const dir = join(tmp, "tpl");
  assert.ok(!("problem" in toDirectory(MINIMAL_TEMPLATE, dir)));
  return { tmp, dir };
}

function refused(result: { template: BotTemplate } | { problem: string }, pattern: RegExp): void {
  assert.ok("problem" in result, "expected a refusal");
  assert.match(result.problem, pattern);
}

test("a folder refuses a symbolic link inside a skill, to a file or to a folder outside it", () => {
  const { tmp, dir } = writtenFolder();
  writeFileSync(join(tmp, "outside.md"), "secret from outside the template\n");
  symlinkSync(join(tmp, "outside.md"), join(dir, "skills/hello-world/leak.md"));
  refused(fromDirectory(dir), /leak\.md is a symbolic link/);
  rmSync(join(dir, "skills/hello-world/leak.md"));
  mkdirSync(join(tmp, "elsewhere"));
  writeFileSync(join(tmp, "elsewhere/SKILL.md"), "---\nname: x\ndescription: y\n---\n");
  symlinkSync(join(tmp, "elsewhere"), join(dir, "skills/linked"));
  refused(fromDirectory(dir), /skills\/linked is a symbolic link/);
  rmSync(tmp, { recursive: true });
});

test("a folder refuses a file over the per-file limit, a binary, and a skill folder without SKILL.md", () => {
  const { tmp, dir } = writtenFolder();
  writeFileSync(join(dir, "skills/hello-world/big.md"), "x".repeat(256 * 1024 + 1));
  refused(fromDirectory(dir), /big\.md is 262145 bytes/);
  rmSync(join(dir, "skills/hello-world/big.md"));
  writeFileSync(join(dir, "skills/hello-world/blob.md"), Buffer.from([0xff, 0xfe, 0x00, 0x80]));
  refused(fromDirectory(dir), /blob\.md is not UTF-8 text/);
  rmSync(join(dir, "skills/hello-world/blob.md"));
  mkdirSync(join(dir, "skills/empty"));
  writeFileSync(join(dir, "skills/empty/notes.md"), "no SKILL.md here\n");
  refused(fromDirectory(dir), /skills\/empty has no SKILL\.md/);
  rmSync(tmp, { recursive: true });
});

test("a folder refuses more than its total size, and more entries than it may hold", () => {
  const { tmp, dir } = writtenFolder();
  for (let i = 0; i < 9; i += 1) writeFileSync(join(dir, `skills/hello-world/part-${i}.md`), "y".repeat(250 * 1024));
  refused(fromDirectory(dir), /more than 2097152 bytes/);
  rmSync(tmp, { recursive: true });
  const crowded = writtenFolder();
  mkdirSync(join(crowded.dir, "skills/hello-world/many"));
  for (let i = 0; i < 2001; i += 1) writeFileSync(join(crowded.dir, `skills/hello-world/many/${i}.md`), "z");
  refused(fromDirectory(crowded.dir), /more than 2000 files and folders/);
  rmSync(crowded.tmp, { recursive: true });
});

test("a folder is held to the v1 rules: a skill a v1 file may not carry is refused the same way", () => {
  const { tmp, dir } = writtenFolder();
  writeFileSync(join(dir, "skills/hello-world/SKILL.md"), "---\nname: Hello world\ndescription: Says hello.\nowner: someone\n---\n\nHi.\n");
  refused(fromDirectory(dir), /carries "owner:", which never travels/);
  writeFileSync(join(dir, "skills/hello-world/SKILL.md"), "---\nname: Hello world\ndescription: Says hello.\n---\n\nThe key is sk-abcdefghijklmnopqrstuvwxyz0123.\n");
  refused(fromDirectory(dir), /looks like it holds a credential/);
  rmSync(tmp, { recursive: true });
});

test("a folder's template.json must say lumenbox-template/2 and lists skills by folder name only, never what it would silently drop", () => {
  const { tmp, dir } = writtenFolder();
  const manifest = JSON.parse(readFileSync(join(dir, "template.json"), "utf8"));
  writeFileSync(join(dir, "template.json"), JSON.stringify({ ...manifest, format: "lumenbox-template/1" }));
  refused(fromDirectory(dir), /a template folder is lumenbox-template\/2/);
  // The list names folders; an entry that holds a skill, or names one that is not there, would be dropped, so it is refused.
  const { skills: _skills, routines: _routines, ...bare } = manifest;
  for (const [listed, why] of [
    [{ skills: [{ slug: "hello-world", files: { "SKILL.md": "x" } }] }, /lists skills with "files" in an entry/],
    [{ skills: ["hello-world", "not-there"] }, /lists skills "not-there", and there is no skills\/not-there\/SKILL\.md/],
    [{ skills: ["hello-world", "hello-world"] }, /lists skills with "hello-world" twice/],
    [{ skills: "hello-world" }, /lists skills as something that is not a list/],
    [{ skills: [{ slug: "hello-world", fillIns: [] }] }, /fill-ins that are not a routine's list/],
    [{ routines: [{ slug: "daily-check", fillIns: [{ id: "timezone" }] }] }, /a fill-in that has no id and label/],
  ] as const) {
    writeFileSync(join(dir, "template.json"), JSON.stringify({ ...bare, ...listed }));
    refused(fromDirectory(dir), why);
  }
  rmSync(tmp, { recursive: true });
});

/** What a template installs, as text to compare: order, fill-ins and files as they are; names and descriptions left out. */
function installs(template: BotTemplate): string {
  const entry = (one: BotTemplate["skills"][number] & { fillIns?: unknown }) => ({ slug: one.slug, files: one.files, ...(one.fillIns !== undefined ? { fillIns: one.fillIns } : {}) });
  const { skills, routines, ...rest } = template;
  return JSON.stringify({ ...rest, skills: skills.map(entry), routines: routines.map(entry) });
}

test("every template that ships installs the same from a file, a folder and a zip: order, fill-ins and files (INV-2376)", () => {
  const tmp = tmpDir();
  const shelf = shipped();
  assert.ok(shelf.length > 56, "the list and the legacy folder are both checked");
  let withFillIns = 0, outOfNameOrder = 0;
  for (const entry of shelf) {
    const read = readTemplateAt(entry.path);
    assert.ok("template" in read, `${entry.slug}: ${"problem" in read ? read.problem : ""}`);
    const template = read.template;
    if (template.routines.some(routine => routine.fillIns.length > 0)) withFillIns += 1;
    const slugs = template.skills.map(skill => skill.slug);
    if (slugs.join() !== [...slugs].sort((a, b) => a.localeCompare(b)).join()) outOfNameOrder += 1;

    const dir = join(tmp, entry.slug.replace("/", "-"));
    assert.ok("written" in toDirectory(template, dir), entry.slug);
    const fromFolder = fromDirectory(dir), fromArchive = fromZip(toZip(template));
    for (const [how, back] of [["folder", fromFolder], ["zip", fromArchive]] as const) {
      assert.ok("template" in back, `${entry.slug} by ${how}: ${"problem" in back ? back.problem : ""}`);
      assert.equal(installs(back.template), installs(template), `${entry.slug} by ${how}`);
      // A name and a description are the SKILL.md's own: said once, in its frontmatter.
      for (const one of [...back.template.skills, ...back.template.routines]) {
        const head = /^---\n([\s\S]*?)\n---/.exec(one.files["SKILL.md"]!)?.[1] ?? "";
        const said = /^description:\s*(.*)$/m.exec(head)?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2");
        if (said !== undefined && said !== "" && !/^[>|]/.test(said)) assert.equal(one.description, said, `${entry.slug}/${one.slug}: the description is the frontmatter's`);
      }
    }
    // And the other way: a folder read and written again is the same bytes, file for file.
    assert.ok("template" in fromFolder);
    const again = join(tmp, `${entry.slug.replace("/", "-")}-again`);
    assert.ok("written" in toDirectory(fromFolder.template, again), entry.slug);
    const walk = (root: string, at = ""): string[] => readdirSync(join(root, at), { withFileTypes: true }).flatMap(found => (found.isDirectory() ? walk(root, join(at, found.name)) : [join(at, found.name)])).sort();
    assert.deepEqual(walk(again), walk(dir), `${entry.slug}: the same files`);
    for (const file of walk(dir)) assert.ok(readFileSync(join(again, file)).equals(readFileSync(join(dir, file))), `${entry.slug}/${file}: the same bytes`);
  }
  assert.ok(withFillIns > 0 && outOfNameOrder > 0, "the shelf holds routines with fill-ins and skills out of name order, so this checked both");
  rmSync(tmp, { recursive: true });
});

test("a folder written before the manifest held order and fill-ins still reads: by name, with the fill-ins its routine asks for", () => {
  const { tmp, dir } = writtenFolder();
  const manifest = JSON.parse(readFileSync(join(dir, "template.json"), "utf8"));
  const { skills: _skills, routines: _routines, ...bare } = manifest;
  writeFileSync(join(dir, "template.json"), JSON.stringify(bare));
  mkdirSync(join(dir, "routines/old-routine"), { recursive: true });
  writeFileSync(join(dir, "routines/old-routine/SKILL.md"), "---\nname: Old routine\ndescription: Runs daily.\nschedule: \"0 9 * * *\"\n---\n\nRun.\n\nAsk the importing user for:\n- Timezone (`{timezone}`)\n- Chat to post in (`{chat}`)\n");
  const read = fromDirectory(dir);
  assert.ok("template" in read, "problem" in read ? read.problem : "");
  const slugs = read.template.skills.map(skill => skill.slug);
  assert.deepEqual(slugs, [...slugs].sort((a, b) => a.localeCompare(b)));
  assert.deepEqual(read.template.routines.find(routine => routine.slug === "old-routine")!.fillIns, [{ id: "timezone", label: "Timezone" }, { id: "chat", label: "Chat to post in" }]);
  // A folder added by hand, not in the list, follows the listed ones.
  writeFileSync(join(dir, "template.json"), JSON.stringify({ ...bare, skills: [slugs[slugs.length - 1]] }));
  const partly = fromDirectory(dir);
  assert.ok("template" in partly, "problem" in partly ? partly.problem : "");
  assert.deepEqual(partly.template.skills.map(skill => skill.slug), [slugs[slugs.length - 1], ...slugs.slice(0, -1)]);
  rmSync(tmp, { recursive: true });
});

test("hidden files stay behind: a folder made on a Mac imports", () => {
  const { tmp, dir } = writtenFolder();
  writeFileSync(join(dir, "skills/hello-world/.DS_Store"), Buffer.from([0x00, 0x01, 0xff]));
  mkdirSync(join(dir, ".git"));
  const read = fromDirectory(dir);
  assert.ok(!("problem" in read), "problem" in read ? read.problem : "");
  assert.deepEqual(Object.keys(read.template.skills.find(s => s.slug === "hello-world")!.files), ["SKILL.md"]);
  rmSync(tmp, { recursive: true });
});

test("toDirectory refuses a folder that is not empty, and a path that would land outside it", () => {
  const { tmp, dir } = writtenFolder();
  const again = toDirectory(MINIMAL_TEMPLATE, dir);
  assert.ok("problem" in again && /not an empty folder/.test(again.problem));
  const escaping: BotTemplate = { ...MINIMAL_TEMPLATE, skills: [{ ...MINIMAL_TEMPLATE.skills[0]!, files: { "SKILL.md": "x", "../../../escaped.md": "x" } }] };
  const out = toDirectory(escaping, join(tmp, "fresh"));
  assert.ok("problem" in out && /is not a path inside the template/.test(out.problem));
  assert.deepEqual(readdirSync(tmp), ["tpl"], "nothing was written, inside the target or beside it");
  rmSync(tmp, { recursive: true });
});

// ── a zip: read in memory, refusing what it does not understand ─────────────────────

interface RawEntry {
  name: string;
  data?: Buffer;
  method?: number;
  flags?: number;
  /** Unix mode in the external attributes; the default is a regular file. */
  mode?: number;
  /** Declared uncompressed size, when it should lie. */
  size?: number;
  crc?: number;
}

/** A zip built byte by byte, so a test can say exactly what is wrong with it. */
function rawZip(entries: RawEntry[], end: { entries?: number } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const data = entry.data ?? Buffer.from("x");
    const method = entry.method ?? 0;
    const stored = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(entry.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(entry.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(entry.crc ?? crc32(data), 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(entry.size ?? data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, stored);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(entry.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(entry.crc ?? crc32(data), 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(entry.size ?? data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + stored.length;
  }
  const size = centrals.reduce((sum, part) => sum + part.length, 0);
  const tail = Buffer.alloc(22);
  tail.writeUInt32LE(0x06054b50, 0);
  tail.writeUInt16LE(end.entries ?? entries.length, 8);
  tail.writeUInt16LE(end.entries ?? entries.length, 10);
  tail.writeUInt32LE(size, 12);
  tail.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, tail]);
}

const MANIFEST_ENTRY: RawEntry = { name: "t/template.json", data: Buffer.from(JSON.stringify({ format: "lumenbox-template/2", profile: { name: "Z", description: "A zip." } })) };

test("a hand-built zip with a template in its top folder imports, data descriptor flag and all", () => {
  const read = fromZip(rawZip([{ ...MANIFEST_ENTRY, flags: 0x0008, method: 8 }, { name: "t/README.md" }]));
  assert.ok(!("problem" in read), "problem" in read ? read.problem : "");
  assert.equal(read.template.profile.name, "Z");
});

test("a zip entry that climbs out, or is absolute, is refused", () => {
  refused(fromZip(rawZip([MANIFEST_ENTRY, { name: "t/../../evil.md" }])), /leaves the template's folder/);
  refused(fromZip(rawZip([MANIFEST_ENTRY, { name: "/etc/evil.md" }])), /absolute or leaves/);
  refused(fromZip(rawZip([MANIFEST_ENTRY, { name: "t\\..\\evil.md" }])), /absolute or leaves/);
  refused(fromZip(rawZip([MANIFEST_ENTRY, { name: "C:/evil.md" }])), /absolute or leaves/);
});

test("a zip entry that is a symbolic link is refused", () => {
  refused(fromZip(rawZip([MANIFEST_ENTRY, { name: "t/skills/a/SKILL.md", data: Buffer.from("/etc/passwd"), mode: 0o120777 }])), /symbolic link/);
});

test("an encrypted zip entry, an unknown compression method and zip64 are refused by name", () => {
  refused(fromZip(rawZip([MANIFEST_ENTRY, { name: "t/a.md", flags: 0x0001 }])), /is encrypted/);
  refused(fromZip(rawZip([MANIFEST_ENTRY, { name: "t/a.md", method: 12 }])), /compression method 12/);
  refused(fromZip(rawZip([MANIFEST_ENTRY, { name: "t/a.md", size: 0xffffffff }])), /zip64/);
  refused(fromZip(rawZip([MANIFEST_ENTRY], { entries: 0xffff })), /Zip64/);
});

test("a zip bomb is refused at its header, and an entry that inflates past what it declares is refused", () => {
  const huge = Buffer.alloc(50 * 1024 * 1024);
  const bomb = rawZip([MANIFEST_ENTRY, { name: "t/skills/a/bomb.md", data: huge, method: 8 }]);
  assert.ok(bomb.length < 200 * 1024, "the bomb is small on disk");
  refused(fromZip(bomb), /bomb\.md": 52428800 bytes is more than a template file may be/);
  const liar = rawZip([MANIFEST_ENTRY, { name: "t/skills/a/liar.md", data: Buffer.alloc(200 * 1024), method: 8, size: 10 }]);
  refused(fromZip(liar), /could not be unpacked within its declared 10 bytes/);
});

test("a zip with too many entries, too much in all, a duplicate name or a bad CRC is refused", () => {
  refused(fromZip(rawZip([MANIFEST_ENTRY], { entries: 2001 })), /2001 entries/);
  const parts = Array.from({ length: 9 }, (_, i) => ({ name: `t/skills/a/${i}.md`, data: Buffer.alloc(250 * 1024, 0x61), method: 8 }));
  refused(fromZip(rawZip([MANIFEST_ENTRY, ...parts])), /unpacks to more than 2097152 bytes/);
  refused(fromZip(rawZip([MANIFEST_ENTRY, { name: "t/a.md" }, { name: "t/a.md" }])), /appears twice/);
  refused(fromZip(rawZip([MANIFEST_ENTRY, { name: "t/a.md", crc: 1 }])), /fails its CRC check/);
});

test("toZip names its top folder safely, whatever the template's source name says", () => {
  const zip = toZip({ ...MINIMAL_TEMPLATE, meta: { sourceName: "../../Evil Bot" } });
  const names: string[] = zip.toString("latin1").match(/[a-z-]+\/template\.json/g) ?? [];
  assert.ok(names.includes("evil-bot/template.json"), names.join(", "));
  assert.ok(!zip.includes(Buffer.from("../")));
});
