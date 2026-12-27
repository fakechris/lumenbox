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
  for (const agent of [id, other.id]) {
    registry.appendTranscript(agent, { role: "user", host: true, text: "[agent] background check" });
    registry.appendTranscript(agent, { role: "assistant", text: "Hidden result" });
    for (const row of rows) registry.appendTranscript(agent, row);
  }
  const shown = toDisplayEntries(registry.readTranscript(id), []);
  markSidechats(registry, id, shown);
  const point = (i: number) => (shown[i] as { sidePoint?: string }).sidePoint;
  assert.equal(point(1), undefined);
  assert.notEqual(point(3), point(5));
  const side = "sidechat-" + point(3) + "-12345678";
  registry.appendTranscript(id, { role: "user", text: "How long?" }, side);
  registry.appendTranscript(id, { role: "assistant", text: "June" });
  registry.appendTranscript(id, { role: "summary", text: "July" });
  const reopened = new AgentRegistry(root);
  const messages = branchMessages(reopened, {}, id, side, false);
  assert.match(messages[0]!.content, /April.*\n.*Draft A/);
  assert.doesNotMatch(messages[0]!.content, /Hidden result|May|June|July|How long/);
  const shortened = branchMessages(reopened, {}, id, side, false, 12);
  assert.match(shortened[0]!.content, /omitted.*\n.*Draft A/);
  assert.doesNotMatch(shortened[0]!.content, /April|May/);
  assert.equal(sideReference(reopened, {}, other.id, side), undefined);
  assert.deepEqual(branchMessages(reopened, {}, id, side, true), []);
  assert.equal(reopened.readTranscript(id, side).length, 1);
  reopened.contextStore(id).advance("replace", 0);
  assert.throws(() => branchMessages(reopened, {}, id, side, false), /unavailable/);
});

test("a phone's grouped message ends at the last desktop bubble and reopens branches on either bubble", t => {
  const root = mkdtempSync(join(tmpdir(), "sidechat-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const registry = new AgentRegistry(root);
  const { id } = registry.create({ name: "Ada" });
  registry.appendTranscript(id, { role: "user", fromPerson: true, text: "one\n\ntwo", causedBy: ["a", "b"], personRanges: [[0, 3], [5, 8]] });
  registry.appendTranscript(id, { role: "assistant", text: "later" });
  const rows = registry.readTranscript(id);
  const desktop = toDisplayEntries(rows, []);
  markSidechats(registry, id, desktop);
  const points = desktop.map(row => row.kind === "text" && row.sidePoint);
  const ids = points.slice(0, 2).map(point => `sidechat-${point}-12345678`);
  for (const side of ids) registry.appendTranscript(id, { role: "user", text: "Why?" }, side);
  const phone = toDisplayEntries(rows, [], undefined, false, undefined, undefined, undefined, "v1");
  markSidechats(registry, id, phone);
  assert.deepEqual(phone.map(row => row.kind === "text" && row.sidePoint), points.slice(1));
  assert.deepEqual(phone[0]?.kind === "text" && phone[0].sidechats?.map(link => link.id), ids);
  assert.deepEqual(sideReference(registry, {}, id, ids[1]!)?.map(word => word.text), ["one", "two"]);
});
