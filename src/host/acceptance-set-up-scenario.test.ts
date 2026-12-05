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
