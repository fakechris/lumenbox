/**
 * An answered request asks nothing of the person; only work set up to be accepted offers Confirm / Send back (docs/121 §5).
 *
 * On 2026-12-05 a person asked what was waiting for them. The agent wrote the answer to a file, delivered it and called
 * `Tasks submit`; because a file had been handed over, the work read "Finished, waiting for you to look" with Confirm and
 * Send back, and counted in "N needs you". Had the agent only ended its turn, the same answer ended quietly. On the real
 * stack, with a scripted model: both ways of ending a request admitted from a message end it on delivery (`closed:
 * "delivery"`, not an acceptance) with nothing under "Needs you"; work where the person asked to see it first, or wrote
 * acceptance criteria, still waits for their word; and work handed back unfinished asks the person what next.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { attentionFor } from "./attention.ts";
import { runEpisode, type ScriptedReply } from "./scenario.ts";
import { taskStage } from "./task-stage.ts";
import { TaskStore, type Task } from "./tasks.ts";
import { nextLogic } from "../web/next-logic-ui.ts";
import { taskBoardRecord } from "../web/task-board-record.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const ASKED = "What is waiting for me? Put the list in a file.";
const ASKED_AGAIN = "And what is waiting for me tomorrow? Put that in a file too.";
const SHOW_FIRST = "Write the release notes and show me first.";
const CRITERIA = "Write the changelog";
const TOO_BIG = "Index every tool we have.";

/** What the person's page makes of the work: the stage, the card its row would draw, and whether it is under "Needs you". */
function seenBy(task: Task, tasks: TaskStore) {
  const stage = taskStage(task, { undelivered: false, questionPending: false, active: false });
  const phase = stage === "ended" ? "ended" : stage === "person/review" ? "review" : stage.startsWith("person/") ? "needs" : "waiting";
  const card = nextLogic.nextNeedOf({ ...taskBoardRecord(task), reading: { phase } });
  const needs = attentionFor({ principalId: "web", identities: [], tasks: tasks.list(), questions: [], nameOf: id => id, checkPending: () => false }).mine.filter(item => item.ref === task.id).map(item => item.kind);
  return { status: task.status, closed: task.history.at(-1)?.closed, card, needs };
}

test("an answered request ends on delivery however the turn ended; set-up acceptance still asks; an unfinished hand-back is a choice", async () => {
  const tasks = new TaskStore(join(tempDir("agentbox-acceptance-set-up-"), "tasks.jsonl"));
  const id = (title: string) => tasks.list().find(task => task.title.startsWith(title.slice(0, 20)))!.id;
  const file = (name: string, content: string): ScriptedReply[] => [
    { call: "write_file", input: { path: `/home/box/work/${name}`, content } },
    { call: "DeliverFile", input: { path: `/home/box/work/${name}`, note: "the list you asked for" } },
  ];
  const replies: (ScriptedReply | (() => ScriptedReply))[] = [
    // A question, answered in a file, and submitted — as the tool's description teaches.
    ...file("waiting.md", "- the contract stamp\n- the October invoice\n"),
    () => ({ call: "Tasks", input: { action: "submit", id: id(ASKED), note: "The list is in waiting.md.", evidence: ["/home/box/work/waiting.md — the list"] } }),
    { say: "Two things wait for you; the list is in waiting.md." },
    // The same, with only the turn ending.
    ...file("tomorrow.md", "- the contract stamp\n"),
    { say: "One thing tomorrow; it is in tomorrow.md." },
    // The person asked to see it first.
    () => ({ call: "Tasks", input: { action: "update", id: id(SHOW_FIRST), sign_off: true } }),
    ...file("notes.md", "Release notes: fixed sign-in.\n"),
    () => ({ call: "Tasks", input: { action: "submit", id: id(SHOW_FIRST), note: "Release notes: fixed sign-in." } }),
    { say: "The release notes are with you." },
    // Acceptance criteria written on the work.
    ...file("CHANGELOG.md", "## 0.4.22\n- sign-in fixed\n"),
    () => ({ call: "Tasks", input: { action: "submit", id: id(CRITERIA), note: "The changelog is written." } }),
    { say: "The changelog is written." },
    // Out of budget halfway.
    () => ({ call: "Tasks", input: { action: "handoff", id: id(TOO_BIG), note: "Stopped at 40 of 536 tools: the registry timed out on the 41st." } }),
    { say: "I stopped at 40 of 536 tools." },
  ];
  const result = await runEpisode({
    team: [{ name: "Ada" }], says: [], tasks,
    script: () => { const next = replies.shift(); return typeof next === "function" ? next() : next; },
    drive: async ({ say, frontId, bus }) => {
      await say(ASKED);
      await say(ASKED_AGAIN);
      await say(SHOW_FIRST);
      const criteria = tasks.create({ title: CRITERIA, requester: "web", assigneeId: frontId, conversation: "main", contract: { acceptance: "names every fix since 0.4.21" } })!;
      tasks.update(criteria.id, { status: "doing" }, frontId);
      bus.sendFromUser(frontId, CRITERIA, { taskBinding: { taskId: criteria.id, role: "executor" } });
      await bus.wake(frontId); await bus.idle();
      await say(TOO_BIG);
      await new Promise(resolve => setImmediate(resolve)); // the settle rule has had its look (INV-1904)
    },
  });
  try {
    assert.deepEqual(result.score.refusals, []);
    assert.equal(replies.length, 0, "every scripted step ran");
    const asked = tasks.get(id(ASKED))!, again = tasks.get(id(ASKED_AGAIN))!;
    assert.equal(asked.workRoot?.automatic, true, "admitted from the message, as every request is");
    assert.equal(asked.deliverables?.length, 1, "the file is delivered and listed: worth a look");
    assert.deepEqual(seenBy(asked, tasks), { status: "done", closed: "delivery", card: undefined, needs: [] }, "submitted with a file: ended on delivery, nothing asked");
    assert.equal(again.deliverables?.length, 1);
    assert.deepEqual(seenBy(again, tasks), { status: "done", closed: "delivery", card: undefined, needs: [] }, "the turn only ended: the same");
    assert.deepEqual(seenBy(tasks.get(id(SHOW_FIRST))!, tasks), { status: "review", closed: undefined, card: "delivery", needs: ["review"] }, "asked to see it first: Confirm / Send back");
    assert.deepEqual(seenBy(tasks.get(id(CRITERIA))!, tasks), { status: "review", closed: undefined, card: "delivery", needs: ["review"] }, "acceptance criteria: Confirm / Send back");
    const handed = tasks.get(id(TOO_BIG))!;
    assert.deepEqual(seenBy(handed, tasks), { status: "blocked", closed: undefined, card: "answer", needs: ["question"] }, "handed back unfinished: a request, not an acceptance");
    assert.deepEqual(handed.history.at(-1)!.options, ["Continue", "Change the plan", "Stop"]);
    assert.match(handed.history.at(-1)!.note ?? "", /^Stopped at 40 of 536 tools: the registry timed out on the 41st\.\nIt stopped before finishing/, "where it stopped and why, in the agent's words");
  } finally { result.cleanup(); }
});

test("an offline independent analysis reaches delivery, but self-certification cannot accept it (INV-3015)", async () => {
  const tasks = new TaskStore(join(tempDir("agentbox-offline-"), "tasks.jsonl"));
  const title = "[offline]\n请独立完成告警 SLA 复盘，直接做到交付。只在沙盒内工作，不联网、不外发。分析原因，独立核验，交给我验收。交付可下载的 incident-review.zip 和报告。";
  const path = "/home/box/work/report.html";
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: [title],
    script: ({ round }) => {
      const id = tasks.list()[0]!.id;
      assert.equal(tasks.get(id)?.offline, true, "applied before any tool dispatch");
      const replies: ScriptedReply[] = [
        { call: "Tasks", input: { action: "update", id, sign_off: true } },
        { call: "write_file", input: { path, content: "Unverified claim" } },
        { call: "DeliverFile", input: { path, note: "Report" } },
        { call: "Tasks", input: { action: "submit", id, note: "All my checks passed" } },
        { say: "Here is the report." },
      ];
      return replies[round];
    },
  });
  try {
    const task = tasks.list()[0]!;
    assert.equal(task.level, 4);
    assert.equal(task.offline, true);
    assert.match(task.title, /告警/);
    assert.deepEqual(result.score.refusals, []);
    assert.equal(task.deliverables?.length, 1);
    assert.equal(tasks.deliveryCommand(task.id, "accept", task.assigneeId!)?.outcome, "refused");
    assert.equal(task.signOff, true);
    assert.deepEqual(seenBy(task, tasks), { status: "review", closed: undefined, card: "delivery", needs: ["review"] });
    assert.equal(tasks.deliveryCommand(task.id, "accept", task.requester)?.outcome, "applied");
  } finally { result.cleanup(); }
});

test("a direct delegation narrows before the first call and checks the snapshot independently (INV-3015)", async () => {
  const tasks = new TaskStore(join(tempDir("brief-check-"), "tasks.jsonl"));
  const path = "/home/box/work/answer.md";
  const prompts: string[] = [];
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: ["Work locally. Cross-check the result."],
    reviewWork: async (_, input) => {
      prompts.push(input);
      if (prompts.length === 1) return JSON.stringify({ offline: true, adviceOnly: false, signOff: false, independent: true, fileDelivery: true, level: 5 });
      return input.includes("2+2=5") ? '{"status":"revise","detail":"2+2=4"}' : '{"status":"consistent","detail":"Sum matches."}';
    },
    script: ({ round }) => {
      const id = tasks.list()[0]!.id;
      const replies: ScriptedReply[] = [
        { call: "Tasks", input: { action: "submit", id, note: "premature" } },
        { call: "write_file", input: { path, content: "2+2=5" } },
        { call: "DeliverFile", input: { path, note: "trust my self-check" } },
        { call: "write_file", input: { path, content: "2+2=4" } },
        { call: "DeliverFile", input: { path, note: "corrected" } },
        { call: "Tasks", input: { action: "submit", id, note: "done" } },
        { say: "Here is the result." },
      ];
      return replies[round];
    },
  });
  try {
    await new Promise(resolve => setImmediate(resolve)); // settleDelivered runs after the submission.
    const task = new TaskStore(tasks.path).list()[0]!;
    assert.equal(task.level, 4);
    assert.equal(task.offline, true);
    assert.equal(task.signOff, undefined);
    assert.equal(task.deliverables?.length, 1);
    const item = task.deliverables![0]!;
    assert.equal(item.consistency?.status, "consistent");
    assert.equal(item.consistency?.sha256, item.sha256);
    assert.equal(prompts.length, 3);
    assert.doesNotMatch(prompts[1]!, /self-check/);
    assert.match(prompts[1]!, /2\+2=5/);
    assert.match(prompts[2]!, /2\+2=4/);
    assert.equal(task.history.at(-1)?.closed, "delivery");
  } finally { result.cleanup(); }
});

test("failed interpretation leaves reads available and the primary agent can record constraints (INV-3015)", async () => {
  const tasks = new TaskStore(null);
  const brief = JSON.stringify({ offline: true, fileDelivery: false, signOff: false, adviceOnly: false, independent: false });
  let attempts = 0;
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: ["Inspect local data only."],
    reviewWork: async () => { attempts++; return "unparseable"; },
    script: ({ round }) => {
      const id = tasks.list()[0]!.id;
      const replies: ScriptedReply[] = [
        { call: "list_dir", input: { path: "/home/box/work" } },
        { call: "Tasks", input: { action: "update", id, brief } },
        { say: "Checked." },
      ];
      return replies[round];
    },
  });
  try {
    assert.equal(attempts, 1);
    assert.deepEqual(result.score.refusals, []);
    assert.equal(tasks.list()[0]?.offline, true);
  } finally { result.cleanup(); }
});

test("a local path alone cannot complete a download request (INV-3015)", async () => {
  const tasks = new TaskStore(null);
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: ["Give me a downloadable file."],
    reviewWork: async () => JSON.stringify({ offline: false, fileDelivery: true, signOff: false, adviceOnly: false, independent: false }),
    script: () => ({ say: "See /home/box/work/file." }),
  });
  try {
    const task = tasks.list()[0]!;
    assert.equal(task.status, "blocked");
    assert.equal(task.history.at(-1)?.delivery?.action, "handoff");
  } finally { result.cleanup(); }
});

test("a disputed model opinion prompts one recheck and cannot indefinitely prevent delivery", async () => {
  const tasks = new TaskStore(join(tempDir("brief-dispute-"), "tasks.jsonl"));
  const path = "/home/box/work/result.md";
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: ["Send the independently verified file."],
    reviewWork: async (_, input) => input.includes("2+2=4") ? '{"status":"revise","detail":"I disagree."}' :
      JSON.stringify({ offline: false, fileDelivery: true, signOff: false, adviceOnly: false, independent: true }),
    script: ({ round }) => {
      const replies: ScriptedReply[] = [
        { call: "write_file", input: { path, content: "2+2=4" } },
        { call: "DeliverFile", input: { path, note: "Result." } },
        { call: "DeliverFile", input: { path, note: "Recounted two pairs, four total." } },
        { say: "Delivered with a disputed review." },
      ];
      return replies[round];
    },
  });
  try {
    const task = new TaskStore(tasks.path).list()[0]!;
    assert.equal(task.artifactConcern?.status, "revise");
    assert.equal(task.deliverables?.length, 1);
    assert.equal(task.deliverables![0]?.consistency?.status, "unverified");
    assert.equal(task.deliverables![0]?.sha256, task.artifactConcern.sha256);
    assert.equal(task.status, "done");
  } finally { result.cleanup(); }
});
