/**
 * A task that ends in a file, on the real stack (INV-1663): the scripted agent takes the task,
 * writes the report, marks it with DeliverFile and submits it, which ends it on delivery. The task's card lists the
 * file, and the download route serves the bytes it was delivered with — after the box has moved on.
 */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { deliverableRoute } from "../web/deliverable-routes.ts";
import { DELIVERABLES_JS as DELIVERABLES_JS_TEMPLATE } from "../web/deliverables-ui.ts";
import { localizeScript } from "../web/page-locale.ts";
import { fixtureAdmission } from "../testing/admission.ts";
import { conversationIdFor } from "../agents/registry.ts";
import { chatFilesRoot } from "./prompt.ts";
const DELIVERABLES_JS = localizeScript(DELIVERABLES_JS_TEMPLATE, "en");
import { replyForMessage } from "./reply.ts";
import { runEpisode, type Script, type ScriptedReply } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const REPORT = "# Q3 summary\n\nRevenue grew 12%; churn fell to 3%.\n";
const PATH = "/home/box/work/reports/q3-summary.md";

for (const outcome of ["text", "tool", "error", "channel", "url"] as const) {
  test(`a task ends while its reply is in flight: ${outcome}`, async () => {
    const tasks = new TaskStore(join(tempDir("agentbox-deliver-race-"), "tasks.jsonl"));
    const summary = "Revenue grew 12%; churn fell to 3%.";
    const final = "The Q3 report is ready.";
    const latePath = "/home/box/work/late-write.txt";
    const evidencePath = "/home/box/work/internal-notes.md";
    const resultUrl = "https://example.com/reports/q3";
    const conversation = outcome === "channel" ? conversationIdFor("feishu:oc_report") : "main";
    const steps: ScriptedReply[] = outcome === "url" ? [] : [
      { call: "write_file", input: { path: PATH, content: REPORT } },
      { call: "DeliverFile", input: { path: PATH, note: "Q3 report" } },
    ];
    const submission = outcome === "url" ? { evidence: [resultUrl, evidencePath, "https://", `${resultUrl} ${evidencePath}`] }
      : outcome === "channel" ? { evidence: [evidencePath] } : { note: summary };
    steps.push({ call: "Tasks", input: { action: "submit", id: "t1", ...submission } });
    let calls = 0;
    const episode = await runEpisode({
      team: [{ name: "Ada" }], says: [], tasks, files: { [evidencePath]: "# Internal notes" },
      script: async () => {
        const step = calls++;
        if (step < steps.length) return steps[step];
        assert.equal(step, steps.length, "no model calls after the closing response");
        assert.equal(tasks.get("t1")!.status, "review", "the final request started before auto-close");
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(tasks.get("t1")!.history.at(-1)!.closed, "delivery", "the host auto-closed before the model returned");
        if (outcome === "error" || outcome === "channel" || outcome === "url") throw new Error("Provider disconnected");
        if (outcome === "tool") return { call: "write_file", input: { path: latePath, content: "must not write" }, saying: "I am still working." };
        return { say: final };
      },
      drive: async ({ bus, frontId }) => {
        tasks.create({ title: "Write the Q3 summary", requester: "p-chris", conversation, assigneeId: frontId });
        tasks.update("t1", { status: "doing" }, frontId);
        bus.sendFromUser(frontId, "Please write and deliver the Q3 summary.", fixtureAdmission({
          conversation, messageId: "report-request", principalId: "p-chris", taskBinding: { taskId: "t1", role: "executor" },
        }));
        await bus.wake(frontId);
        await bus.idle();
      },
    });
    try {
      assert.equal(calls, steps.length + 1, "the final model call was in flight");
      assert.equal(episode.files.has(latePath), false, "execution stayed revoked after closure");
      const transcript = episode.registry.readTranscript(episode.registry.resolve("Ada").id, conversation);
      const file = outcome === "channel" ? "q3-summary.md" : "[q3-summary.md](/api/tasks/deliverable?task=t1&id=d1)";
      const receipt = "Delivered — no review needed.\n\n" +
        (outcome === "url" ? resultUrl : (outcome === "channel" ? "Q3 report" : summary) + "\n\n- " + file);
      if (outcome === "channel") {
        assert.equal(episode.files.get(`${chatFilesRoot(conversation, undefined)}/outbox/q3-summary.md`), REPORT,
          "the normal channel outbox has the marked deliverable, without relying on a web link");
      }
      assert.equal(replyForMessage(transcript, "report-request"), outcome === "text" ? final : receipt);
      assert.equal(tasks.get("t1")!.status, "done");
    } finally { episode.cleanup(); }
  });
}

/** One step per tool result seen: take the task, write, deliver, submit, say. */
const script: Script = ({ messages }) => {
  const done = JSON.stringify(messages).split('"tool_result"').length - 1;
  const steps = [
    { call: "Tasks", input: { action: "take", id: "t1" } },
    { call: "write_file", input: { path: PATH, content: REPORT } },
    { call: "DeliverFile", input: { path: PATH, note: "The Q3 summary the task asked for" } },
    { call: "Tasks", input: { action: "submit", id: "t1", note: "Written and delivered.", evidence: [`${PATH} — the summary`] } },
  ];
  return steps[done] ?? { say: "The Q3 summary is written and delivered on t1." };
};

test("an agent delivers the file its task was for; the card lists it and the download is the delivered bytes", async () => {
  const tasks = new TaskStore(join(tempDir("agentbox-deliver-ep-"), "tasks.jsonl"));
  tasks.create({ title: "Write the Q3 summary", requester: "p-chris", conversation: "main" });
  const episode = await runEpisode({ team: [{ name: "Ada" }], says: ["Please do t1, the Q3 summary."], tasks, script });
  try {
    assert.deepEqual(episode.score.refusals, []);
    assert.ok(episode.score.trail.includes("Ada:DeliverFile"), episode.score.trail.join(" "));
    await new Promise(resolve => setImmediate(resolve)); // the settle rule has had its look (INV-1904)
    const task = tasks.get("t1")!;
    assert.deepEqual([task.status, task.history.at(-1)!.closed], ["done", "delivery"], "a file handed over is worth a look, not a sign-off (docs/121 §5)");
    assert.equal(task.deliverables?.length, 1);
    assert.equal(task.deliverables![0]!.name, "q3-summary.md");

    // The box moves on; the delivery does not.
    episode.files.set(PATH, "overwritten by a later turn");

    // The card, as the page renders it.
    const window: { deliverablesHtml?: (task: unknown) => string } = {};
    runInNewContext(DELIVERABLES_JS, { window, esc: (text: string) => String(text).replace(/[&<>"]/g, ch => `&#${ch.charCodeAt(0)};`), encodeURIComponent, Date });
    const card = window.deliverablesHtml!(JSON.parse(JSON.stringify(task)));
    assert.match(card, /Deliverables/);
    assert.match(card, /q3-summary\.md/);
    assert.match(card, /The Q3 summary the task asked for/);
    const href = /href="([^"]+)"/.exec(card)![1]!.replace(/&#38;/g, "&");

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!deliverableRoute(`${req.method} ${url.pathname}`, url, res, { tasks, mayReadTask: () => true, mayReadAgent: () => true, send: (r, status) => { r.writeHead(status); r.end(); } })) { res.writeHead(404); res.end(); }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${href}`);
      assert.equal(response.status, 200);
      assert.equal(Buffer.from(await response.arrayBuffer()).toString("utf8"), REPORT, "byte for byte what was delivered");
    } finally { server.close(); }
  } finally { episode.cleanup(); }
});
