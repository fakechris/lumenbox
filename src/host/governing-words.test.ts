/**
 * What the host keeps of the person's words when they do not all fit (INV-2734): the first request,
 * the rules and corrections, then the newest — and never a value a correction replaced.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { CHARS_PER_TOKEN, choosePersonWords, type HistoryEntry, type PersonWord, renderPersonWords } from "./compaction.ts";
import { chooseGoverning, governingSentences } from "./governing-words.ts";

const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T08:00:00.000Z`;
const word = (source: string, text: string, day = 1): PersonWord => ({ source, text, at: at(day) });
const size = (words: readonly PersonWord[], omitted: number) => Math.ceil(renderPersonWords(words, omitted).length / CHARS_PER_TOKEN);
const ROUTINE = "Carry on with the report and tell me how it goes. The weather was fine this morning, the library asked about a printed copy, and I am in meetings until three. ".repeat(4);

test("a rule or a correction is told apart from routine words, in English and in Chinese, by words alone", () => {
  for (const said of [
    "Never send a draft outside the council office.", "Don’t push to main.", "Keep it to 12 pages at most.", "From now on, write in metric.",
    "Correction: the page limit is now 20 pages, not 12.", "Actually, use the 2025 readings instead.", "Make it 20 pages, not 12.",
    "以后报告都用公制。", "不要直接推 main。", "千万别把草稿发出去。", "更正一下：页数改成20页。", "不是12页，而是20页。",
  ]) assert.deepEqual(governingSentences(said).length, 1, said);
  for (const said of ["Carry on with the report, and tell me if anything blocks you.", "The weather station figures came in a day late again.", "别人已经看过了。", "今天天气不错，继续写报告。"]) {
    assert.deepEqual(governingSentences(said), [], said);
  }
  // The limits, written down: a marker word makes a rule whatever it means here (a false positive) …
  assert.equal(governingSentences("I could never have guessed the weather.").length, 1);
  assert.equal(governingSentences("这个表我今天不能做完。").length, 1);
  // … and a rule said without any marker is not seen (a false negative); it falls back to newest first.
  assert.deepEqual(governingSentences("The tables go in the appendix."), []);
});

test("when everything fits, everything is kept whole and in order", () => {
  const words = [word("e0#0", "Write the Ferncliff report."), word("e0#5", "Carry on.", 2)];
  assert.deepEqual(chooseGoverning(words, size, 4_000), { words, omitted: 0 });
});

test("long daily words crowd out nothing that governs: the first request and every rule and correction are kept, then the newest", () => {
  const first = word("e0#0", "Here is the task: write the Ferncliff water-usage report for the parish council.");
  const never = word("e0#3", `${ROUTINE}And never send a draft to anyone outside the council office.`);
  const correction = word("e0#7", "Correction: the page limit is now 20 pages, not 12.");
  const days = Array.from({ length: 40 }, (_, i) => word(`e0#${20 + i}`, `Day ${i + 2}: ${ROUTINE}`, i + 2));
  const budget = 2_000;
  const { words, omitted } = chooseGoverning([first, never, correction, ...days], size, budget);
  const sources = words.map(one => one.source);
  assert.deepEqual(sources.slice(0, 3), ["e0#0", "e0#3", "e0#7"], "the first request, the rule and the correction lead, oldest first");
  assert.equal(sources.at(-1), "e0#59", "the newest day is kept");
  assert.ok(size(words, omitted) <= budget, "and all of it within the budget");
  assert.equal(words.length + omitted, 43);
  assert.match(words[1]!.text, /never send a draft to anyone outside the council office\.$/);

  // The same through the host's own selection over a record, as compaction and the handoff call it.
  const record: HistoryEntry[] = [first, never, correction, ...days].map(one => ({ role: "user", text: one.text, at: one.at, fromPerson: true }));
  const carried = choosePersonWords(record, entry => `e0#${record.indexOf(entry)}`, budget);
  assert.deepEqual(carried.words.slice(0, 3).map(one => one.source), ["e0#0", "e0#1", "e0#2"]);
});

test("rules too many to keep whole are cut to the sentence that governs, a restated one is carried once, and the render says the record has the rest", () => {
  const first = word("e0#0", "Write the Ferncliff report.");
  const days = Array.from({ length: 30 }, (_, i) => word(`e0#${i + 1}`, `Day ${i + 2}: ${ROUTINE}Remember, never send a draft outside the office.`, i + 2));
  const { words, omitted } = chooseGoverning([first, ...days], size, 1_500);
  const rules = words.filter(one => /never send a draft/.test(one.text));
  assert.equal(rules.length, 1, "said every day, carried once");
  assert.equal(rules[0]!.source, "e0#30", "at its latest");
  assert.match(rules[0]!.text, /^… Remember, never send a draft outside the office\.$/, "cut to the sentence, with an ellipsis where the rest was");
  assert.equal(rules[0]!.shortened, true);
  const rendered = renderPersonWords(words, omitted);
  assert.match(rendered, /shortened some of these to the sentences that still govern the work; the record keeps every message whole: ReadHistory around its anchor/);
  assert.match(rendered, /earlier messages from the person are not shown/);
});

test("a value an explicit correction replaced is not carried, in English or in Chinese; the correction's anchor stands in its place", () => {
  const { words } = chooseGoverning([
    word("e0#0", "Keep it to 12 pages at most, and never send a draft outside the office."),
    word("e0#4", "Correction: the page limit is now 20 pages, not 12."),
  ], size, 4_000);
  assert.equal(words[0]!.text, "Keep it to [corrected later, at e0#4] at most, and never send a draft outside the office.", "the rest of the sentence stays");
  assert.equal(words[1]!.text, "Correction: the page limit is now 20 pages, not 12.");
  const zh = chooseGoverning([word("e0#0", "报告不超过12页，用公制。"), word("e0#2", "更正：不是12页，而是20页。")], size, 4_000).words;
  assert.equal(zh[0]!.text, "报告不超过[corrected later, at e0#2]，用公制。");
  // Another 12 — not pages — is left alone, and a correction that does not name what it replaces replaces nothing.
  const other = chooseGoverning([word("e0#0", "Keep it to 12 pages; meet at 12 noon."), word("e0#1", "Make it 20 pages.")], size, 4_000).words;
  assert.equal(other[0]!.text, "Keep it to 12 pages; meet at 12 noon.");
});

test("INV-2798: context-anchored correction only replaces the matching occurrence, leaving other uses of the same number intact", () => {
  const en = chooseGoverning([
    word("e0#0", "Plan the offsite: 12 people at the launch and 12 people at the dinner."),
    word("e0#1", "For the dinner, 8 people, not 12."),
  ], size, 4_000).words;
  assert.equal(
    en[0]!.text,
    "Plan the offsite: 12 people at the launch and [corrected later, at e0#1] at the dinner.",
    "launch headcount must stay intact while dinner headcount is marked superseded",
  );

  const zh = chooseGoverning([
    word("e0#0", "活动安排：发布会12人，晚宴12人。"),
    word("e0#1", "晚宴8人，不是12人。"),
  ], size, 4_000).words;
  assert.equal(
    zh[0]!.text,
    "活动安排：发布会12人，晚宴[corrected later, at e0#1]。",
    "Chinese context-anchored correction keeps launch headcount intact",
  );
});

test("INV-2798: many older rule-like messages never crowd out the latest ordinary user instruction under budget", () => {
  const first = word("e0#0", "Build the quarterly briefing deck.");
  const oldRules = Array.from({ length: 29 }, (_, i) =>
    word(`e0#${i + 1}`, `Note ${i + 1}: always use palette variant ${i + 1} for chart series ${i + 1}. ${ROUTINE}`, i + 2),
  );
  const latest = word(
    "e0#30",
    `Please draft the final Q4 executive summary covering revenue growth, customer retention, and regional expansion. ${"Include verified metrics for each region and link the source workbook. ".repeat(12)}`,
    32,
  );
  const { words, omitted } = chooseGoverning([first, ...oldRules, latest], size, 4_000);
  assert.equal(words[0]!.source, "e0#0", "first request kept");
  assert.equal(words.at(-1)!.source, "e0#30", "latest ordinary instruction must survive even with 29 older rule-like messages");
  assert.equal(words.at(-1)!.text, latest.text, "latest ordinary instruction kept verbatim");
  assert.ok(size(words, omitted) <= 4_000, "stays within budget");
});
