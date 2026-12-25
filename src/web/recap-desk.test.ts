/**
 * The recap over HTTP and behind it (docs/137): who may cause a call, that one is written once for everybody, what is
 * read off the ledgers, and what is shown when the model does not answer.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { BoundedAsk } from "../host/bounded-ask.ts";
import { readRecap, writeRecap } from "../host/recap.ts";
import type { RoutineResultRecord } from "../host/routine-resolve.ts";
import type { RoutineRun, RunRecord } from "../host/routine-runs.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { RecapDesk, type RecapDeps, recapRoute, saidIn } from "./recap-desk.ts";
import type { DisplayEntry } from "./transcript.ts";

useTempDirCleanup();

const NOW = Date.parse("2026-12-24T18:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const text = (role: "user" | "assistant", minutes: number, words = "w".repeat(300), over: Partial<DisplayEntry> = {}) => ({ kind: "text", role, text: words, at: ago(minutes), ...over }) as DisplayEntry;

interface Ran { key: string; outcome: RoutineRun["outcome"]; minutes: number; agent?: string; result?: Partial<RoutineResultRecord>; run?: Partial<RoutineRun> }

function desk(input: { entries?: DisplayEntry[]; ran?: Ran[]; over?: Partial<RecapDeps>; answer?: (request: BoundedAsk) => Promise<string | undefined> } = {}) {
  const asked: BoundedAsk[] = [], logged: string[] = [], state = { now: NOW, entries: input.entries ?? [], ran: input.ran ?? [] };
  const transcript = join(tempDir("agentbox-recap-desk-"), "main.jsonl");
  const of = (key: string) => state.ran.filter(one => one.key === key).sort((a, b) => a.minutes - b.minutes);
  const id = (one: Ran) => `${one.key}-${one.minutes}`;
  const build = () => new RecapDesk({
    scheduler: {
      reportHistory: () => [...new Set(state.ran.map(one => one.key))].map(key => ({ slug: key, event: "finished", at: ago(of(key)[0]!.minutes), run: id(of(key)[0]!) }) as unknown as RunRecord),
      runs: key => of(key).map(one => ({ at: ago(one.minutes + 3), ms: 3 * 60_000, outcome: one.outcome, agent: one.agent ?? "Ada", run: id(one), ...one.run })),
    },
    results: { list: () => state.ran.filter(one => one.result !== undefined).sort((a, b) => a.minutes - b.minutes).map(one => ({
      id: id(one), slug: one.key.split("/").at(-1)!, at: ago(one.minutes), agentId: "a1", text: "", sha256: id(one), verdict: "resolved", reason: "", source: { key: one.key, runId: id(one) }, ...one.result,
    }) as unknown as RoutineResultRecord) },
    placeOf: key => ({ slug: key.split("/").at(-1)!, boxId: key.includes("/") ? key.split("/")[0]! : "home" }),
    agentOf: named => ({ Ada: "a1", a1: "a1", Bo: "a2" })[named],
    agent: agentId => agentId === "a1" ? { id: "a1", name: "Ada", boxId: "home", transcript } : undefined,
    said: () => saidIn(state.entries), busy: () => false, paused: () => false, windowMs: 180_000, settling: () => false,
    names: async () => new Map([["digest", "Morning digest"]]), keyOf: place => place.slug, log: line => logged.push(line), now: () => state.now,
    ask: async (_agent, request) => { asked.push(request); const said = input.answer === undefined ? "The draft is ready." : await input.answer(request); return (said === undefined ? undefined : { text: said, truncated: false }) as never; },
    ...input.over,
  });
  return { desk: build(), build, asked, logged, state, transcript };
}
const TALK = () => [text("user", 90), text("assistant", 88)];
const back = { agentId: "a1", moment: "return", write: true } as const;

test("one recap for whoever comes: written once, kept over a restart, and not again until something is said", async () => {
  const h = desk({ entries: TALK() });
  const [first, second] = await Promise.all([h.desk.answer(back), h.desk.answer(back)]);
  assert.equal(first.recap!.text, "The draft is ready."); assert.deepEqual(second, first);
  assert.deepEqual(await h.desk.answer(back), first);
  assert.deepEqual(await h.build().answer(back), first, "after a restart");
  assert.equal(h.asked.length, 1, "one call for all of them");
  assert.deepEqual([h.asked[0]!.kind, h.asked[0]!.maxTokens, h.asked[0]!.conversation], ["recap", 512, "main"]);
  h.state.entries.push(text("user", 60, "thanks"), text("assistant", 59, "Any time."));
  assert.deepEqual(await h.desk.answer(back), { recap: null }, "a word more: it no longer stands, and one line is not worth another");
  assert.equal(h.asked.length, 1);
});

test("a person who may only read is given what stands and never causes a call", async () => {
  const h = desk({ entries: TALK(), ran: [{ key: "digest", outcome: "done", minutes: 20 }] });
  assert.deepEqual(await h.desk.answer({ ...back, write: false }), { recap: null });
  assert.equal(h.asked.length, 0);
  const written = await h.desk.answer(back);
  assert.deepEqual(await h.desk.answer({ ...back, write: false }), written);
  assert.equal(h.asked.length, 1);
});

test("runs that ended while nobody looked are one recap, by their names, with the outcomes on record", async () => {
  const h = desk({ ran: [
    { key: "digest", outcome: "done", minutes: 600, result: { text: "Three stories." } }, { key: "digest", outcome: "unreported", minutes: 30, result: { text: "I looked at it." } },
    { key: "backup", outcome: "failed", minutes: 90, run: { reason: "disk full" } },
  ] });
  const { recap } = await h.desk.answer({ ...back, language: "English" });
  assert.deepEqual(recap!.runs.map(row => [row.name, row.outcome, row.count, row.wrong]), [["Morning digest", "unreported", 2, 1], ["backup", "failed", 1, 1]]);
  assert.equal(h.asked.length, 1);
  assert.match(h.asked[0]!.prompt, /"Morning digest", 30 min ago: UNKNOWN[\s\S]*I looked at it\.[\s\S]*"backup", 2 h ago: failed\.\n {4}disk full[\s\S]*Write in English\.$/);
  // The next day's run: the one that was shown and never answered stays beside it, and is not counted twice.
  h.state.now += 86_400_000; h.state.ran.push({ key: "digest", outcome: "done", minutes: -1_430 });
  const next = await h.desk.answer(back);
  assert.deepEqual(next.recap!.runs.map(row => [row.name, row.outcome, row.count]), [["Morning digest", "done", 3], ["backup", "failed", 1]]);
  assert.equal(h.asked[1]!.prompt.includes("backup"), false, "the model is given only what is new");
});

test("only this agent's own runs, in its own sandbox, and not one whose report it already gave here", async () => {
  const h = desk({ ran: [
    { key: "other", outcome: "done", minutes: 10, agent: "Bo" }, { key: "lab/digest", outcome: "done", minutes: 10 }, { key: "gone", outcome: "done", minutes: 10, agent: "Nobody" },
    { key: "main", outcome: "done", minutes: 10, result: { deliver: "main", delivered: true, text: "Said here." } },
    { key: "same", outcome: "done", minutes: 10, result: { text: "Nothing new.", sha256: "s" } }, { key: "same", outcome: "done", minutes: 60 * 24 * 8, result: { text: "Nothing new.", sha256: "s" } },
    { key: "old", outcome: "done", minutes: 60 * 24 * 8 },
  ] });
  assert.deepEqual(await h.desk.answer(back), { recap: null });
  assert.equal(h.asked.length, 0);
  h.state.ran.push({ key: "chatty", outcome: "done", minutes: 9, result: { deliver: "feishu:room", delivered: true, text: "Sent." } });
  assert.deepEqual(await h.desk.answer(back), { recap: null }, "it went to its chat: no reason for a call");
  h.state.ran.push({ key: "lost", outcome: "done", minutes: 8, result: { deliver: "feishu:room", delivered: false, text: "Not sent." } });
  const { recap } = await h.desk.answer(back);
  assert.deepEqual(recap!.runs.map(row => [row.slug, row.toChat]), [["lost", undefined], ["chatty", true]], "one that did not arrive is told here");
});

test("when the model does not answer, the runs are shown without words, nothing is kept, and it is asked again later", async () => {
  let up = false;
  const h = desk({ ran: [{ key: "backup", outcome: "failed", minutes: 20 }], answer: async () => up ? "The backup failed." : undefined });
  const { recap } = await h.desk.answer(back);
  assert.deepEqual([recap!.text, recap!.runs.map(row => row.outcome)], ["", ["failed"]]);
  assert.equal(readRecap(h.transcript), undefined);
  assert.deepEqual((await h.desk.answer(back)).recap, recap); assert.equal(h.asked.length, 1, "not tried on every look");
  assert.match(h.logged[0]!, /recap: Ada: the model did not answer/);
  up = true; h.state.now += 11 * 60_000;
  assert.equal((await h.desk.answer(back)).recap!.text, "The backup failed.");
  assert.equal(readRecap(h.transcript)!.runs.length, 1);
});

test("a paused agent spends nothing: its runs are on the record, its conversation is not summed up", async () => {
  const h = desk({ entries: TALK(), over: { paused: () => true } });
  assert.deepEqual(await h.desk.answer(back), { recap: null });
  h.state.ran.push({ key: "backup", outcome: "failed", minutes: 20 });
  assert.deepEqual((await h.desk.answer(back)).recap!.runs.map(row => row.slug), ["backup"]);
  assert.equal(h.asked.length, 0);
});

test("a run still being settled is asked about again in a moment, not summed up without its result", async () => {
  const h = desk({ ran: [{ key: "digest", outcome: "done", minutes: 1 }], over: { settling: conversation => conversation === "routine/digest" } });
  assert.deepEqual(await h.desk.answer({ ...back, moment: "run", conversation: "routine/digest" }), { recap: null, again: 3_000 });
  assert.equal(h.asked.length, 0);
});

test("a recap whose conversation went on while it was being written is not shown", async () => {
  const h = desk({ entries: TALK(), answer: async () => { h.state.entries.push(text("user", 0, "one more thing")); return "The draft is ready."; } });
  assert.deepEqual(await h.desk.answer(back), { recap: null });
});

test("what a recap reads is what was said: no steps, asides or a routine's own instructions, and only typed words are a person's", () => {
  const said = saidIn([
    text("user", 9, "Draft it"), { kind: "tools", tools: [], at: ago(8) } as unknown as DisplayEntry, text("assistant", 7, "thinking aloud", { aside: true } as Partial<DisplayEntry>),
    text("user", 6, "Every morning, do the digest", { source: "routine" } as Partial<DisplayEntry>), text("assistant", 5, "Done."), text("assistant", 4, "  "),
    { kind: "status", text: "Stopped by the person", at: ago(3) } as unknown as DisplayEntry, text("assistant", 2, "hidden", { background: true } as Partial<DisplayEntry>),
  ]);
  assert.deepEqual(said.map(one => [one.who, one.text, one.typed]), [["person", "Draft it", true], ["agent", "Done.", undefined], ["host", "Stopped by the person", undefined]]);
});

test("the route: unknown agents, other people's sandboxes, people who turned it off, and viewers", async () => {
  const h = desk({ entries: TALK() }), caller = { readJson: async () => ({ agent: "a1", moment: "return" }) as Record<string, unknown>, off: false, has: (id: string) => id === "a1", mayRead: () => true, mayDrive: () => true, principal: "p1", language: "English" };
  assert.equal(await recapRoute("GET /api/recap", h.desk, caller), undefined);
  assert.equal((await recapRoute("POST /api/recap", h.desk, { ...caller, readJson: async () => ({ agent: "zz" }) }))!.status, 404);
  assert.equal((await recapRoute("POST /api/recap", h.desk, { ...caller, mayRead: () => false }))!.status, 403);
  assert.deepEqual((await recapRoute("POST /api/recap", h.desk, { ...caller, off: true }))!.body, { recap: null });
  assert.deepEqual((await recapRoute("POST /api/recap", h.desk, { ...caller, mayDrive: () => false }))!.body, { recap: null });
  assert.equal(h.asked.length, 0, "none of them caused a call");
  const got = (await recapRoute("POST /api/recap", h.desk, caller))!;
  assert.equal(got.status, 200); assert.equal((got.body as { recap: { text: string } }).recap.text, "The draft is ready.");
  assert.equal(h.asked[0]!.principal, "p1");
  writeRecap(h.transcript, { ...readRecap(h.transcript)!, text: "Kept." });
  assert.equal(((await recapRoute("POST /api/recap", h.desk, { ...caller, mayDrive: () => false }))!.body as { recap: { text: string } }).recap.text, "Kept.");
});
