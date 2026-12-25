/** The records behind the health page, read back through the ledgers that write them (docs/136). */

import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { archiveSettled } from "./jsonl.ts";
import { endingOf, runFacts, turnFacts, waitFacts } from "./health-records.ts";
import { PersonWaits } from "./person-waits.ts";
import type { PolicyEvent } from "./policy-events.ts";
import { QuestionWatch } from "./question-expiry.ts";
import { TurnLedger } from "./resume.ts";
import type { RunRecord } from "./routine-runs.ts";
import { FULL_ACCESS_BY } from "./tool-permissions.ts";

useTempDirCleanup();

const T0 = Date.parse("2026-12-10T08:00:00Z"), at = (seconds: number) => new Date(T0 + seconds * 1000), iso = (seconds: number) => at(seconds).toISOString();
const lines = (rows: readonly object[]) => rows.map(row => `${JSON.stringify(row)}\n`).join("");

test("each way a turn can end is said as finished, stopped or failed, with why; a word nobody knows is unknown", () => {
  const table: [Parameters<typeof endingOf>[0], ReturnType<typeof endingOf>][] = [
    [{ outcome: { how: "completed", as: "done" } }, { end: "finished" }],
    [{ outcome: { how: "completed", as: "waiting_confirmation" } }, { end: "finished" }],
    [{ outcome: { how: "completed", as: "empty_output" } }, { end: "stopped", why: "empty_output" }],
    [{ outcome: { how: "failed", class: "rate_limit", error: "429 for key sk-secret" } }, { end: "failed", why: "rate_limit" }],
    [{ outcome: { how: "interrupted", by: "person" } }, { end: "stopped", why: "person" }],
    [{ outcome: { how: "preempted", for: "user_work" } }, { end: "stopped", why: "user_work" }],
    [{ outcome: { how: "budget", which: "rounds" } }, { end: "stopped", why: "rounds" }],
    [{ outcome: { how: "not_started", code: "nothing-to-run", reason: "" } }, undefined],
    [{ outcome: { how: "a later word" } as never }, { end: "unknown" }],
    // Lines from before an end carried its outcome.
    [{ how: "done" }, { end: "finished" }], [{ how: "failed", category: "network" }, { end: "failed", why: "network" }],
    [{ how: "incomplete", category: "turn_budget" }, { end: "stopped", why: "turn_budget" }], [{ how: "aborted", category: "person" }, { end: "stopped", why: "person" }],
    [{ how: "resumed" }, { end: "unknown" }], [{}, { end: "unknown" }],
  ];
  for (const [line, want] of table) assert.deepEqual(endingOf(line), want, JSON.stringify(line));
});

test("a turn is counted once, whatever a restart or an archive did to its lines; one with no end is unknown, not finished", () => {
  const path = join(tempDir("health-turns-"), "turns.jsonl"), before = new TurnLedger(path, () => {}, "boot-1"), begin = (ledger: TurnLedger, id: string, s: number, more = {}) => ledger.begin({ id, agentId: "ada", about: "x", now: at(s), ...more });
  begin(before, "plain", 0); before.end("plain", "done", at(30));
  begin(before, "waited", 100); before.end("waited", "waiting_confirmation", at(110)); before.end("ghost", "done", at(111)); // an end whose beginning is not on file
  begin(before, "cut", 200);
  begin(before, "lost", 210);
  // What a crash between archiving and emptying the file leaves: the same lines in both.
  archiveSettled(path, lines([{ id: "plain", event: "begin", agentId: "ada", at: iso(0), boot: "boot-1" }, { id: "plain", event: "end", at: iso(30), how: "done" }]).split("\n"), at(40));
  const after = new TurnLedger(path, () => {}, "boot-2");
  after.end("cut", "resumed", at(300)); begin(after, "cut-again", 301, { resumeOf: "cut" }); after.end("cut-again", "failed", at(311), "timeout");
  begin(after, "waited", 400, { resumeOf: "waited" }); after.end("waited", "done", at(405));
  begin(after, "now", 500);
  begin(before, "going", 230); after.end("going", "continued", at(28_800)); begin(after, "going", 28_801, { resumeOf: "going" }); after.end("going", "done", at(28_861));
  begin(before, "dropped", 220); after.abandon("dropped", "given-up");
  const { facts, damaged } = turnFacts(path, T0, "boot-2"), seconds = Object.fromEntries(facts.map(fact => [(fact.at - T0) / 1000, [fact.end, fact.why, fact.ms]]));
  assert.deepEqual(seconds, {
    0: ["finished", undefined, 30_000],
    100: ["finished", undefined, 15_000], // 10 s, then 5 s after the answer: the wait between them is no part of it
    210: ["unknown", undefined, undefined],
    220: ["stopped", "given_up", undefined], // the host was down for part of it, so how long it ran is not known
    230: ["finished", undefined, undefined], // eight hours of it the host was down
    200: ["failed", "timeout", undefined], // counted when it first began, under whatever id it went on
    500: ["running", undefined, undefined],
  });
  assert.equal(damaged, false);
  assert.equal(turnFacts(path, T0 + 250_000, "boot-2").facts.length, 1, "a turn counts when it began");
});

test("only the archives a window can be in are read, and a line that cannot be read is said", () => {
  const dir = tempDir("health-archives-"), path = join(dir, "turns.jsonl"), turn = (id: string, when: string) => lines([{ id, event: "begin", agentId: "ada", at: when }, { id, event: "end", at: when, how: "done" }]);
  writeFileSync(join(dir, "turns.2026-10.jsonl"), '{"event":"begin" torn\n');
  writeFileSync(join(dir, "turns.2026-12.jsonl"), turn("a", "2026-11-30T23:00:00.000Z") + turn("b", iso(0)));
  writeFileSync(path, turn("c", iso(60)));
  assert.deepEqual([turnFacts(path, Date.parse("2026-11-15"), undefined).facts.length, turnFacts(path, Date.parse("2026-11-15"), undefined).damaged], [3, false]);
  assert.equal(turnFacts(path, Date.parse("2026-10-01"), undefined).damaged, true);
  writeFileSync(join(dir, "torn.jsonl"), '{"id":"x","ev\n');
  assert.equal(turnFacts(join(dir, "torn.jsonl"), T0, undefined).damaged, true, "also one cut before the word that says what it was");
  assert.deepEqual(turnFacts(join(dir, "none.jsonl"), T0, undefined), { facts: [], damaged: false });
});

test("a wait ends as the ledgers say: answered, refused, nobody came, taken back, or still waiting; what the host allowed itself asked nobody", () => {
  const dir = tempDir("health-waits-"), paths = { policy: join(dir, "policy.jsonl"), questions: join(dir, "questions.jsonl"), secrets: join(dir, "secrets.jsonl"), desktops: join(dir, "desktops.jsonl") };
  let now = at(0);
  const ask = (id: string, s: number): PolicyEvent => ({ at: iso(s), kind: "approval-requested", id, fingerprint: id, agentId: "ada", description: "pay the invoice" });
  appendFileSync(paths.policy, lines([ask("yes", 0), ask("no", 10), ask("late", 20), ask("back", 30), ask("open", 40), ask("full", 50), { at: iso(5), kind: "checked", agentId: "ada", request: "approval-ish", allowed: true },
    { at: iso(60), kind: "approval-granted-session", id: "yes", by: "user:ana" }, { at: iso(70), kind: "approval-denied", id: "no", by: "user:ana" }, { at: iso(3620), kind: "approval-expired", id: "late", by: "host" },
    { at: iso(80), kind: "approval-withdrawn", id: "back", by: "host", why: "turn-stopped" }, { at: iso(50), kind: "approval-granted", id: "full", by: FULL_ACCESS_BY },
    { at: iso(90), kind: "approval-granted-always", id: "rule", by: "user:ana", fingerprint: "r", description: "", agentId: "ada" }] satisfies PolicyEvent[]));
  const questions = new QuestionWatch(paths.questions);
  questions.ask({ agentId: "bob", agentName: "Bob", conversation: "main", question: "Which?" });
  questions.ask({ agentId: "bob", agentName: "Bob", conversation: "main", question: "Which one?" }); // in the first one's place
  const secrets = new PersonWaits(paths.secrets, () => {}, () => now);
  secrets.ask({ waitId: "s1", agentId: "ada", at: iso(0) }); now = at(120); secrets.end("s1", { how: "answered", by: "ana" });
  new PersonWaits(paths.desktops).ask({ waitId: "d1", agentId: "ada", at: iso(0) });
  appendFileSync(paths.questions, lines([{ kind: "asked", id: "q9", at: iso(0), askedAt: T0, agentId: "ada" }, { kind: "settled", id: "q9", at: iso(5), verdict: "answered" }, { kind: "settled", id: "q9", at: iso(60), verdict: "answered" }])); // the sweep settles it once more
  const { facts, damaged } = waitFacts(paths, T0), said = (kind: string) => facts.filter(fact => fact.kind === kind).map(fact => [fact.end, fact.ms]);
  assert.deepEqual(said("approval"), [["answered", 60_000], ["refused", 60_000], ["expired", 3_600_000], ["withdrawn", 50_000], ["waiting", undefined]]);
  assert.deepEqual(said("question").map(([end]) => end), ["withdrawn", "waiting", "answered"]);
  assert.equal(said("question")[2]![1], 5_000, "the answer ended the wait, not the sweep after it");
  assert.deepEqual([said("secret"), said("desktop"), damaged], [[["answered", 120_000]], [["waiting", undefined]], false]);
  assert.doesNotMatch(JSON.stringify(facts), /invoice|Which/, "what was asked is not in a figure");
});

test("runs are the ledger's own, two boxes' routines apart, and one cut by a restart has no known end", () => {
  const path = join(tempDir("health-runs-"), "schedules.jsonl"), row = (s: number, slug: string, event: RunRecord["event"], more: Partial<RunRecord> = {}) => ({ slug, at: iso(s), event, agent: "ada", ...more });
  writeFileSync(path, lines([
    row(-100, "digest", "started", { run: "old" }), row(-90, "digest", "finished", { run: "old", result: "done" }),
    row(0, "digest", "started", { run: "1" }), row(60, "digest", "finished", { run: "1", result: "partial", ms: 60_000 }), row(61, "digest", "execution"),
    row(100, "digest", "started", { run: "2", box: "b2" }), row(101, "digest", "finished", { run: "2", box: "b2", result: "failed", ms: 1_000 }),
    row(200, "digest", "started", { run: "3" }), row(300, "digest", "started", { run: "4" }), row(400, "digest", "skipped", { box: "b2", windows: 24 }),
  ]));
  const read = (running: boolean) => runFacts(path, T0, ({ slug, boxId }) => (boxId ? `${slug}@${boxId}` : slug), key => running && key === "digest").facts.map(run => [run.routine, run.outcome, run.ms]);
  assert.deepEqual(read(true).sort(), [["digest", "interrupted", undefined], ["digest", "partial", 60_000], ["digest", "running", undefined], ["digest@b2", "failed", 1_000], ["digest@b2", "skipped", undefined]]);
  assert.equal(runFacts(path, T0, ({ slug }) => slug, () => false).facts.find(run => run.outcome === "skipped")?.windows, 24);
  assert.equal(read(false).filter(([, outcome]) => outcome === "interrupted").length, 2);
});
