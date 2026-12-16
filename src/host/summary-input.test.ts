/** One summary call is given what fits, however long a never-compacted record is (INV-1570). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSummaryPrompt, CHARS_PER_TOKEN, estimateTokens, extractAnchors, MAX_SUMMARY_GENERATIONS, noteContextWindow, policyForModel, summaryEntry, type HistoryEntry } from "./compaction.ts";
import { boundSummaryInput, nothingToFold, pathologicalSummaryTokens, summaryInputFor } from "./summary-input.ts";

const MODEL = "fixture-summary-input-model";
noteContextWindow(MODEL, 200_000); // trigger 130k tokens, as a real 200k-window model has

const at = "2026-11-04T00:00:00Z";
const said = (i: number, size = 800): HistoryEntry => ({ role: i % 2 ? "assistant" : "user", text: `entry ${i} see src/host/file${i}.ts ${"z".repeat(size)}`, at });

test("30k earlier entries: the prompt stays within the model's budget, keeps the newest, and says what was left out", () => {
  const entries = Array.from({ length: 30_000 }, (_, i) => said(i)); // ~10M chars, far past any window
  const trigger = policyForModel(MODEL).triggerTokens;
  assert.ok(estimateTokens(entries) > pathologicalSummaryTokens(trigger), "the fixture is pathological");
  const bounded = summaryInputFor(entries, MODEL);
  assert.ok(bounded.omitted > 29_000, `most were left out: ${bounded.omitted}`);
  assert.ok(estimateTokens(bounded.entries) <= trigger + 200, "the given part fits the trigger (plus the note)");
  const prompt = buildSummaryPrompt(bounded.entries);
  assert.ok(prompt.length <= trigger * CHARS_PER_TOKEN + 6_000, `prompt ${prompt.length} characters`);
  assert.match(prompt, /entry 29999 /, "the newest entry is there");
  assert.match(prompt, /host: \[\d+ earlier entries were left out: this history was too long to summarise in one pass/);
  const anchors = extractAnchors(bounded.entries);
  assert.ok(anchors.length > 0 && !anchors.some(anchor => /file\d{1,3}\.ts$/.test(anchor)), "anchors come from the part given, none from what was left out");
});

test("an ordinary pass is given everything, exactly as before", () => {
  const entries = Array.from({ length: 400 }, (_, i) => said(i));
  const bounded = summaryInputFor(entries, MODEL);
  assert.equal(bounded.entries, entries, "the same array: nothing rebuilt, nothing left out");
  assert.equal(bounded.omitted, 0);
});

test("a previous summary at the front is always kept, and updated rather than dropped", () => {
  const previous: HistoryEntry = { role: "assistant", kind: "summary", text: "**Threads**\n- old work, finished", covers: 10, at } as unknown as HistoryEntry;
  const bounded = boundSummaryInput([previous, ...Array.from({ length: 100 }, (_, i) => said(i))], 5_000);
  assert.equal(bounded.entries[0], previous);
  assert.ok(bounded.omitted > 0);
  assert.match(buildSummaryPrompt(bounded.entries), /^[\s\S]*PREVIOUS SUMMARY — update it[\s\S]*left out[\s\S]*entry 99 /);
});

test("a summariser working past a carried summary is told one exists, and is not asked to summarise nothing (INV-2642)", () => {
  const carried = summaryEntry("CARRIED text", 40, new Date(at), { from: 0, to: 40, generation: MAX_SUMMARY_GENERATIONS }) as HistoryEntry;
  const older = [carried, said(1, 10), said(2, 10)];
  const given = summaryInputFor(older, MODEL);
  const prompt = buildSummaryPrompt(given.entries);
  assert.doesNotMatch(prompt, /CARRIED text|PREVIOUS SUMMARY/, "the carried summary is still not handed over to be folded");
  assert.match(prompt, /--- history ---\nhost: \[An earlier summary of what came before this history is kept word for word and is sent ahead of yours\./, "but the summariser is told it is there, as the host's words and before the history");
  assert.equal(nothingToFold(given, older, older.length), undefined, "with something to fold, the model is asked");

  // The range was the carried summary and nothing else: a model given an empty history writes one of its own.
  const empty = summaryInputFor([carried], MODEL);
  assert.deepEqual(empty.entries, [], "nothing is left to give a model");
  const written = nothingToFold(empty, [carried], 1);
  assert.match(written?.text ?? "", /Nothing has happened since the summary carried above\./, "so the host writes the entry itself");
  assert.deepEqual([written?.covers, written?.replaced?.generation], [1, 1], "over the same range, as a first summary of what follows the carried one");
  assert.doesNotMatch(buildSummaryPrompt(summaryInputFor([said(1, 10)], MODEL).entries), /An earlier summary/, "a pass with nothing carried is told nothing of the kind");
});

test("a migrated history below four triggers still has to fit the actual summary route", () => {
  const entries = Array.from({ length: 1200 }, (_, i) => said(i, 2300));
  const route = { label: "fixture", model: "long", contextWindow: 1_000_000 };
  assert.ok(estimateTokens(entries) > route.contextWindow);
  const bounded = summaryInputFor(entries, route);
  assert.ok(bounded.omitted > 0);
  assert.ok(estimateTokens(bounded.entries) <= 650_200);
  assert.equal(bounded.entries.at(-1), entries.at(-1));
});
