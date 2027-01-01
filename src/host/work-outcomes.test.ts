import { keyDir, sentFilesKey, writeSnapshot } from "./task-deliverables.ts";
import { turnImage } from "./turn-box.ts";
import { TurnLedger } from "./resume.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evidenceDigest } from "./review-dispatch.ts";
import type { Task, TaskChange } from "./tasks.ts";
import { ForkEvents } from "./fork-events.ts";
import { cmdOutcomes, readOutcomeInput } from "./work-outcomes-cli.ts";
import { ENOUGH, outcomeReport, renderOutcomes, workOutcomes, type OutcomeInput } from "./work-outcomes.ts";

const T0 = Date.parse("2026-12-01T10:00:00Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const ME = "p-ana", ADA = "ada";

/** A person's request as the board keeps it: a task with a root, held by the agent. */
function work(n: number, root: "running" | "waiting" | "answered" | "cancelled", history: Partial<TaskChange>[], more: Partial<Task> & { wait?: string; cancelledBy?: string } = {}): Task {
  const { wait, cancelledBy, ...rest } = more, id = `w${n}`;
  const state = { id, owner: ADA, conversation: "main", generation: 1, epoch: 0, status: root, messages: [`m${n}`], peers: [], awaiting: [], ...(wait ? { wait } : {}) };
  return {
    id: `t${n}`, title: "never printed", status: "doing", requester: ME, assigneeId: ADA, origin: { kind: "user" }, createdAt: at(0), updatedAt: at(0),
    history: history.map(line => ({ at: at(0), by: ADA, ...line })) as TaskChange[],
    workRoot: { state, ...(cancelledBy ? { cancellation: { ...state, by: cancelledBy, at: at(9), reason: "stop", participants: [ADA], resources: [] } } : {}) },
    ...rest,
  } as unknown as Task;
}
const turn = (id: string, workId: string, from: number, how?: string, more: object = {}) => [
  JSON.stringify({ id, event: "begin", at: at(from), workId, attempt: 1, model: "m-large", build: { version: "0.5.29", commit: "c" }, ...more }),
  ...(how ? [JSON.stringify({ id, event: "end", at: at(from + 3), how, outcome: { how } })] : []),
];
const spend = (root: string | undefined, minutes: number, tokens: number) =>
  ({ seq: minutes, at: at(minutes), agentId: ADA, agentName: "Ada", provider: "p", model: "m-large", round: 0, inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    ...(root ? { source: { role: "main", root } } : {}) }) as unknown as OutcomeInput["usage"][number];
const submitted = { status: "review" as const, delivery: { action: "submit", version: "v1", by: ADA, at: at(5), submitted: true } as never };
const empty = { turns: [], usage: [], verdicts: [], policy: [] } satisfies Partial<OutcomeInput>;
const four = (row: { execution: { is: string }; verification: { is: string }; delivery: { is: string }; acceptance: { is: string } }) =>
  [row.execution.is, row.verification.is, row.delivery.is, row.acceptance.is];

test("each of the four is read from its own record, and what no record holds is unknown", () => {
  const goal = { status: "achieved", checklist: [], lastVerdict: { at: at(6), passed: true, items: [] } } as never;
  const accepted = work(1, "answered", [submitted, { at: at(8), by: ME, origin: "person", status: "done" }], { status: "done", pursuit: goal, delivery: { submitted: true } as never });
  const corrected = work(2, "running", [submitted, { at: at(8), by: ME, origin: "person", status: "doing", note: "the total is wrong" }]);
  const reviewed = work(3, "answered", [{ ...submitted, evidence: ["out.csv: 12 rows"] }], { status: "review" });
  const redone = work(4, "running", [submitted, { at: at(7), by: ME, origin: "person", status: "done" }, { at: at(20), by: ME, origin: "person", status: "doing" }]);
  const stopped = work(5, "cancelled", [], { cancelledBy: ME });
  const noEvidence = work(6, "running", [{ by: "host", origin: "system", status: "done" }], { status: "done" }); // the host closed it; nothing was submitted, nobody answered
  const unchecked = work(7, "answered", []);
  const noCost = work(8, "answered", []);
  const resumed = work(9, "answered", []);
  const found = workOutcomes({
    tasks: [accepted, corrected, reviewed, redone, stopped, noEvidence, unchecked, noCost, resumed],
    turns: [...turn("a", "w1", 1, "completed"), ...turn("e", "w5", 1, "interrupted"), ...turn("i1", "w9", 1), ...turn("i2", "w9", 4, "completed", { attempt: 2, build: { version: "0.5.30" } })],
    usage: [spend("w1", 2, 100), spend("w1", 3, 50), spend(undefined, 4, 999), spend("w9", 5, 7)], usageFromStart: true,
    verdicts: [{ taskId: "t3", digest: evidenceDigest(reviewed), reviewerId: "rev", verdict: "fail", basis: "", at: at(6) }, { taskId: "t2", digest: "an earlier result", reviewerId: "rev", verdict: "pass", basis: "", at: at(1) }],
    policy: [
      { kind: "approval-requested", at: at(2), id: "ap1", fingerprint: "f", agentId: ADA, description: "", returnTo: { work: { id: "w1" } } } as never,
      { kind: "approval-granted", at: at(4), id: "ap1", by: ME },
      { kind: "approval-requested", at: at(2), id: "ap2", fingerprint: "f", agentId: ADA, description: "" } as never,
    ],
  });
  const by = new Map(found.rows.map(row => [row.taskId, row]));
  assert.deepEqual(four(by.get("t1")!), ["ended", "passed", "delivered", "accepted"]);
  assert.deepEqual(four(by.get("t2")!), ["running", "unverified", "delivered", "changes_requested"], "a verdict on an earlier result is not a check of this one");
  assert.deepEqual(four(by.get("t3")!), ["ended", "failed", "delivered", "unknown"]);
  assert.deepEqual(four(by.get("t4")!), ["running", "unverified", "delivered", "changes_requested"], "accepted, then taken up again: the newer word stands");
  assert.deepEqual(four(by.get("t5")!), ["interrupted", "unverified", "unknown", "stopped"]);
  assert.deepEqual(four(by.get("t6")!), ["ended", "unverified", "unknown", "unknown"], "closed with no delivery on record: unknown, not undelivered");
  assert.deepEqual(four(by.get("t7")!), ["ended", "unverified", "delivered", "unknown"]);
  // Cost is the whole work's or it is not given: the row nobody attributed is in no piece of work.
  assert.equal(by.get("t1")!.tokens, 150);
  assert.equal(by.get("t8")!.tokens, undefined);
  assert.deepEqual([by.get("t1")!.approvals, by.get("t1")!.waitedMs], [1, 120_000]);
  assert.equal(found.unattributedApprovals, 1);
  // Lost with the process and picked up again: one cut, one resumption, and it counts under the version it began on.
  const again = by.get("t9")!;
  assert.deepEqual([again.execution.is, again.interruptions, again.recoveries, again.version, again.versions], ["ended", 1, 1, "0.5.29", ["0.5.29", "0.5.30"]]);
  assert.equal(by.get("t8")!.version, undefined);
  // The usage record no longer reaches back to where this work began: part of a cost is not its cost.
  const cut = workOutcomes({ ...empty, tasks: [resumed], turns: turn("i1", "w9", 1, "completed"), usage: [spend("w9", 5, 7)] });
  assert.equal(cut.rows[0]!.tokens, undefined);
});

test("a person who did nothing accepted nothing, however the work was closed", () => {
  const closedByHost = work(1, "answered", [submitted, { at: at(30), by: "host", status: "done", closed: "delivery" }], { status: "done" });
  const lapsed = work(2, "answered", [submitted, { at: at(30), by: "host", status: "done", closed: "lapsed" }], { status: "done" });
  const selfAccepted = work(3, "answered", [submitted, { at: at(6), status: "done" }], { status: "done" });
  const byAnother = work(4, "answered", [submitted, { at: at(6), by: "bo", origin: "agent", status: "done" }], { status: "done" });
  const report = outcomeReport(workOutcomes({ ...empty, tasks: [closedByHost, lapsed, selfAccepted, byAnother] }));
  assert.deepEqual([report.all.accepted.count, report.all.ended.count, report.coverage.acceptance.count], [0, 4, 0]);
});

test("work nobody asked for, a proposal and unverified history are counted and left out", () => {
  const found = workOutcomes({ ...empty, tasks: [
    work(1, "answered", []), work(2, "answered", [], { origin: { kind: "internal" } as never }), work(3, "answered", [], { origin: { kind: "user", parentId: "t1" } as never }),
    work(4, "answered", [], { origin: undefined }), work(5, "answered", [], { proposedBy: ADA }), work(6, "answered", [], { createdAt: at(-9000) }),
  ], fromMs: T0 - 60_000 });
  assert.deepEqual(found.rows.map(row => row.taskId), ["t1"]);
  assert.deepEqual(found.skipped, { notAPersons: 2, unknownSource: 1, proposals: 1, unverifiedHistory: 0, outsideWindow: 1 });
});

test("two versions side by side: a small group says nothing, and a row holds no words", () => {
  const tasks: Task[] = [], turns: string[] = [];
  const add = (count: number, version: string, accepted: number, labs?: object) => {
    for (let i = 0; i < count; i += 1) {
      const n = tasks.length + 1, task = work(n, "answered", i < accepted ? [submitted, { at: at(8), by: ME, origin: "person", status: "done" }] : [submitted], { status: i < accepted ? "done" : "review" });
      if (labs) Object.assign(task.workRoot!.state, { labs });
      tasks.push(task);
      turns.push(...turn(`x${n}`, `w${n}`, n, "completed", { build: { version } }));
    }
  };
  add(ENOUGH, "0.5.28", 2); add(ENOUGH, "0.5.29", ENOUGH - 2, { recall: "recall-v1:00000000-0000-4000-8000-000000000000" }); add(3, "0.5.30", 3);
  const found = workOutcomes({ ...empty, tasks, turns }), report = outcomeReport(found), page = renderOutcomes(report).join("\n");
  assert.deepEqual(report.byVersion.map(group => [group.name, group.works, group.enough]), [["0.5.28", ENOUGH, true], ["0.5.29", ENOUGH, true], ["0.5.30", 3, false]]);
  const reading = (index: number, rate: string) => report.versions[index]!.rates.find(one => one.rate === rate)!.reading;
  assert.deepEqual([reading(0, "accepted"), reading(0, "delivered"), reading(1, "accepted")], ["apart", "not_told_apart", "too_few"]);
  assert.match(page, /0\.5\.30 — 3 piece\(s\) of work: too few to say/);
  assert.match(page, /accepted: 2\/20 10% \[\d+%–\d+%\] → 18\/20 90% \[\d+%–\d+%\] — apart \(an observation, not a cause\)/);
  assert.match(page, /0\.5\.29 → 0\.5\.30: too few to say/);
  assert.deepEqual(report.byLab.map(one => [one.lab, one.on.works, one.off.works]), [["recall", ENOUGH, ENOUGH + 3]]);
  // The pin identifies a person's choice and the title is the person's words: neither leaves the records.
  assert.doesNotMatch(JSON.stringify(found.rows) + page, /recall-v1|never printed/);
});

test("the command reads an installation's files and leaves every one of them as it was", async () => {
  const home = mkdtempSync(join(tmpdir(), "outcomes-"));
  try {
    const task = work(1, "answered", [submitted, { at: at(8), by: ME, origin: "person", status: "done" }], { status: "done" });
    writeFileSync(join(home, "tasks.jsonl"), [JSON.stringify({ kind: "counter", value: 1 }), JSON.stringify({ kind: "task", task: { ...task, status: "doing" } }), JSON.stringify({ kind: "task", task }), "{torn"].join("\n"));
    writeFileSync(join(home, "turns.jsonl"), turn("a", "w1", 1, "completed").join("\n") + "\n");
    writeFileSync(join(home, "usage.jsonl"), [spend("w1", 2, 40), spend("w1", 3, 60)].map(row => JSON.stringify(row)).join("\n") + "\n");
    // Compaction already added up the first row: it is counted from there, once.
    writeFileSync(join(home, "usage.jsonl.history.jsonl"), JSON.stringify({ from: 1, to: 2, at: at(2), rows: [{ ...spend("w1", 2, 40), calls: 1 }] }) + "\n");
    writeFileSync(join(home, "config.json"), JSON.stringify({ rates: { "m-large": { inputPerM: 1, outputPerM: 1 } } }));
    const digest = () => readdirSync(home).sort().map(name => `${name} ${statSync(join(home, name)).mtimeMs} ${createHash("sha256").update(readFileSync(join(home, name))).digest("hex")}`);
    const before = digest(), out: string[] = [];
    assert.equal(await cmdOutcomes(["--json"], { home, out: line => out.push(line), err: line => out.push(line) }), 0);
    assert.equal(await cmdOutcomes(["--rows", "--from", at(-60)], { home, out: line => out.push(line), err: line => out.push(line) }), 0);
    assert.deepEqual(digest(), before);
    const { rows } = JSON.parse(out[0]!) as { rows: { tokens: number; money: number; acceptance: { is: string } }[] };
    assert.deepEqual(rows.map(row => [row.tokens, row.money, row.acceptance.is]), [[100, 0.0001, "accepted"]]);
    assert.match(out.join("\n"), /t1 {2}2026-12-01T10:01 {2}0\.5\.29 {2}request {2}ended {2}unverified {2}delivered {2}accepted/);
    assert.equal(await cmdOutcomes(["--since", "x"], { home, out: () => {}, err: () => {} }), 2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("fork checks survive restart only for the current report, request and result", t => {
  const home = mkdtempSync(join(tmpdir(), "fork-outcomes-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const task = work(1, "answered", []);
  const state = task.workRoot!.state;
  const save = () => writeFileSync(join(home, "tasks.jsonl"), JSON.stringify({ kind: "task", task }) + "\n");
  save();
  const read = () => workOutcomes(readOutcomeInput(home)).rows[0]!.verification.is;
  const forks = new ForkEvents(join(home, "fork-events.jsonl"));
  forks.spawned({ id: "child", agentId: ADA, parent: "main", child: "side", brief: "check", childScope: { workId: state.id } });
  const check = { source: "fork-verifier", treeDigest: "0123456789abcdef", generation: 1, at: at(1), passed: true,
    root: { workId: state.id, generation: state.generation, epoch: state.epoch, digest: evidenceDigest(task) } } as const;
  const report = (passed: boolean) => forks.reported("child", "done", undefined, new Date(at(2)), undefined, undefined, { ...check, passed });
  report(true);
  report(true);
  assert.equal(read(), "passed");
  task.title = "replacement";
  save();
  assert.equal(read(), "unverified");
  task.title = "never printed";
  save();
  forks.steered("child");
  assert.equal(read(), "unverified");
  report(false);
  assert.equal(read(), "failed");
  forks.reported("child", "done");
  assert.equal(read(), "unverified");
  report(true);
  state.epoch++;
  save();
  assert.equal(read(), "unverified");
  state.epoch--;
  save();
  assert.equal(read(), "passed");
  const feed = join(home, "fork-events.jsonl");
  writeFileSync(feed, '{"event":\n' + '{}\n'.repeat(4000), { flag: "a" });
  assert.equal(read(), "unverified");
  const restarted = new ForkEvents(feed);
  restarted.spawned({ id: "other", agentId: ADA, parent: "main", child: "other", brief: "trigger compaction" });
  assert.ok(statSync(feed).size < 12000, "the damaged feed was compacted");
  assert.equal(read(), "unverified", "compaction must not resurrect an invalidated verdict");
  restarted.reported("child", "done", undefined, new Date(at(3)), undefined, undefined, check);
  assert.equal(read(), "passed", "a fresh check can establish coverage again");
});

test("only checks against the current delivery contribute to coverage", () => {
  const check = (sha256: string, status: string) => ({ artifact: { path: "report", sha256 }, by: ADA, generation: 1, epoch: 0, status, turn: "a", call: sha256 });
  const file = (sha256: string, status?: string) => ({ id: sha256, path: "report", sha256, comparisons: status ? [check(sha256, status)] : [] });
  for (const [status, expected] of [[undefined, "unverified"], ["different", "failed"], ["equal", "passed"]] as const) {
    const task = work(1, "answered", [], { brief: { independent: true, requests: [] } as never, deliverables: [file("A", "equal"), file("B", status)] as never });
    const found = workOutcomes({ ...empty, tasks: [task] });
    assert.equal(found.rows[0]!.verification.is, expected);
    assert.equal(outcomeReport(found).coverage.verified.count, status ? 1 : 0);
  }
});

test("parallel approvals count twice, shared wall time once, unresolved ends remain unknown", () => {
  const tasks = [work(1, "running", [{ status: "blocked", at: at(2) }, { status: "doing", at: at(5) }])];
  const policy: OutcomeInput["policy"] = ["a", "b"].flatMap(id => [
    { kind: "approval-requested", at: at(0), id, returnTo: { work: { id: "w1" } } } as never,
    { kind: "approval-granted" as const, at: at(10), id, by: ME },
  ]);
  const row = workOutcomes({ ...empty, tasks, policy }).rows[0]!;
  assert.deepEqual([row.asks, row.approvals, row.waitedMs], [1, 2, 600_000]);
  assert.equal(workOutcomes({ ...empty, tasks, policy: policy.slice(0, -1) }).rows[0]!.waitedMs, undefined);
});

test("a durable decision survives the card window, missing history and first build remain unknown", () => {
  const task = work(1, "answered", Array.from({ length: 35 }, (_, i) => ({ at: at(i + 9), note: "progress" })).slice(-30));
  task.kept = 1;
  task.wait = { id: "q", by: ADA, at: at(3), for: "review", left: at(8), answer: { id: "a", by: ME, at: at(8), what: "accepted" } };
  const turns = [...turn("a", "w1", 0, "completed", { build: undefined }), ...turn("b", "w1", 5, "completed")];
  const found = workOutcomes({ ...empty, tasks: [task], turns }), row = found.rows[0]!;
  assert.equal(row.acceptance.is, "accepted");
  assert.equal(row.asks, undefined);
  assert.equal(row.waitedMs, undefined);
  assert.equal(row.version, undefined);
  assert.deepEqual(row.versions, ["0.5.29"]);
  assert.equal(outcomeReport(found).coverage.version.count, 0);
  task.wait.for = "blocked";
  task.history[0] = { by: ME, origin: "person", at: at(9), status: "doing" };
  assert.equal(workOutcomes({ ...empty, tasks: [task] }).rows[0]!.acceptance.is, "changes_requested");
  task.wait.answer!.by = ADA;
  assert.equal(workOutcomes({ ...empty, tasks: [task] }).rows[0]!.acceptance.is, "unknown");
  task.wait = { id: "q", by: ADA, at: at(3), for: "blocked", left: at(8) };
  assert.equal(workOutcomes({ ...empty, tasks: [task] }).rows[0]!.waitedMs, undefined);
  task.history = [{ id: "q", by: ADA, at: at(3), status: "blocked" }];
  assert.equal(workOutcomes({ ...empty, tasks: [task] }).rows[0]!.waitedMs, 300_000);
  task.wait.on = ME;
  task.wait.answer = { id: "later", by: ME, at: at(7), what: "answered" };
  task.history.push({ by: "another", origin: "person", at: at(4), note: "aside" },
    { by: ME, origin: "person", at: at(5), note: "answer" }, { id: "later", by: ME, origin: "person", at: at(7), note: "detail" },
    { by: ADA, at: at(8), status: "doing" });
  assert.equal(workOutcomes({ ...empty, tasks: [task] }).rows[0]!.waitedMs, 120_000);
});

test("unreadable turn rows do not hide subsequent work", () => {
  const result = workOutcomes({ ...empty, tasks: [work(1, "answered", [])],
    turns: ["null", "[]", "false", ...turn("a", "w1", 1, "completed")] });
  assert.equal(result.rows[0]!.version, "0.5.29");
});

test("a partial meter makes only that work's total unknown", () => {
  for (const gap of [{ metering: "missing" }, { metering: "invalid" }, { anomaly: "unmetered_delegate" }] as const) {
    const result = workOutcomes({ ...empty, tasks: [work(1, "answered", []), work(2, "answered", [])],
      usageFromStart: true, usage: [spend("w1", 1, 40), { ...spend("w1", 2, 0), ...gap }, spend("w2", 3, 23)] });
    assert.equal(result.rows.find(row => row.id === "w1")!.tokens, undefined);
    assert.equal(result.rows.find(row => row.id === "w2")!.tokens, 23);
  }
});

test("usage must cover the whole work across archive and live boundaries", async () => {
  const home = mkdtempSync(join(tmpdir(), "usage-outcomes-"));
  try {
    writeFileSync(join(home, "tasks.jsonl"), JSON.stringify({ kind: "task", task: work(1, "answered", []) }));
    const batch = (seq: number, root = "w1") => ({ from: seq, to: seq, rows: [{ ...spend(root, 0, 10), calls: 1 }] });
    const read = async (history: unknown[], live: unknown[], start = 1) => {
      writeFileSync(join(home, "turns.jsonl"), turn("a", "w1", start, "completed").join("\n"));
      for (const [name, rows] of [["usage.jsonl", live], ["usage.jsonl.history.jsonl", history]] as const)
        writeFileSync(join(home, name), rows.map(row => typeof row === "string" ? row : JSON.stringify(row)).join("\n"));
      const out: string[] = [];
      assert.equal(await cmdOutcomes(["--json"], { home, out: s => out.push(s), err: assert.fail }), 0);
      return JSON.parse(out[0]!).rows[0].tokens;
    };
    const a = spend("w1", 1, 10), b = spend("w1", 2, 10), c = spend("w1", 3, 10);
    assert.equal(await read([], [a, "{torn", c]), undefined);
    assert.equal(await read([batch(1)], [c]), undefined);
    assert.equal(await read([batch(1), batch(3)], []), undefined);
    assert.equal(await read([batch(2)], [c]), undefined);
    assert.equal(await read([batch(1), batch(2)], [b, c]), 30);
    assert.equal(await read([], [a, b, c]), 30);
    assert.equal(await read([batch(1), "{torn"], []), undefined);
    assert.equal(await read([batch(2, "other")], [{ ...c, at: at(16), source: { role: "child", root: "w1" } }], 15), 10);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("the first Box build survives restart and stays separate from the app version", t => {
  const home = mkdtempSync(join(tmpdir(), "image-outcomes-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const tasks = [1, 2, 3, 4].map(n => work(n, "answered", []));
  writeFileSync(join(home, "tasks.jsonl"), tasks.map(task => JSON.stringify({ kind: "task", task })).join("\n"));
  const ledger = new TurnLedger(join(home, "turns.jsonl"));
  const a = "2026-01-01T00:00:00Z", b = "2026-02-01T00:00:00Z";
  const link = { imageBuild: a };
  const before = turnImage(link, "docker");
  link.imageBuild = b;
  const after = turnImage(link, "docker");
  assert.equal(turnImage(undefined, "docker"), "unknown");
  const turns = [["w1", before], ["w1", after], ["w2", after], ["w3", turnImage(link, "host")], ["w4", undefined], ["w4", after]] as const;
  for (const [i, [workId, image]] of turns.entries()) {
    ledger.begin({ id: String(i), agentId: ADA, about: "", workId, build: { version: "1", commit: "c" }, ...(image ? { boxImage: image } : {}) });
    ledger.end(String(i), "done");
  }
  const found = workOutcomes(readOutcomeInput(home));
  const by = new Map(found.rows.map(row => [row.id, row]));
  assert.deepEqual(by.get("w1")?.boxImages, [a, b]);
  assert.deepEqual(["w1", "w2", "w3", "w4"].map(id => by.get(id)?.boxImage), [a, b, "none", "unknown"]);
  assert.deepEqual(by.get("w4")?.boxImages, [b]);
  assert.deepEqual(outcomeReport(found).byVersion.map(g => [g.name, g.works]), [["1", 4]]);
});

test("a reply, the exact copy still obtainable, and its content check are different observations", async t => {
  const home = mkdtempSync(join(tmpdir(), "file-outcomes-")), board = join(home, "tasks.jsonl");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const key = sentFilesKey(ADA, "main"), name = "private.txt";
  const first = writeSnapshot(board, key, Buffer.from("one")), last = writeSnapshot(board, key, Buffer.from("two"));
  const path = "/work/" + name;
  const checked = { by: ADA, generation: 1, epoch: 0, artifact: { path, sha256: first }, status: "equal" };
  writeSnapshot(board, "t2", Buffer.from("one"));
  const item = { id: "d1", name, path, run: "b", sha256: first, size: 3, by: ADA, generation: 1, epoch: 0, at: at(2), note: "", comparisons: [checked] as never };
  const tasks = [work(1, "answered", []), work(2, "answered", [], { deliverables: [item] }), work(3, "answered", [])];
  writeFileSync(board, tasks.map(task => JSON.stringify({ kind: "task", task })).join("\n"));
  const turns = [...turn("a", "w1", 1, "completed", { agentId: ADA }), ...turn("b", "w2", 5, "completed", { agentId: ADA }),
    ...turn("c", "w3", 9, "completed")];
  writeFileSync(join(home, "turns.jsonl"), turns.join("\n"));
  const told = { type: "told", agentId: ADA, conversation: "main", turnId: "b", text: "private message", files: [{ name, sha256: first }] };
  const activity = [
    { ...told, turnId: "a", conversation: "elsewhere" }, { ...told, turnId: "a", agentId: "other" },
    { ...told, turnId: "c" }, told, { ...told, files: [{ name, sha256: last }] },
    { ...told, files: [{ name, deliverable: { task: "t2", id: "d1" } }] },
  ];
  writeFileSync(join(home, "activity.jsonl"), activity.map(row => JSON.stringify(row)).join("\n") + "\n{torn");
  const read = () => workOutcomes(readOutcomeInput(home)).rows;
  const rows = read();
  assert.deepEqual(read(), rows);
  assert.equal(rows[0]!.delivery.is, "delivered");
  assert.deepEqual(rows[0]!.deliveryEvidence, { answer: "recorded", attachments: "unknown", files: [] });
  assert.equal(rows[2]!.deliveryEvidence?.attachments, "unknown", "an old turn with no sender cannot borrow a file");
  assert.deepEqual(rows[1]!.deliveryEvidence!.files.map(f => [f.source, f.version, f.copy, f.comparison]), [
    ["task", 1, "available", "equal"], ["conversation", 1, "available", "unverified"], ["conversation", 2, "available", "unverified"],
    ["conversation", undefined, "unknown", "unverified"],
  ]);
  rmSync(join(keyDir(board, key), first));
  assert.deepEqual(read()[1]!.deliveryEvidence!.files.map(f => f.copy), ["available", "unavailable", "available", "unknown"]);
  const out: string[] = [];
  for (const flag of ["--json", "--rows"]) await cmdOutcomes([flag], { home, out: s => out.push(s), err: assert.fail });
  assert.match(out.join("\n"), /version 1 copy unavailable comparison unverified/);
  for (const secret of [name, first, last, "private message"]) assert.ok(!out.join("").includes(secret));
  for (const workId of ["w1", undefined]) {
    writeFileSync(join(home, "turns.jsonl"), [...turns, JSON.stringify({ event: "begin", id: "b", workId, agentId: ADA })].join("\n"));
    assert.ok(read().every(row => row.deliveryEvidence?.attachments === "unknown"), "an ambiguous turn id does not establish ownership");
  }
});
