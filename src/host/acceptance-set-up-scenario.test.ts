import { fixtureAdmission } from "../testing/admission.ts";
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
      bus.sendFromUser(frontId, CRITERIA, fixtureAdmission({ taskBinding: { taskId: criteria.id, role: "executor" } }));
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

test("explicit controls bind before the first action even with a false negative from the reader", async () => {
  const tasks = new TaskStore(join(tempDir("brief-check-"), "tasks.jsonl"));
  const path = "/home/box/work/answer.md";
  const prompts: string[] = [];
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: ["[offline]\n[independent-check]\n[file-delivery]\n[sign-off]\nWork locally."],
    reviewWork: async (_, input) => {
      prompts.push(input);
      return JSON.stringify({ offline: false, adviceOnly: false, signOff: false, independent: false, fileDelivery: false, level: 5 });
    },
    script: ({ round }) => {
      const task = tasks.list()[0]!;
      assert.equal(task.offline, true);
      assert.equal(task.signOff, true);
      assert.equal(task.brief?.independent, true);
      const replies: ScriptedReply[] = [
        { call: "Tasks", input: { action: "submit", id: task.id, note: "premature" } },
        { call: "write_file", input: { path, content: "2+2=4" } },
        { call: "DeliverFile", input: { path, note: "I independently verified this" } },
        { call: "Tasks", input: { action: "submit", id: task.id, note: "done" } },
        { say: "Here is the result." },
      ];
      return replies[round];
    },
  });
  try {
    const task = new TaskStore(tasks.path).list()[0]!;
    assert.equal(task.level, 4);
    assert.equal(task.title, "Work locally.");
    assert.equal(task.status, "review");
    assert.equal(task.deliverables?.length, 1);
    assert.equal(task.deliverables![0]!.comparisons, undefined);
    assert.equal(prompts.length, 1, "no second model reads the file or decides its validity");
    assert.doesNotMatch(prompts[0]!, /2\+2/);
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

test("only an actual comparison of the exact version accompanies a submission", async () => {
  const tasks = new TaskStore(join(tempDir("compare-"), "tasks.jsonl"));
  const path = "/home/box/work/result.md", source = "/home/box/work/source.txt";
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: ["[independent-check]\n[file-delivery]\nCompare the files."],
    script: ({ round }) => {
      const replies: ScriptedReply[] = [
        { call: "write_file", input: { path: source, content: "42" } },
        { call: "write_file", input: { path, content: "41" } },
        { call: "bash", input: { command: "exit 0", check: [path, source] } },
        { call: "bash", input: { command: "cat " + source, check: [path, source] } },
        { call: "write_file", input: { path, content: "42" } },
        { call: "bash", input: { command: "cat " + source, check: [path, source] } },
        { call: "DeliverFile", input: { path, note: "Compared." } },
        { call: "bash", input: { command: "false", check: [path, source] } },
        { call: "DeliverFile", input: { path, note: "Recheck failed." } },
        { call: "write_file", input: { path, content: "43" } },
        { call: "DeliverFile", input: { path, note: "Changed." } },
      ];
      return replies[round] ?? { say: "Last edit unchecked." };
    },
  });
  try {
    const task = new TaskStore(tasks.path).list()[0]!;
    assert.deepEqual(task.comparisons?.map(row => row.status), ["different", "different", "equal", "failed"]);
    assert.equal(task.deliverables?.length, 3);
    assert.equal(task.deliverables![0]!.comparisons?.[0]?.status, "equal");
    assert.equal(task.deliverables![1]!.comparisons?.[0]?.status, "failed");
    assert.equal(task.deliverables![2]!.comparisons, undefined);
    assert.equal(task.status, "blocked");
    assert.equal(task.delivery?.action, "handoff");
  } finally { result.cleanup(); }
});

test("a failed reader cannot silently finish a file request with a text-only answer", async () => {
  const tasks = new TaskStore(null);
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: ["Give me a downloadable file."],
    reviewWork: async () => undefined,
    script: () => ({ say: "You have the report." }),
  });
  try {
    const task = tasks.list()[0]!;
    assert.equal(task.status, "blocked");
    assert.equal(task.history.at(-1)?.delivery?.action, "handoff");
  } finally { result.cleanup(); }
});

test("a recovery reinterprets only started requests whose constraints were not recorded", async () => {
  const { ReadDelegation } = await import("./work-brief.ts");
  const tasks = new TaskStore(join(tempDir("recover-brief-"), "tasks.jsonl"));
  const task = tasks.create({ title: "Analysis", requester: "web", assigneeId: "a", workRoot: {
    state: { id: "w1", owner: "a", conversation: "main", generation: 1, epoch: 0, status: "running", messages: ["r"], peers: [], awaiting: [] },
    requests: [
      { id: "r", hash: "h", relation: "new", state: "started", pendingBrief: "Keep local" },
      { id: "next", hash: "h2", relation: "continue", state: "queued", pendingBrief: "Later" },
    ],
  } })!;
  const reloaded = new TaskStore(tasks.path);
  const reader = new ReadDelegation();
  const signal = new AbortController().signal;
  reader.add([{ id: "receipt", fromId: "user", fromName: "job", text: "Host result", priority: false, receivedAt: "", admissionKind: "host" }]);
  const gate = await reader.beforeTools(reloaded, task.id, async (_, text) => {
    assert.equal(text, '["Keep local"]');
    return undefined;
  }, signal);
  assert.ok(gate?.("bash", {}));
  assert.equal(reader.declare(reloaded, reloaded.get(task.id)!, JSON.stringify({
    offline: true, signOff: false, fileDelivery: false, independent: false, adviceOnly: false,
  })), true);
  assert.equal(gate?.("bash", {}), undefined, "later actions in the same batch now use the recorded policy");
  const restored = new TaskStore(tasks.path).get(task.id)!;
  assert.equal(restored.offline, true);
  assert.equal(restored.workRoot!.requests![0]!.pendingBrief, undefined);
  assert.equal(restored.workRoot!.requests![1]!.pendingBrief, "Later");
});

test("creating a task respects the chosen parent's scope and preserves the source of default levels", async () => {
  const tasks = new TaskStore(null);
  const parent = tasks.create({ title: "Plan only", level: 2, requester: "web" })!;
  const replies: ScriptedReply[] = [
    { call: "Tasks", input: { action: "create", title: "Wider", parent: parent.id, level: 4 } },
    { call: "Tasks", input: { action: "create", title: "Inherited", parent: parent.id } },
    { call: "Tasks", input: { action: "create", title: "Ordinary", parent: "none" } },
  ];
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: ["Plan the work."],
    script: () => replies.shift() ?? { say: "Plan prepared." },
  });
  try {
    const byTitle = (title: string) => tasks.list().find(task => task.title === title);
    assert.equal(byTitle("Wider"), undefined);
    assert.equal(byTitle("Inherited")?.level, 2);
    assert.equal(byTitle("Ordinary")?.levelBy, "rule");
  } finally { result.cleanup(); }
});

test("offline tasks can report progress and register downloads without sending attachments", async () => {
  const { offlineRefusal } = await import("./offline-task.ts");
  const tasks = new TaskStore(null);
  const task = tasks.create({ title: "Private analysis", offline: true, requester: "web" })!;
  const context = { tasks, taskBinding: { taskId: task.id, role: "executor" as const } };
  assert.equal(offlineRefusal("Tell", { text: "Checking." }, context), undefined);
  assert.equal(offlineRefusal("Tell", { text: "Result", files: ["result.csv"] }, context)?.outcome, "refused");
  assert.equal(offlineRefusal("DeliverFile", { path: "result.csv" }, context), undefined);
});

test("a missing comparison can be repaired without human review or a second reader (INV-3020)", async () => {
  const tasks = new TaskStore(join(tempDir("repair-"), "tasks.jsonl"));
  const path = "/home/box/work/result.csv", source = "/home/box/work/source.csv";
  let reads = 0;
  const steps: ScriptedReply[] = [
    { call: "write_file", input: { path: source, content: "42" } },
    { call: "write_file", input: { path, content: "42" } },
    { call: "DeliverFile", input: { path, note: "First copy" } },
    { say: "Done." },
    { call: "bash", input: { command: "cat " + source, check: [path, source] } },
  ];
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: ["[independent-check]\nCompare with source."],
    reviewWork: async () => {
      reads++;
      return JSON.stringify({ offline: false, fileDelivery: false, independent: false, adviceOnly: false, signOff: false });
    },
    script: ({ round }) => steps[round] ?? { say: "Compared the two files." },
  });
  try {
    const task = new TaskStore(tasks.path).list()[0]!;
    assert.equal(task.status, "done");
    assert.equal(task.history.at(-1)?.closed, "delivery");
    assert.equal(task.deliverables?.length, 1);
    assert.equal(taskBoardRecord(task).comparison, "equal");
    assert.equal(taskBoardRecord(task).deliverables?.[0]?.comparisons?.[0]?.status, "equal");
    assert.equal(reads, 1);
    assert.equal(result.score.rounds, 6);
  } finally { result.cleanup(); }
});

test("a failed, divergent or stale comparison prevents submission, keeps the file and retries only on progress", async () => {
  for (const variant of ["failed", "different", "changed"]) {
    const tasks = new TaskStore(join(tempDir("unresolved-"), "tasks.jsonl"));
    const path = "/home/box/work/result.csv", source = "/home/box/work/source.csv";
    const steps: ScriptedReply[] = [
      { call: "write_file", input: { path: source, content: "42" } },
      { call: "write_file", input: { path, content: variant === "different" ? "41" : "42" } },
      { call: "bash", input: { command: variant === "failed" ? "false" : "cat " + source, check: [path, source] } },
    ];
    if (variant === "changed") steps.push({ call: "write_file", input: { path: source, content: "43" } });
    steps.push({ call: "DeliverFile", input: { path, note: "Checked" } });
    const result = await runEpisode({
      tasks, team: [{ name: "Nova" }], says: ["[independent-check]\n[file-delivery]\nCompare the result."],
      script: ({ round }) => steps[round] ?? (round === steps.length
        ? { call: "Tasks", input: { action: "submit", id: tasks.list()[0]!.id, note: "Verified." } }
        : { say: "Everything is correct." }),
    });
    try {
      const task = new TaskStore(tasks.path).list()[0]!;
      assert.equal(taskBoardRecord(task).comparison, variant);
      const replies = result.registry.readTranscript(result.registry.resolve("Nova").id) as { text?: string }[];
      assert.match(replies.findLast(row => row.text)?.text ?? "", /Everything is correct\.[\s\S]*requested check remains incomplete/);
      assert.equal(task.status, "blocked");
      assert.equal(task.deliverables?.length, 1);
      assert.equal(task.delivery?.action, "handoff");
      assert.equal(result.score.rounds, steps.length + 3);
    } finally { result.cleanup(); }
  }
});

test("a missing download preserves the streamed progress and the question in the reply (INV-3023)", async () => {
  const tasks = new TaskStore(null);
  const deltas: string[] = [];
  let live = "", opening = "";
  const question = "I found the invoice list. Can you upload the missing tax table?";
  const result = await runEpisode({
    tasks, team: [{ name: "Nova" }], says: ["[file-delivery]\nGive me the tax report."],
    streamText: true, onEvent: event => {
      if (event.type === "text") { deltas.push(event.delta); live += event.delta; }
      if (event.type === "interim") { opening = event.text; live = ""; }
      if (event.type === "retrying" && event.discardPartial) live = "";
    },
    script: ({ round }) => round === 0
      ? { call: "list_dir", input: { path: "/home/box/work" }, saying: "Checking the source files." }
      : { say: question },
  });
  try {
    const entries = result.registry.readTranscript(result.registry.resolve("Nova").id) as { role: string; text?: string }[];
    const answer = entries.findLast(row => row.role === "assistant" && row.text)?.text ?? "";
    assert.equal(opening, "Checking the source files.");
    assert.equal(live, answer);
    assert.equal(live.split(question).length, 2);
    assert.ok(answer.startsWith(question), answer);
    assert.match(answer, /No download has been registered/);
    assert.match(deltas.join(""), /Checking the source files/);
    assert.equal(deltas.join("").split("No download has been registered").length, 2);
    assert.equal(tasks.list()[0]?.status, "blocked");
  } finally { result.cleanup(); }
});

test("a refused action does not silence the explanation that follows (INV-3023)", async () => {
  const deltas: string[] = [];
  const body = "Please provide a local copy of the data.";
  const result = await runEpisode({
    tasks: new TaskStore(null), team: [{ name: "Nova" }], says: ["[offline]\nRead the data."],
    streamText: true, onEvent: event => { if (event.type === "text") deltas.push(event.delta); },
    script: ({ round }) => round === 0 ? { call: "WebFetch", input: { url: "https://example.invalid" } } : { say: body },
  });
  try {
    assert.ok(result.score.refusals.length > 0);
    assert.equal(deltas.join(""), body);
  } finally { result.cleanup(); }
});

test("a constraint field cannot silently overwrite an earlier value, including a JSON escape alias", async () => {
  const { parseBrief } = await import("./work-brief.ts");
  const fields = { offline: true, adviceOnly: true, signOff: true, independent: true, fileDelivery: true };
  assert.ok(parseBrief(JSON.stringify(fields), ["req"]));
  for (const key of Object.keys(fields)) {
    const prefix = JSON.stringify(fields).slice(0, -1);
    for (const alias of [key, "\\u" + key.charCodeAt(0).toString(16).padStart(4, "0") + key.slice(1)]) {
      assert.equal(parseBrief(prefix + ',"' + alias + '":false}', ["req"]), undefined);
    }
  }
});

test("a prior download never masks a missing revision, even if the old check is pending", async () => {
  const { deliveryGap, ReadDelegation } = await import("./work-brief.ts");
  const board = new TaskStore(null);
  const base = board.create({ title: "Revision", requester: "web", assigneeId: "a" })!;
  for (const explicit of [[], ["file-delivery"]]) {
    const reader = new ReadDelegation();
    const task = { ...base, brief: { requests: ["r"], explicit, offline: false, adviceOnly: false,
      fileDelivery: true, independent: true, signOff: false, previousFile: "old" },
      deliverables: [{ id: "old", path: "/old", sha256: "old" }] } as Task;
    const gap = deliveryGap(task, true);
    assert.equal(gap?.kind, "file");
    assert.equal(gap?.explicit, !!explicit.length);
    assert.doesNotMatch(reader.incomplete(false, gap, board, base.id, "a", "turn", false)!, /available/);
    task.deliverables![0]!.id = "fresh";
    const comparison = deliveryGap(task, true);
    assert.equal(comparison?.kind, "comparison");
    assert.equal(reader.retry(comparison, task), true);
    assert.equal(reader.retry(comparison, task), false);
  }
});
