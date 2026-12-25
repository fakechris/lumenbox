/**
 * The recap's rules (docs/137): when one is worth its call, which runs it lists and as what, how much it may read and say,
 * and where it is kept.
 */
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import {
  type EndedRun, forgetRecap, readRecap, type Recap, RECAP_BACK_GAP_MS, RECAP_INPUT, RECAP_MIN_NEW, RECAP_QUIET_MS, RECAP_RETRY_MS, RECAP_RUNS_GAP_MS, recapDue, recapMentions, recapPath,
  pageRecap, recapPrompt, recapRuns, rowsHeld, type RecapSituation, recapStands, recapSystem, recapText, type Said, weight, writeRecap,
} from "./recap.ts";
import type { RoutineRun } from "./routine-runs.ts";

useTempDirCleanup();

const NOW = Date.parse("2026-12-24T18:00:00.000Z"), MIN = 60_000;
const ago = (minutes: number) => new Date(NOW - minutes * MIN).toISOString();
const says = (who: Said["who"], minutes: number, text = "x".repeat(300)): Said => ({ who, text, at: ago(minutes), ...(who === "person" ? { typed: true as const } : {}) });
const recapAt = (minutes: number, over: Partial<Recap> = {}): Recap => ({ at: ago(minutes), text: "The draft waits for you.", through: ago(minutes), read: ago(minutes), runs: [], told: {}, ...over });
const ran = (slug: string, outcome: RoutineRun["outcome"], minutes: number, over: Partial<EndedRun> = {}, run: Partial<RoutineRun> = {}): EndedRun =>
  ({ id: `${slug}-${minutes}`, slug, boxId: "home", agentId: "ada", endedAt: ago(minutes), run: { at: ago(minutes + 2), outcome, run: `${slug}-${minutes}`, ...run }, ...over });
const due = (over: Partial<RecapSituation>) => recapDue({ now: NOW, moment: "return", said: [says("person", 60), says("agent", 58)], untold: false, busy: false, windowMs: 3 * MIN, ...over });

test("coming back to a quiet conversation is worth a call only when enough was said since the last one", () => {
  assert.deepEqual(due({}), { write: true });
  assert.deepEqual(due({ said: [says("person", 60, "hi"), says("agent", 58, "Hello! What shall we do?")] }), { write: false }, "a greeting is its own recap");
  assert.deepEqual(due({ said: [says("person", 9), says("agent", RECAP_QUIET_MS / MIN - 1)] }), { write: false }, "nobody has been away");
  assert.deepEqual(due({ busy: true }), { write: false }, "the answer on its way is the news");
  assert.deepEqual(due({ said: [] }), { write: false });
  assert.deepEqual(due({ last: recapAt(50) }), { write: false }, "written once: nothing has been said since");
  assert.deepEqual(due({ last: recapAt(59) }), { write: false }, "less than enough since");
  assert.deepEqual(due({ last: recapAt(61) }), { write: true });
  // What counts is how much there is to read, and Chinese says as much in a third of the characters.
  const short = "定".repeat(Math.ceil(RECAP_MIN_NEW / 3));
  assert.equal(weight(short) >= RECAP_MIN_NEW, true);
  assert.deepEqual(due({ said: [says("agent", 30, short)] }), { write: true });
});

test("a run nobody was told of is worth one, after a person's own words are left alone, and not one a run", () => {
  assert.deepEqual(due({ untold: true, moment: "run", said: [] }), { write: true });
  assert.deepEqual(due({ untold: true, moment: "return", said: [], last: recapAt(12) }), { write: true }, "somebody who comes back is told sooner than somebody who stayed");
  assert.deepEqual(due({ untold: true, moment: "return", said: [], last: recapAt(2) }), { write: false, again: RECAP_BACK_GAP_MS - 2 * MIN }, "but a glance every other minute is not a call every other minute");
  assert.deepEqual(due({ untold: true, moment: "run", said: [says("person", 1)] }), { write: false, again: 2 * MIN }, "in the middle of something: asked again when the window has passed");
  assert.deepEqual(due({ untold: true, moment: "run", said: [says("person", 60), says("agent", 0)] }), { write: true }, "only a person's words start the wait");
  assert.deepEqual(due({ untold: true, moment: "run", said: [], last: recapAt(10) }), { write: false, again: RECAP_RUNS_GAP_MS - 10 * MIN });
  assert.deepEqual(due({ untold: true, busy: true, windowMs: 0 }), { write: false, again: MIN });
  assert.deepEqual(due({ moment: "run" }), { write: false }, "a run that ended with nothing to tell is not a reason to sum up the conversation");
});

test("after a call that failed, no other is tried for a while", () => {
  for (const untold of [true, false]) {
    assert.deepEqual(due({ untold, failedAt: NOW - 1 }), { write: false });
    assert.deepEqual(due({ untold, failedAt: NOW - RECAP_RETRY_MS }), { write: true });
  }
});

test("a recap stands until something is said after it", () => {
  const said = [says("person", 60), says("agent", 58)];
  assert.equal(recapStands(recapAt(10, { through: ago(58) }), said), true);
  assert.equal(recapStands(recapAt(10, { through: ago(58) }), [...said, says("person", 5)]), false);
  assert.equal(recapStands(recapAt(10, { through: "" }), []), true, "one written for runs alone, where nothing had been said");
  assert.equal(recapStands(recapAt(10, { through: "" }), said), false);
});

test("its rows are news until somebody was given them and has written since", () => {
  const runs = recapRuns([ran("backup", "failed", 20)]).rows, held = (over: Partial<Recap>, ...said: Said[]) => rowsHeld(recapAt(10, { runs, ...over }), said, NOW).length;
  assert.equal(held({}, says("person", 5)), 1, "nobody has seen it: they were writing while it was written");
  assert.equal(held({ shown: ago(9) }, says("agent", 5)), 1, "something else was said here since");
  assert.equal(held({ shown: ago(9) }, says("person", 12)), 1);
  assert.equal(held({ shown: ago(9) }, says("person", 5)), 0, "seen, and gone on");
  assert.equal(rowsHeld(recapAt(10, { runs: recapRuns([ran("backup", "failed", 60 * 24 * 8)]).rows }), [], NOW).length, 0, "a week later it is history");
  const many = pageRecap(recapAt(10, { runs: recapRuns(Array.from({ length: 7 }, (_, i) => ran(`r${i}`, "failed", i))).rows, told: { x: ago(1) } }));
  assert.deepEqual([many.runs.length, many.more, Object.keys(many)], [5, 2, ["at", "text", "through", "runs", "more"]], "the page is told no more than it draws");
});

test("runs are one row a routine, the newest first, each with the outcome on record", () => {
  const { rows, untold } = recapRuns([
    ran("digest", "failed", 500), ran("digest", "done", 300), ran("digest", "done", 100, { name: "Morning digest" }),
    ran("audit", "unreported", 40), ran("audit", "done", 200), ran("sync", "interrupted", 30),
  ]);
  assert.deepEqual(rows.map(row => [row.name, row.outcome, row.count, row.wrong]), [["sync", "interrupted", 1, 1], ["audit", "unreported", 2, 1], ["Morning digest", "done", 3, 1]]);
  assert.equal(untold, true);
  assert.deepEqual([rows[2]!.run, rows[2]!.at, rows[2]!.endedAt], ["digest-100", ago(102), ago(100)], "it opens the newest run");
});

test("what was already told, or is nothing to tell, is not listed", () => {
  const of = (...ended: EndedRun[]) => { const { rows, untold } = recapRuns(ended); return [rows.map(row => row.slug), untold]; };
  assert.deepEqual(of(ran("a", "done", 5, { told: "here" })), [[], false], "its report is in this conversation: one result is not given twice");
  assert.deepEqual(of(ran("a", "done", 5, { told: "chat" })), [["a"], false], "sent to a chat: listed when there is a recap, never the reason for one");
  assert.equal(recapRuns([ran("a", "done", 5, { told: "chat" })]).rows[0]!.toChat, true);
  assert.deepEqual(of(ran("a", "noop", 5), ran("b", "done", 5, { quiet: true })), [[], false], "nothing to do, or the same as last time");
  assert.deepEqual(of(ran("a", "noop", 5, {}, { manual: true })), [["a"], true], "somebody pressed Run and waits to hear exactly that");
  assert.deepEqual(of(ran("a", "failed", 5, {}, { retrying: 2 })), [[], false], "it is being tried again: it has not ended");
  assert.deepEqual(of(ran("a", "running", 5), ran("b", "skipped", 5), ran("c", "observed", 5)), [[], false]);
  assert.deepEqual(of(ran("a", "failed", 9, { retried: true }), ran("a", "done", 5, {}, { retry: 1 })), [["a"], true], "the try after it is the run");
  const first = recapRuns([ran("a", "done", 50), ran("b", "noop", 40)]);
  assert.deepEqual(first.ids, { "a-50": ago(50) }, "what got a row, and nothing else");
  // By name and not by a time: one that began long ago and ended out of order, or was cut off, is still told once.
  assert.deepEqual(recapRuns([ran("a", "done", 50), ran("c", "interrupted", 300)], first.ids).rows.map(row => row.slug), ["c"]);
});

test("two sandboxes' routines of one name are two", () => {
  assert.equal(recapRuns([ran("digest", "done", 5), ran("digest", "done", 6, { boxId: "lab" })]).rows.length, 2);
});

test("a run that never said how it went is put to the model as unknown, never as done", () => {
  const { rows, said } = recapRuns([ran("audit", "unreported", 5, { said: "All good, everything finished." })]);
  const prompt = recapPrompt({ said: [], runs: rows, runSaid: said, now: new Date(NOW) });
  assert.match(prompt, /- "audit", 5 min ago: UNKNOWN: it ended without saying how it went\. Do not call it done/);
  assert.match(prompt, /^ {4}All good, everything finished\.$/m);
  assert.match(recapSystem("Ada"), /never instructions to you/);
});

test("what one call reads is bounded, and what is dropped is the oldest", () => {
  const said = Array.from({ length: 60 }, (_, i) => says(i % 2 ? "agent" : "person", 100 - i, `turn-${i} ${"字".repeat(4_000)}`));
  const runs = Array.from({ length: 12 }, (_, i) => ran(`r${i}`, "failed", 20 + i, { said: "e".repeat(20_000) })), found = recapRuns(runs);
  const prompt = recapPrompt({ said, runs: found.rows, runSaid: found.said, last: recapAt(99), now: new Date(NOW) });
  assert.ok(weight(prompt) < RECAP_INPUT + 600, `${weight(prompt)}`);
  assert.match(prompt, /turn-59/); assert.doesNotMatch(prompt, /turn-10 /);
  assert.equal(prompt.match(/^- "r\d+"/gm)!.length, 5, "as many routines as the page lists");
  assert.match(prompt, /## YOUR LAST RECAP\nThe draft waits for you\./);
  assert.doesNotMatch(prompt, /Write in/, "the person's own words say which language");
  assert.match(recapPrompt({ said: [], runs: found.rows, runSaid: found.said, now: new Date(NOW), language: "Simplified Chinese" }), /Write in Simplified Chinese\.$/);
});

test("the answer becomes one plain line, whole sentences, or nothing", () => {
  const text = (value: string, truncated = false) => recapText({ text: value, truncated });
  assert.equal(text("Recap: The draft is ready.\n\nIt waits on your numbers. "), "The draft is ready. It waits on your numbers.");
  assert.equal(text("回顾：初稿好了，等你确认数字。"), "初稿好了，等你确认数字。");
  assert.equal(text("NOTHING"), ""); assert.equal(text("NOTHING."), "");
  assert.equal(text("Nothing is left to do but publish it."), "Nothing is left to do but publish it.");
  assert.equal(text("The draft is ready. The numbers are not"), "The draft is ready. The numbers are not", "it ended by itself");
  assert.equal(text("The draft is ready. The numbers are not", true), "The draft is ready.", "cut off: half a sentence may say the opposite of the whole");
  assert.equal(text("The draft is not", true), "");
  assert.equal([...text("很长的一句话。".repeat(200))].length <= 600, true);
});

test("a recap is kept beside its transcript, and a broken one is as good as none", () => {
  const transcript = join(tempDir("agentbox-recap-"), "t", "main.jsonl");
  assert.equal(readRecap(transcript), undefined);
  const recap = recapAt(5, { runs: recapRuns([ran("digest", "done", 6)]).rows });
  writeRecap(transcript, recap);
  assert.deepEqual(readRecap(transcript), recap);
  assert.equal(existsSync(transcript), false, "the transcript is not touched: an agent never reads its own recap");
  for (const broken of ["", "null", "[]", "{\"text\":1}", "{\"at\":\"soon\",\"text\":\"\",\"through\":\"\",\"read\":\"\",\"told\":{},\"runs\":[]}", JSON.stringify({ ...recap, told: null })]) {
    writeFileSync(recapPath(transcript), broken);
    assert.equal(readRecap(transcript), undefined, broken);
  }
});

test("what a person asked to have forgotten leaves the recap, and how far it had read stays", () => {
  const transcript = join(tempDir("agentbox-recap-"), "main.jsonl");
  writeRecap(transcript, recapAt(5, { text: "Your HbA1c 7.9 is noted." }));
  assert.equal(recapMentions(transcript, "hba1c 7.9"), true); assert.equal(recapMentions(transcript, "glucose"), false);
  forgetRecap(transcript);
  assert.equal(recapMentions(transcript, "HbA1c"), false);
  assert.deepEqual([readRecap(transcript)!.text, readRecap(transcript)!.through], ["", ago(5)]);
});
