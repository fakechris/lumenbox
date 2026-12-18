import assert from "node:assert/strict";
import { test } from "node:test";
import { previewShare, skillShare } from "./skill-share.ts";
import { parseSkillFile, skillFrom } from "./skills.ts";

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
