/**
 * The host's handoff for a conversation whose summary is at its bound (INV-2642): written from the
 * record and never from a summary, once, bounded, and placed without moving anything else.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AgentRegistry } from "../agents/registry.ts";
import { activeWindow, type HistoryEntry, MAX_SUMMARY_GENERATIONS, summaryEntry, type SummaryEntry } from "./compaction.ts";
import { ConversationRollover, HANDOFF_NOTE_CHARS, recordView, ROLLOVER_RETRY_MS, stretchSpent } from "./conversation-rollover.ts";
import { routineConversation } from "./routine-session.ts";
import { historyToMessages } from "./turn.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const at = "2026-12-01T08:00:00.000Z";
const person = (text: string): HistoryEntry => ({ role: "user", text, at, fromPerson: true });
const reply = (text: string): HistoryEntry => ({ role: "assistant", text, at });
const round = (i: number): HistoryEntry[] => [
  { role: "assistant", kind: "blocks", at, blocks: [{ type: "tool_use", id: `c${i}`, name: "bash", input: { command: `make step-${i}` } }] },
  { role: "user", kind: "results", at, blocks: [{ type: "tool_result", tool_use_id: `c${i}`, content: `built /home/box/work/out/step-${i}.txt` }] },
];
const worn = (generation = MAX_SUMMARY_GENERATIONS): SummaryEntry => summaryEntry("WORN paraphrase of a paraphrase", 4, new Date(at), { from: 0, to: 4, generation });

/** Every file under a directory with its content: what "nothing else moved" is checked against. */
function filesUnder(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (path: string) => { for (const name of readdirSync(path)) { const full = join(path, name); if (statSync(full).isDirectory()) walk(full); else found[full.slice(dir.length)] = readFileSync(full, "utf8"); } };
  walk(dir);
  return found;
}

function harness(options: { conversation?: string; head?: SummaryEntry; replies?: (string | undefined)[]; during?: () => void } = {}) {
  const root = tempDir("rollover-");
  const registry = new AgentRegistry(root);
  const agent = registry.create({ name: "Nova", boxId: registry.box.id });
  const conversation = options.conversation ?? "main";
  const append = (entry: unknown, where = conversation) => registry.appendTranscript(agent.id, entry, where);
  for (const entry of [person("Draft the Q1 outline, metric units throughout."), reply("Starting on the outline."), ...round(0), ...round(1)]) append(entry);
  append(options.head ?? worn());
  for (const entry of [...round(2), person("Section two needs the March figures."), reply("Added the March figures to section two.")]) append(entry);
  registry.writePlan(agent.id, "1. outline 2. sections", conversation);
  registry.writeTodos(agent.id, [{ text: "section three", status: "doing" }, { text: "section one", status: "done" }], conversation);
  registry.writeCheckpoints(agent.id, [{ name: "outline", value: "two sections", at, partial: true }], conversation);
  const asked: { system: string; prompt: string; maxTokens: number; kind: string }[] = [], replies = [...(options.replies ?? ["## Goals\n- the Q1 outline [e0#0]\n## Where to look\n- [e0#0] and [e7#99]"])];
  let clock = Date.parse("2026-12-04T00:00:00Z");
  const rollover = new ConversationRollover({
    ask: async (_id, request) => { asked.push(request); options.during?.(); const text = replies.shift(); return text === undefined ? undefined : { text, truncated: false }; },
    log: () => {},
    now: () => clock,
  });
  return {
    root, registry, agent, conversation, asked, append,
    open: (extra: { history?: string } = {}) => rollover.open({ registry, agentId: agent.id, conversation, ...extra }),
    record: (where = conversation) => registry.readTranscript(agent.id, where) as HistoryEntry[],
    advance: (ms: number) => { clock += ms; },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("the handoff is written once from what was said, replaces the worn summary alone, and moves nothing else", async () => {
  const h = harness();
  try {
    const before = h.record(), files = filesUnder(h.root);
    assert.equal(await h.open(), true);

    assert.equal(h.asked.length, 1, "one model call");
    assert.equal(h.asked[0]!.kind, "handoff");
    assert.match(h.asked[0]!.prompt, /\[e0#0\] 2026-12-01 08:00 the person: Draft the Q1 outline, metric units throughout\.\n\[e0#1\] [^\n]* you: Starting on the outline\./, "the writer reads the record, each line under its label");
    assert.match(h.asked[0]!.prompt, /Section two needs the March figures/);
    assert.doesNotMatch(h.asked[0]!.prompt, /WORN|make step-|built \/home/, "never the summary, and not the tool rounds");

    const after = h.record(), window = activeWindow(after), handoff = window[0] as SummaryEntry & { handoff?: unknown };
    assert.deepEqual(after.slice(0, before.length), before, "the record only grew");
    assert.equal(after.length, before.length + 1, "by one entry");
    assert.deepEqual(handoff.handoff, { rollover: true });
    assert.deepEqual(window.slice(1), activeWindow(before).slice(1), "everything after the worn summary is still in the window, word for word");
    assert.equal(stretchSpent(window), false, "and the window is no longer at the bound, so the next turn writes nothing");
    assert.match(handoff.text, /\[summarises entries 0-11; generation 1\]/, "it says which entries it was written from");
    assert.match(handoff.text, /the Q1 outline \[e0#0\]/);
    assert.doesNotMatch(handoff.text, /e7#99/, "a label that points at nothing is dropped");
    assert.match(handoff.text, /Exact references[\s\S]*\/home\/box\/work\/out\/step-2\.txt/, "paths come from the record, not from the writer");
    assert.match(handoff.text, /your plan is as you left it; your todo list has 1 of 2 still open; your checkpoints \(outline\) are kept/);
    assert.doesNotMatch(handoff.text, /section three|two sections|1\. outline/, "the plan, todos and checkpoints are pointed at, not copied");

    const sent = JSON.stringify(historyToMessages(after as never));
    assert.match(sent, /The host started a new stretch/);
    assert.match(sent, /\[e0#0 · 2026-12-01 08:00\] Draft the Q1 outline, metric units throughout\./, "the person's words ride with it, verbatim");
    assert.doesNotMatch(sent, /WORN/, "the worn summary is no longer sent");

    const now = filesUnder(h.root), changed = Object.keys(now).filter(path => now[path] !== files[path]);
    assert.deepEqual(Object.keys(now), Object.keys(files), "no file was added or removed");
    assert.equal(changed.length, 1, `only the transcript changed (${changed.join(", ")}): plan, todos, checkpoints and the context version are byte for byte what they were`);
    assert.ok(now[changed[0]!]!.startsWith(files[changed[0]!]!), "and it was appended to, not rewritten");
    assert.equal(await h.open(), false, "a second call has nothing to do");
    assert.equal(h.asked.length, 1);
  } finally { h.cleanup(); }
});

test("a conversation that is not at the bound, a routine's, or one in a clean context is left alone without a model call", async () => {
  for (const [name, options, prepare] of [
    ["a summary folded fewer times", { head: worn(MAX_SUMMARY_GENERATIONS - 1) }, undefined],
    ["a routine's conversation", { conversation: routineConversation("inbox-watch") }, undefined],
    ["a clean context", {}, (h: ReturnType<typeof harness>) => { const store = h.registry.contextStore(h.agent.id); store.advance("op-1", store.current().epoch, "clean"); h.append(worn()); }],
  ] as const) {
    const h = harness(options);
    try {
      prepare?.(h);
      const before = h.record();
      assert.equal(await h.open(), false, name);
      assert.deepEqual([h.asked.length, h.record()], [0, before], name);
    } finally { h.cleanup(); }
  }
});

test("a summary that already rides on a carried one is replaced too: carrying was the stopgap", async () => {
  const h = harness({ head: { ...summaryEntry("fresh summary of what came after", 4, new Date(at), { from: 0, to: 4, generation: 1 }), pinned: [worn(), ...round(9)] } });
  try {
    assert.equal(await h.open(), true);
    const handoff = activeWindow(h.record())[0] as SummaryEntry;
    assert.deepEqual(handoff.pinned, round(9), "its tool examples come along; the summary it carried does not");
    assert.doesNotMatch(JSON.stringify(historyToMessages(h.record() as never)), /WORN|fresh summary/);
  } finally { h.cleanup(); }
});

test("a note that could not be written changes nothing, and is not asked for again at every turn", async () => {
  const h = harness({ replies: [undefined, "   ", "## Goals\n- the Q1 outline"] });
  try {
    const before = h.record();
    assert.equal(await h.open(), false);
    assert.deepEqual(h.record(), before, "the summary goes on being carried");
    assert.equal(await h.open(), false);
    assert.equal(h.asked.length, 1, "the next turn does not pay for another attempt");
    h.advance(ROLLOVER_RETRY_MS);
    assert.equal(await h.open(), false, "an empty answer is no note either");
    h.advance(ROLLOVER_RETRY_MS);
    assert.equal(await h.open(), true, "a later turn tries again, and that one is written");
    assert.equal(h.asked.length, 3);
  } finally { h.cleanup(); }
});

test("a window that moved while the note was being written is not written over", async () => {
  let h!: ReturnType<typeof harness>;
  h = harness({ during: () => h.append(summaryEntry("another pass ran", 2, new Date(at), { from: 0, to: 2, generation: 1 })) });
  try {
    const length = h.record().length;
    assert.equal(await h.open(), false);
    assert.equal(h.record().length, length + 1, "only the other writer's entry is there");
  } finally { h.cleanup(); }
});

test("an over-long note is cut at a fixed size and says so", async () => {
  const h = harness({ replies: [`## Goals\n${"x".repeat(HANDOFF_NOTE_CHARS * 2)}`] });
  try {
    assert.equal(await h.open(), true);
    const handoff = activeWindow(h.record())[0] as SummaryEntry;
    assert.ok(handoff.text.length < HANDOFF_NOTE_CHARS + 3_000, `${handoff.text.length} characters`);
    assert.match(handoff.text, /the note was cut at its size limit/);
  } finally { h.cleanup(); }
});

test("when the turn's window is kept in another transcript the handoff goes there, and the conversation's own record gets a line to show", async () => {
  const h = harness({ conversation: "work-thread" });
  try {
    h.registry.appendTranscript(h.agent.id, person("Draft the Q1 outline, metric units throughout."));
    const before = h.record("main");
    assert.equal(await rolloverInto(h), true);
    const page = h.record("main") as (HistoryEntry & { rollover?: boolean; host?: boolean })[];
    assert.deepEqual(page.slice(0, before.length), before);
    assert.deepEqual([page.length - before.length, page.at(-1)!.rollover, page.at(-1)!.host, "kind" in page.at(-1)!], [1, true, true, false], "one host line, not a summary: the conversation's own window is not cut by it");
    assert.equal((activeWindow(h.record("work-thread"))[0] as SummaryEntry).text, (page.at(-1) as { text: string }).text, "holding the handoff the window opens with");
  } finally { h.cleanup(); }
});

/** The harness's conversation is the thread; the turn's conversation is the main one. */
function rolloverInto(h: ReturnType<typeof harness>): Promise<boolean> {
  return new ConversationRollover({ ask: async () => ({ text: "## Goals\n- the Q1 outline", truncated: false }), log: () => {} })
    .open({ registry: h.registry, agentId: h.agent.id, conversation: "main", history: "work-thread" });
}

test("what the writer is shown is bounded: the first request always, then the person's words and the newest of the rest", () => {
  const record: HistoryEntry[] = [person("FIRST request of all"), ...Array.from({ length: 200 }, (_, i) => [reply(`reply ${i} ${"r".repeat(300)}`), ...round(i), ...(i % 20 === 0 ? [person(`person word ${i}`)] : [])]).flat(), summaryEntry("SUMMARY TEXT", 3)];
  const view = recordView(record, 0, 6_000, 200);
  assert.ok(view.text.length <= 6_100, `${view.text.length} characters for a budget of 6,000`);
  assert.match(view.text, /^\(\d+ other entries of the record are not shown; ReadHistory reaches them\.\)\n\[e0#0\] [^\n]* the person: FIRST request of all\n/, "it says what it left out, and opens with what opened the record");
  for (let i = 0; i < 200; i += 20) assert.ok(view.text.includes(`the person: person word ${i}`), `the person's message ${i}`);
  assert.match(view.text, /you: reply 199 /, "the newest reply");
  assert.doesNotMatch(view.text, /reply 3 |SUMMARY TEXT|make step-/, "not the oldest replies, no summary, no tool round");
  assert.deepEqual([view.shown + view.left], [211]);
  const order = [...view.text.matchAll(/\[e0#(\d+)\]/g)].map(match => Number(match[1]));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "in the order it happened");
});
