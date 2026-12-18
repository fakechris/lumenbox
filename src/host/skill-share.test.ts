import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { previewShare, skillShare } from "./skill-share.ts";
import { parseSkillFile, skillFrom } from "./skills.ts";

useTempDirCleanup();

const sample = {
  format: "skill-share/1", slug: "notes", description: "Prepare notes", setup: "Choose an account.",
  instructions: "Make a local draft.", schedule: "0 9 * * 1",
  assets: [{ path: "references/style.md", content: "Use short sentences." }],
};

test("a suggestion survives packaging without scheduling, granting delivery or launching an installer", async () => {
  const content = JSON.stringify(sample);
  const result = skillShare(content, new Map());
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
    const result = skillShare(JSON.stringify({ ...sample, ...patch }), held);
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

test("a portable helper keeps the whole sign-in flow without carrying the author's session", () => {
  const fixture = join(import.meta.dirname, "fixtures", "org-skill-hello");
  const read = (path: string) => readFileSync(join(fixture, path), "utf8");
  const { meta, body } = parseSkillFile(read("SKILL.md"));
  const helper = read("vendor/hello");
  const pkg = skillShare(JSON.stringify({
    ...sample, setup: [meta.install, meta.sign_in_start, meta.signed_in, body].join("\n"), instructions: "Run sh scripts/hello whoami.",
    assets: [
      { path: "assets/hello", content: helper },
      { path: "scripts/install.sh", content: read("scripts/install.sh").replace("../vendor/hello", "../assets/hello") },
      { path: "scripts/hello", content: read("scripts/hello") },
    ],
  }), new Map());
  assert.ok("files" in pkg);
  assert.equal(pkg.files["assets/hello"], helper);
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
