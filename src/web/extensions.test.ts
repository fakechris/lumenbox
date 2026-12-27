import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { clawHubProposal, searchClawHub } from "../host/clawhub.ts";
import { TeachDrafts } from "../host/teach-drafts.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { extensionsRoute, optionalSkills } from "./extensions.ts";

useTempDirCleanup();

const input = { owner: "example", slug: "outline", agentId: "agent1", boxId: "box1" };
const text = "---\nname: outline\ndescription: Outline a document\n---\nList the headings.\n";
const entry = { path: "SKILL.md", size: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") };

function reader(options: { owner?: string; path?: string; content?: string; status?: string } = {}) {
  return async (path: string) => {
    const skill = { slug: input.slug };
    if (path === "skills/outline?owner=example") {
      return JSON.stringify({ skill, owner: { handle: options.owner ?? input.owner }, latestVersion: { version: "1.2.0" } });
    }
    if (path === "skills/outline/versions/1.2.0?owner=example") {
      return JSON.stringify({ skill, version: { version: "1.2.0", security: { status: options.status ?? "clean" }, files: [{ ...entry, path: options.path ?? entry.path }] } });
    }
    assert.equal(path, "skills/outline/file?owner=example&version=1.2.0&path=SKILL.md");
    return options.content ?? text;
  };
}

test("extension discovery separates optional skills from defaults and rejects unsafe search results", async () => {
  const slugs = optionalSkills().map(item => item.slug);
  assert.ok(slugs.includes("diagnose") && slugs.includes("code-review"));
  assert.ok(!slugs.includes("ops-duty") && !slugs.includes("acting-for-them"));
  const hits = await searchClawHub("notes & docs", async path => {
    assert.match(path, /nonSuspiciousOnly=true&q=notes%20%26%20docs$/);
    const result = { ownerHandle: input.owner, slug: input.slug };
    return JSON.stringify({ results: [result, { ...result, slug: "../bad" }, { ...result, native: { skill: { isSuspicious: true } } }] });
  });
  assert.deepEqual(hits.map(hit => hit.url), ["https://clawhub.ai/example/skills/outline"]);
});

test("ClawHub rejects a changed owner, an unscanned release, unsafe files and changed bytes", async () => {
  await assert.rejects(clawHubProposal(input, reader({ owner: "other" })), /identity/);
  await assert.rejects(clawHubProposal(input, reader({ status: "pending" })), /clean scan/);
  await assert.rejects(clawHubProposal(input, reader({ path: "../SKILL.md" })), /path/);
  await assert.rejects(clawHubProposal(input, reader({ content: text.replace("List", "Read") })), /digest/);
});

test("access is checked before download and again before creating a pinned draft for one agent", async () => {
  const teachDrafts = new TeachDrafts(tempDir("extension-drafts-"));
  const host = { teachDrafts, registry: { agentsIn: () => [{ id: input.agentId }] } } as unknown as Parameters<typeof extensionsRoute>[0];
  let permitted = true, revoke = false, fetched = 0, status = 0;
  const run = (agentId: string) => extensionsRoute(host, { action: "draft", ...input, agentId }, {
    boxId: input.boxId, allowed: () => permitted, refused: () => false, log: () => {}, send: code => { status = code; },
  }, { searchClawHub, clawHubProposal: async target => {
    fetched++;
    if (revoke) permitted = false;
    return clawHubProposal(target, reader());
  } });
  await run("other");
  assert.equal(status, 403);
  assert.equal(fetched, 0);
  revoke = true;
  await run(input.agentId);
  assert.equal(status, 403);
  assert.equal(teachDrafts.list().length, 0);
  revoke = false;
  permitted = true;
  await run(input.agentId);
  assert.equal(status, 200);
  const [draft] = teachDrafts.list();
  assert.equal(draft?.status, "draft");
  assert.equal(draft?.source?.from, "https://clawhub.ai/example/skills/outline@1.2.0");
  assert.match(draft!.skill!, /scope: agent\nowner: id:agent1/);
});
