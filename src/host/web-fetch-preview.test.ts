import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rmSync, writeFileSync } from "node:fs";
import { AgentRegistry } from "../agents/registry.ts";
import { TestBus } from "../agents/testing/bus.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { previewBatch } from "../testing/web-fetch-preview.ts";
import { dispatchTool, type ToolContext } from "./tools.ts";
import { archiveView } from "./evidence-view.ts";
import { parseReadOutcome } from "./read-outcome.ts";
import { storableResult } from "./turn.ts";
import { findKeptResult } from "./results.ts";

useTempDirCleanup();

test("batch previews need a matching recoverable result and preserve targeted reads across restart", async () => {
  const home = tempDir("fetch-preview-"), dir = join(home, "agents");
  const registry = new AgentRegistry(dir), agent = registry.create({ name: "Ada" });
  const scope = { agentId: agent.id, conversation: "fork/sample", home, readKept: true };
  const url = "https://example.com/start", finalUrl = "https://example.com/terms";
  let fetches = 0;
  const text = "[Details](https://example.com/info)\n" + "Standard terms apply. ".repeat(220) + "Exception: closed on Sundays.";
  const context = (registry: AgentRegistry, conversation = scope.conversation) => ({
    agent, registry, bus: new TestBus(registry, async () => {}), fetchedHome: home, conversation,
    webFetch: async () => {
      fetches++;
      return { url: finalUrl, title: "Terms", text, fullText: text, bytes: text.length, contentType: "text/html",
        truncated: false, completeness: "full", shape: { chars: text.length, prose: 1, links: 1 }, meta: {} };
    },
  }) as unknown as ToolContext;
  const page = await dispatchTool("WebFetch", { url }, context(registry));
  const item = { name: "WebFetch", call: "a", text: archiveView(page.text) };
  const saved = (call: string, body: string, root = home) => storableResult(
    { type: "tool_result", tool_use_id: call, content: body }, undefined,
    { agent: { id: agent.id, name: "Ada" }, turnId: "t", tool: item.name, conversation: scope.conversation, home: root });
  // The normal page pointer alone cannot restore a transcript excerpt by call ID.
  saved("a", page.text);
  assert.deepEqual(previewBatch([item], scope, 500), [item.text]);
  const invalid = join(home, "not-a-directory");
  writeFileSync(invalid, "file");
  saved("b", item.text, invalid);
  assert.deepEqual(previewBatch([{ ...item, call: "b" }], scope, 500), [item.text]);
  // Model an existing result archive, with no host path in the body.
  for (const call of ["a", "b"]) saved(call, item.text);
  const batch = [item, { ...item, call: "b" }, { ...item, call: "c", full: true },
    { name: "list_dir", call: "d", text: "listing" }, { ...item, call: "e", text: "[read: blocked]" }];
  const shown = previewBatch(batch, scope, 1000);
  assert.ok(shown[0]!.length + shown[1]!.length <= 1000);
  assert.deepEqual(shown.slice(2), batch.slice(2).map(x => x.text));
  for (const preview of shown.slice(0, 2)) {
    assert.equal(parseReadOutcome(preview)?.completeness, "clipped");
    assert.ok(preview.includes(finalUrl) && preview.includes("[Details]"));
    assert.ok(!preview.includes(home) && !preview.includes("Sundays"));
  }
  for (const override of [{ readKept: false }, { conversation: "main" }, { agentId: "other" }]) {
    assert.deepEqual(previewBatch([item], { ...scope, ...override }, 500), [item.text]);
  }
  const restart = new AgentRegistry(dir);
  const read = async (conversation: string, range = {}) =>
    (await dispatchTool("ReadKept", { call: "a", ...range }, context(restart, conversation))).text;
  const tail = await read(scope.conversation, { from: item.text.indexOf("Exception:") });
  assert.match(tail, /closed on Sundays/);
  assert.equal(parseReadOutcome(tail)?.completeness, "clipped");
  assert.equal(parseReadOutcome(await read("main"))?.completeness, "unavailable");
  assert.equal(parseReadOutcome(await read(scope.conversation))?.completeness, "full");
  rmSync(findKeptResult("a", scope, home)!.path);
  assert.equal(parseReadOutcome(await read(scope.conversation))?.completeness, "unavailable");
  assert.deepEqual(previewBatch([item], scope, 500), [item.text]);
  assert.equal(fetches, 1);
});
