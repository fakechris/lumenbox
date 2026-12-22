import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { previewShare, readShare, skillShare } from "./skill-share.ts";
import { loadSkills, parseSkillFile, skillFrom } from "./skills.ts";

useTempDirCleanup();

const sample = {
  format: "skill-share/1", slug: "notes", description: "Prepare notes", setup: "Choose an account.",
  instructions: "Make a local draft.", schedule: "0 9 * * 1",
  assets: [{ path: "references/style.md", content: "Use short sentences." }],
};

test("relocation accepts the box's symlinked work root but refuses links under skills", async () => {
  const parent = tempDir("skill-share-work-");
  const work = join(parent, "work"), realWork = join(parent, "real-work");
  const folder = join(realWork, "skills", "notes", "vendor");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "helper"), "original bytes\n");
  writeFileSync(join(realWork, "private"), "not a helper");
  symlinkSync(realWork, work, "dir");
  symlinkSync(join(realWork, "private"), join(folder, "other"));
  const previousWork = process.env.AGENTBOX_WORK_DIR;
  process.env.AGENTBOX_WORK_DIR = work;
  const { downloadFile } = await import("../boxd/fs-service.ts").finally(() => {
    if (previousWork === undefined) delete process.env.AGENTBOX_WORK_DIR;
    else process.env.AGENTBOX_WORK_DIR = previousWork;
  });
  const load = (file: string) => readShare({
    readFile: async () => ({
      content: JSON.stringify({ ...sample, assets: [{ path: "assets/helper", copyFrom: "notes/vendor/" + file }] }),
    }),
    downloadFile: path => downloadFile({ path }),
  }, work, sample.slug, new Map());
  const result = await load("helper");
  assert.ok("files" in result, "why" in result ? result.why : undefined);
  assert.equal(result.files["assets/helper"], "original bytes\n");
  const escaped = await load("other");
  assert.ok("why" in escaped);
  assert.match(escaped.why, /Could not copy notes\/vendor\/other/);
});

test("relocation accepts a discovered Skill directory with uppercase letters and spaces", async () => {
  const folder = "Hello Vendor";
  const source = {
    listDir: async (path: string) => ({ entries: path === "/work/skills" ? [{ name: folder, type: "directory" }] : [] }),
    readFile: async () => ({ content: "---\ndescription: Say hello\n---\nRun the helper." }),
  };
  const { skills } = await loadSkills(source, [], "/work/skills");
  assert.equal(skills[0]?.slug, folder);
  const copyFrom = folder + "/vendor/hello";
  const result = await readShare({
    readFile: async () => ({
      content: JSON.stringify({ ...sample, assets: [{ path: "assets/hello", copyFrom }] }),
    }),
    downloadFile: async path => {
      assert.equal(path, "/work/skills/" + copyFrom);
      return { path, base64: Buffer.from("original bytes\n").toString("base64") };
    },
  }, "/work", sample.slug, new Map());
  assert.ok("files" in result, "why" in result ? result.why : undefined);
  assert.equal(result.files["assets/hello"], "original bytes\n");
  assert.equal(result.relocations?.["assets/hello"], copyFrom);
});

test("a suggestion survives packaging without scheduling, granting delivery or launching an installer", async () => {
  const content = JSON.stringify(sample);
  const result = await skillShare(content, new Map());
  assert.ok("files" in result);
  const parsed = parseSkillFile(result.files["SKILL.md"]!);
  assert.deepEqual(parsed.meta, { description: sample.description });
  assert.match(parsed.body, /0 9 \* \* 1/);
  const read = skillFrom(sample.slug, parsed);
  assert.ok("skill" in read);
  assert.equal(read.skill.schedule, undefined);
  assert.equal(result.files["references/style.md"], sample.assets[0]!.content);
  const link = await previewShare({ readFile: async path => {
    assert.equal(path, "/work/skill-drafts/notes.json");
    return { content };
  } }, "/work", "my box", sample.slug, new Map());
  assert.ok(link.text.includes("do not repeat it"));
  assert.ok(!link.text.includes(result.digest));
  assert.ok(link.skillPreview);
  assert.deepEqual(Object.fromEntries(new URL(link.skillPreview, "https://example.test").searchParams),
    { view: "settings", pane: "mine", skillDraft: "notes", source: "my box", digest: result.digest });
  assert.equal(link.text.includes(sample.instructions), false);
});

test("draft validation never falls back to packaging the live skill", async () => {
  const held = new Map([["example", "private-example-value-123456"]]);
  for (const patch of [
    { description: "Task\ntrigger: webhook" }, { tenant: "mine" }, { schedule: "invalid time" },
    { assets: [{ path: "scripts/../config", content: "no" }] },
    { assets: [{ path: "scripts/.profile", content: "no" }] },
    { assets: [...sample.assets, ...sample.assets] },
    { assets: [{ path: "scripts/run", content: "private-example-value-123456" }] },
  ]) {
    const result = await skillShare(JSON.stringify({ ...sample, ...patch }), held);
    assert.ok("code" in result, JSON.stringify(patch));
    assert.doesNotMatch(result.why, /private-example-value/);
  }
  const box = { readFile: async () => ({ content: JSON.stringify(sample), truncated: true }) };
  assert.ok("isError" in await previewShare(box, "/work", "a", "notes", held));
});

test("an out-of-layout helper points to the draft entry and can be repackaged without editing the source", async () => {
  const vendor = { path: "vendor/helper", content: "#!/bin/sh\necho ready" };
  const installer = { path: "scripts/install.sh", content: 'cp "$here/vendor/helper" "$tools/bin/helper"' };
  const draft = { ...sample, assets: [installer, vendor] };
  const preview = (assets: typeof draft.assets) => previewShare({
    readFile: async () => ({ content: JSON.stringify({ ...draft, assets }) }),
  }, "/work", "mine", sample.slug, new Map());
  const refused = await preview(draft.assets);
  assert.equal(refused.isError, true);
  assert.equal(refused.skillPreview, undefined);
  assert.match(refused.text, /assets\[1\]\.path.*vendor\/.*update every reference.*retry PackTemplate/);
  const fixed = [{ ...installer, content: installer.content.replace("vendor/", "assets/") }, { ...vendor, path: "assets/helper" }];
  assert.ok((await preview(fixed)).skillPreview);
  assert.equal(vendor.path, "vendor/helper");
  assert.match(installer.content, /vendor\/helper/);
});

test("a portable helper keeps the whole sign-in flow without carrying the author's session", async () => {
  const fixture = join(import.meta.dirname, "fixtures", "org-skill-hello");
  const read = (path: string) => readFileSync(join(fixture, path), "utf8");
  const { meta, body } = parseSkillFile(read("SKILL.md"));
  const helper = read("vendor/hello");
  const copyFrom = "org-skill-hello/vendor/hello";
  const draft = {
    ...sample, setup: [meta.install, meta.sign_in_start, meta.signed_in, body].join("\n"), instructions: "Run sh scripts/hello whoami.",
    assets: [
      { path: "assets/hello", copyFrom },
      { path: "scripts/install.sh", content: read("scripts/install.sh").replace("../vendor/hello", "../assets/hello") },
      { path: "scripts/hello", content: read("scripts/hello") },
    ],
  };
  const load = (assets: unknown[], bytes = Buffer.from(helper), resolved?: string, held = new Map<string, string>()) => readShare({
    readFile: async () => ({ content: JSON.stringify({ ...draft, assets }) }),
    downloadFile: async path => {
      if (path === "/work/skills/org-skill-hello/scripts/install.sh") {
        return { path, base64: Buffer.from(read("scripts/install.sh")).toString("base64") };
      }
      assert.equal(path, "/work/skills/" + copyFrom);
      return { path: resolved ?? path, base64: bytes.toString("base64") };
    },
  }, "/work", sample.slug, held);
  const refused = await load([{ path: "assets/hello", copyFrom, content: "echo DEMO-CODE-1234" }]);
  assert.ok("why" in refused);
  assert.match(refused.why, /assets\/hello.*remove content.*retry PackTemplate/);
  const stale = await load([draft.assets[0], { path: "scripts/install.sh", copyFrom: "org-skill-hello/scripts/install.sh" }]);
  assert.ok("why" in stale);
  assert.match(stale.why, /scripts\/install\.sh.*vendor\/hello.*inline content.*assets\/hello.*retry PackTemplate/);
  for (const rejected of [
    await load([{ path: "assets/hello", copyFrom: "../sessions/hello" }]),
    await load(draft.assets, Buffer.from([0xff])),
    await load(draft.assets, Buffer.from(helper), "/work/somewhere-else/hello"),
    await load(draft.assets, Buffer.from(helper + "\nprivate-example-value-123456"), undefined, new Map([["example", "private-example-value-123456"]])),
  ]) {
    assert.ok("why" in rejected);
    assert.doesNotMatch(rejected.why, /private-example-value/);
  }
  const pkg = await load(draft.assets);
  assert.ok("files" in pkg);
  assert.equal(pkg.files["assets/hello"], helper);
  assert.equal(pkg.relocations?.["assets/hello"], copyFrom);
  assert.match(pkg.files["SKILL.md"]!, /sh scripts\/hello login/);
  const cwd = tempDir("skill-share-sign-in-"), author = join(cwd, "author"), member = join(cwd, "member");
  for (const [name, data] of Object.entries(pkg.files)) {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
  const run = (tools: string, ...args: string[]) => spawnSync("sh", args, {
    cwd, encoding: "utf8", env: { ...process.env, LUMENBOX_TOOLS: tools },
  });
  assert.equal(run(author, "scripts/install.sh").status, 0);
  assert.equal(run(author, "scripts/hello", "login").status, 0);
  assert.equal(run(author, "scripts/hello", "confirm", "fixture-author").status, 0);
  assert.equal(run(member, "scripts/install.sh").status, 0);
  assert.equal(run(member, "scripts/hello", "whoami").status, 1);
  assert.equal(run(member, "scripts/hello", "confirm", "fixture-member").status, 1);
  assert.match(run(member, "scripts/hello", "login").stdout, /HELLO-1234/);
  const pending = run(member, "scripts/hello", "login", "--status");
  assert.equal(pending.status, 1);
  assert.match(pending.stdout, /Waiting for device authorization/);
  assert.equal(run(member, "scripts/hello", "whoami").status, 1);
  assert.equal(run(member, "scripts/hello", "confirm", "fixture-member").status, 0);
  assert.equal(run(member, "scripts/hello", "login", "--status").status, 0);
  assert.equal(run(member, "scripts/hello", "whoami").stdout.trim(), "fixture-member");
  assert.equal(run(author, "scripts/hello", "whoami").stdout.trim(), "fixture-author");
});

test("relocation checks generated instructions without mistaking the new path or a longer filename for the old one", async () => {
  const draft = { ...sample, assets: [{ path: "assets/vendor/hello", copyFrom: "notes/vendor/hello" }] };
  const build = (instructions: string) => skillShare(JSON.stringify({ ...draft, instructions }), new Map(), async () => "helper");
  const stale = await build("Run ./vendor/hello.");
  assert.ok("why" in stale);
  assert.match(stale.why, /SKILL\.md.*vendor\/hello.*draft setup or instructions/);
  assert.ok("files" in await build("Run `./assets/vendor/hello`, not the unrelated `vendor/hello-world`."));
});

test("relocation allows an explicit install destination with the same basename", async () => {
  const build = (copyFrom: string, content: string) => skillShare(JSON.stringify({ ...sample, assets: [
    { path: "assets/hello", copyFrom },
    { path: "scripts/install.sh", content },
  ] }), new Map(), async () => "original bytes\n");
  const installer = 'cp "$(dirname "$0")/../assets/hello" "$LUMENBOX_TOOLS/bin/hello"';
  assert.ok("files" in await build("notes/hello", installer));
  assert.ok("files" in await build("notes/vendor/hello", installer));
  assert.ok("why" in await build("notes/hello", installer.replace("../assets/hello", "../skills/notes/hello")));
  const stale = await build("notes/vendor/hello", installer.replace("../assets/hello", "../vendor/hello"));
  assert.ok("why" in stale);
  assert.match(stale.why, /scripts\/install\.sh.*vendor\/hello.*assets\/hello/);
});

test("skill-share/1 carries optional change note without altering SKILL.md and rejects over-long or secret-bearing notes (INV-3393)", async () => {
  const held = new Map([["API_KEY", "vault-synthetic-note-secret-12345"]]);
  const ok = await skillShare(JSON.stringify({ ...sample, note: "  Clarify account setup step  " }), held);
  assert.ok("files" in ok);
  assert.equal(ok.note, "Clarify account setup step");
  assert.doesNotMatch(ok.files["SKILL.md"]!, /Clarify account setup step/);
  const tooLong = await skillShare(JSON.stringify({ ...sample, note: "a".repeat(501) }), held);
  assert.ok("code" in tooLong && tooLong.code === "invalid");
  const badType = await skillShare(JSON.stringify({ ...sample, note: 123 }), held);
  assert.ok("code" in badType && badType.code === "invalid");
  const leaked = await skillShare(JSON.stringify({ ...sample, note: "Uses vault-synthetic-note-secret-12345" }), held);
  assert.ok("code" in leaked && leaked.code === "credential");
  assert.doesNotMatch(leaked.why, /vault-synthetic-note-secret/);
});
