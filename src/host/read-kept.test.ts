/**
 * Tests for getting back what the cut took.
 *
 * INV-633 made the cut keep what it cuts, deliberately out of the agent's reach: the path
 * is on the host, outside the box. That is right for an audit trail and it is the one
 * place this design took the lossy side of Manus's rule, that you may only remove
 * something from context if it can be got back (docs/71 §1).
 *
 * So the way back is host-mediated: the agent names a call it made, not a file.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { AgentBus } from "../agents/bus.ts";
import { dispatchTool, type ToolContext } from "./tools.ts";
import { parseReadOutcome } from "./read-outcome.ts";
import { keepToolResult } from "./results.ts";
import { previousSummary, showEvidence } from "./evidence-view.ts";
import { extractAnchors, buildSummaryPrompt, type HistoryEntry } from "./compaction.ts";
import { recordedResult } from "./cold-results.ts";
import { storableResult } from "./turn.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

function fixture() {
  const root = tempDir("agentbox-readkept-");
  const registry = new AgentRegistry(join(root, "agents"));
  const nova = registry.create({ name: "Nova" });
  const ada = registry.create({ name: "Ada" });
  const contextFor = (agent: typeof nova, conversation = "feishu-personal-oc_x") =>
    ({
      agent,
      registry,
      bus: new TestBus(registry, async () => {}),
      box: undefined,
      fetchedHome: root,
      conversation,
    }) as unknown as ToolContext;
  return { root, registry, nova, ada, contextFor, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Past MAX_TEXT on purpose: a result read back is still subject to the limit that cut it. */
const LONG = "the page went on at some length about the evaluation of agents. ".repeat(700);

test("what the cut took can be asked for again, by the call that produced it", async () => {
  const { root, nova, contextFor, cleanup } = fixture();
  try {
    // Exactly as a turn would: the result is cut, the whole of it is kept.
    const stored = storableResult(
      { type: "tool_result", tool_use_id: "toolu_01abc", content: [{ type: "text", text: LONG }] },
      undefined,
      { turnId: "turn-1", agent: { id: nova.id, name: "Nova" }, tool: "browser_read", conversation: "feishu-personal-oc_x", home: root }
    );
    assert.ok((stored.content as { text: string }[])[0]!.text.length < LONG.length / 4, "it really was cut");

    const record = JSON.stringify(stored);
    const entries: HistoryEntry[] = [
      { role: "assistant", kind: "blocks", blocks: [{ type: "tool_use", id: "toolu_01abc", name: "browser_read", input: {} }], at: "" },
      { role: "user", kind: "results", blocks: [stored], at: "" },
    ];
    assert.ok(record.includes(root));
    const references = extractAnchors(entries);
    assert.ok(references.includes('Result call "toolu_01abc"'));
    assert.ok(!JSON.stringify(references).includes(root));
    assert.ok(!buildSummaryPrompt(entries).includes(root));
    for (const canRead of [false, true]) {
      const view = [{ role: "user" as const, content: [stored] }];
      showEvidence(view, canRead);
      const excerpt = JSON.stringify(view);
      assert.ok(!excerpt.includes(root));
      assert.equal(excerpt.includes("ReadKept"), canRead);
      assert.equal(JSON.stringify(stored), record);
    }
    assert.equal(recordedResult(entries, "toolu_01abc"), undefined, "no intact fallback when the archive expires");
    const alias = await dispatchTool("ReadKept", { call: "1-toolu_01abc" }, contextFor(nova));
    assert.ok(alias.isError);
    const back = await dispatchTool("ReadKept", { call: "toolu_01abc" }, contextFor(nova));
    assert.ok(!back.isError, back.text.slice(0, 200));
    const parsed = parseReadOutcome(back.text);
    assert.equal(parsed?.completeness, "clipped", "still bounded: being read back is not an exemption");
    assert.match(back.text, /browser_read returned this at \d{4}-\d{2}-\d{2}T/);
    assert.match(back.text, /from 0 to \d+ exclusive of \d+, output limit reached/);
    assert.match(back.text, /the page went on at some length/);
    // No host path is handed over.
    assert.doesNotMatch(back.text, /agentbox-readkept-/);
  } finally {
    cleanup();
  }
});

test("a range comes back as a range, and the whole of a short one comes back as full", async () => {
  const { root, nova, contextFor, cleanup } = fixture();
  try {
    const text = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen";
    keepToolResult(
      { text, turnId: "t", toolUseId: "toolu_short", tool: "read_file", agent: { id: nova.id, name: "Nova" }, conversation: "feishu-personal-oc_x", at: new Date(Date.UTC(2026, 8, 22)) },
      root
    );
    const whole = await dispatchTool("ReadKept", { call: "toolu_short" }, contextFor(nova));
    assert.equal(parseReadOutcome(whole.text)?.completeness, "full");
    assert.ok(whole.text.endsWith(text));

    const part = await dispatchTool("ReadKept", { call: "toolu_short", from: 4, to: 13 }, contextFor(nova));
    assert.equal(parseReadOutcome(part.text)?.completeness, "clipped");
    assert.match(part.text, new RegExp(`${text.length}`), "and says how much there was");
    assert.ok(part.text.endsWith("two three"));
    assert.match(part.text, /from 4 to 13 exclusive of \d+, requested range only/);
    const empty = await dispatchTool("ReadKept", { call: "toolu_short", to: -1 }, contextFor(nova));
    assert.match(empty.text, /from 0 to 0 exclusive/);
    assert.ok(!empty.text.includes("two three"));
  } finally {
    cleanup();
  }
});

test("another agent's call, and another conversation's, answer as if there were nothing there", async () => {
  const { root, nova, ada, contextFor, cleanup } = fixture();
  try {
    keepToolResult(
      { text: LONG, turnId: "t", toolUseId: "toolu_novas", tool: "browser_read", agent: { id: nova.id, name: "Nova" }, conversation: "feishu-personal-oc_x", at: new Date() },
      root
    );

    keepToolResult({ text: LONG, turnId: "child", toolUseId: "toolu_child", tool: "browser_read",
      agent: { id: nova.id, name: "Nova" }, conversation: "fork/example", at: new Date() }, root);
    const child = await dispatchTool("ReadKept", { call: "toolu_child" }, contextFor(nova, "fork/example"));
    const parent = await dispatchTool("ReadKept", { call: "toolu_child" }, contextFor(nova, "main"));
    assert.ok(child.text.includes("the page went on"));
    assert.equal(parseReadOutcome(parent.text)?.completeness, "unavailable");

    // Telling "not yours" from "does not exist" would be a way for one agent to ask what
    // calls another has made. Both answers are the same answer.
    const stranger = await dispatchTool("ReadKept", { call: "toolu_novas" }, contextFor(ada));
    const absent = await dispatchTool("ReadKept", { call: "toolu_never_happened" }, contextFor(ada));
    assert.equal(parseReadOutcome(stranger.text)?.completeness, "unavailable");
    assert.equal(parseReadOutcome(absent.text)?.completeness, "unavailable");
    assert.equal(stranger.text.replace("toolu_novas", "X"), absent.text.replace("toolu_never_happened", "X"));

    // Nova's own, from a different room, is a different room's.
    const elsewhere = await dispatchTool("ReadKept", { call: "toolu_novas" }, contextFor(nova, "feishu-personal-oc_other"));
    assert.equal(parseReadOutcome(elsewhere.text)?.completeness, "unavailable");
  } finally {
    cleanup();
  }
});

test("a withheld result was never kept, so it cannot be read back", async () => {
  const { root, nova, contextFor, cleanup } = fixture();
  try {
    // The secret was the reason for withholding it (INV-633); nothing was written, so there
    // is nothing here to reach. The guarantee comes from the write path, not from a check.
    storableResult(
      { type: "tool_result", tool_use_id: "toolu_secret", content: [{ type: "text", text: `token=${"s".repeat(9_000)}` }] },
      "ran a command on the host",
      { turnId: "turn-1", agent: { id: nova.id, name: "Nova" }, tool: "RunOnHost", conversation: "feishu-personal-oc_x", home: root }
    );
    const back = await dispatchTool("ReadKept", { call: "toolu_secret" }, contextFor(nova));
    assert.equal(parseReadOutcome(back.text)?.completeness, "unavailable");
    assert.doesNotMatch(back.text, /token=/);
  } finally {
    cleanup();
  }
});

test("asked for nothing, it says what it needs rather than searching for an empty id", async () => {
  const { nova, contextFor, cleanup } = fixture();
  try {
    const back = await dispatchTool("ReadKept", {}, contextFor(nova));
    assert.ok(back.isError);
    assert.match(back.text, /Which call\?/);
  } finally {
    cleanup();
  }
});

test("past the retention window there is nothing to find, and it says where the description still is", async () => {
  const { root, nova, contextFor, cleanup } = fixture();
  try {
    // Nothing was ever written for this id, which is what an aged-out result looks like.
    const back = await dispatchTool("ReadKept", { call: "toolu_aged_out" }, contextFor(nova));
    assert.equal(parseReadOutcome(back.text)?.completeness, "unavailable");
    // Not a dead end: INV-659 put the size and the digest in the pointer, and this says so.
    assert.match(back.text, /how big it was and what its digest was/);
    assert.ok(root.length > 0);
  } finally {
    cleanup();
  }
});


test("old host paths are omitted from summary replay, real sandbox files still work", t => {
  const before = process.env.AGENTBOX_HOME;
  t.after(() => {
    if (before === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = before;
  });
  process.env.AGENTBOX_HOME = "/state";
  const sandbox = "/home/box/work/results/2026-12/notes.txt";
  const shown = previousSummary("full output kept: /state/results/2026-12/turn-id.txt\n" + sandbox);
  assert.ok(!shown.includes("/state/results/"));
  assert.ok(shown.includes(sandbox));
  const spill = "[full output kept: /home/box/.spool/job.log — all 40000 bytes of stdout]";
  const view = [{ role: "user" as const, content: [{ type: "tool_result" as const, tool_use_id: "shell", content: spill }] }];
  showEvidence(view, true);
  assert.equal(view[0]!.content[0]!.content, spill);
});

test("ReadKept distinguishes a WebFetch transcript excerpt from a complete short page", async () => {
  const { root, registry, nova, contextFor, cleanup } = fixture();
  try {
    const conversation = "main", url = "https://example.com/terms", at = new Date().toISOString();
    const ctx = contextFor(nova, conversation);
    for (const [id, body] of [["short", "Terms."], ["boundary", "x".repeat(1760)], ["long", "General terms. ".repeat(800)]] as const) {
      const text = `${body} Exception at the end.`;
      const page = await dispatchTool("WebFetch", { url }, {
        ...ctx, webFetch: async () => ({ url, text, fullText: text, bytes: text.length, contentType: "text/html",
          truncated: false, completeness: "full", shape: { chars: text.length, prose: 1, links: 0 }, meta: {} }),
      });
      assert.match(page.text, /Exception at the end/);
      assert.match(page.text, /full page kept/);
      const stored = storableResult({ type: "tool_result", tool_use_id: id, content: page.text }, undefined,
        { turnId: "t", agent: { id: nova.id, name: "Nova" }, conversation, tool: "WebFetch", home: root });
      registry.appendTranscript(nova.id, { role: "assistant", kind: "blocks", blocks: [{ type: "tool_use", id, name: "WebFetch", input: { url } }], at }, conversation);
      registry.appendTranscript(nova.id, { role: "user", kind: "results", blocks: [stored], at }, conversation);
      const back = await dispatchTool("ReadKept", { call: id }, ctx);
      assert.equal(parseReadOutcome(back.text)?.completeness, id === "long" ? "clipped" : "full");
      assert.equal(back.text.includes("Exception at the end"), id !== "long");
      assert.ok(!back.text.includes(root));
      if (id === "long") assert.match(parseReadOutcome(back.text)!.detail, /excerpt/);
      const offset = (stored.content as {text:string}[])[0]!.text.indexOf(root);
      assert.ok(offset > 0);
      const part = await dispatchTool("ReadKept", { call: id, from: 1, to: offset + root.length + 2 }, ctx);
      assert.equal(parseReadOutcome(part.text)?.completeness, "clipped");
      assert.ok(!part.text.includes(root));
      const elsewhere = await dispatchTool("ReadKept", { call: id }, contextFor(nova, "fork/example"));
      assert.equal(parseReadOutcome(elsewhere.text)?.completeness, "unavailable");
    }
  } finally { cleanup(); }
});
