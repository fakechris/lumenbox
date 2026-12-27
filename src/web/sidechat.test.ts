import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRegistry } from "../agents/registry.ts";
import { branchMessages, markSidechats, sideReference } from "./sidechat.ts";
import { toDisplayEntries } from "./transcript.ts";

test("a side chat keeps a particular occurrence across restart, never an action or a later summary", t => {
  const root = mkdtempSync(join(tmpdir(), "sidechat-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const registry = new AgentRegistry(root);
  const { id } = registry.create({ name: "Ada" });
  const other = registry.create({ name: "Bob" });
  const rows = [
    { role: "user", text: "Background: April" },
    { role: "assistant", text: "Draft A" },
    { role: "user", text: "May instead" },
    { role: "assistant", text: "Draft A" },
  ];
  for (const agent of [id, other.id]) for (const row of rows) registry.appendTranscript(agent, row);
  const shown = toDisplayEntries(registry.readTranscript(id), []);
  markSidechats(registry, id, shown);
  const point = (i: number) => (shown[i] as { sidePoint?: string }).sidePoint;
  assert.notEqual(point(1), point(3));
  const side = "sidechat-" + point(1) + "-12345678";
  registry.appendTranscript(id, { role: "user", text: "How long?" }, side);
  registry.appendTranscript(id, { role: "assistant", text: "June" });
  registry.appendTranscript(id, { role: "summary", text: "July" });
  const reopened = new AgentRegistry(root);
  const messages = branchMessages(reopened, {}, id, side, false);
  assert.match(messages[0]!.content, /April.*\n.*Draft A/);
  assert.doesNotMatch(messages[0]!.content, /May|June|July|How long/);
  const shortened = branchMessages(reopened, {}, id, side, false, 12);
  assert.match(shortened[0]!.content, /omitted.*\n.*Draft A/);
  assert.doesNotMatch(shortened[0]!.content, /April|May/);
  assert.equal(sideReference(reopened, {}, other.id, side), undefined);
  assert.deepEqual(branchMessages(reopened, {}, id, side, true), []);
  assert.equal(reopened.readTranscript(id, side).length, 1);
  reopened.contextStore(id).advance("replace", 0);
  assert.throws(() => branchMessages(reopened, {}, id, side, false), /unavailable/);
});
