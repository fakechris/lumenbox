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
const DELIVERABLES_JS = localizeScript(DELIVERABLES_JS_TEMPLATE, "en");
import { replyForMessage } from "./reply.ts";
import { runEpisode, type Script, type ScriptedReply } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const REPORT = "# Q3 summary\n\nRevenue grew 12%; churn fell to 3%.\n";
const PATH = "/home/box/work/reports/q3-summary.md";

// A delivery nobody need answer is settled as the turn that delivered it ends (INV-3276), not under it: the turn keeps
// its authority to its end, so its closing reply is an ordinary reply and nothing has to rescue it.
// Every entrance that can end a review is tried while the closing request is in flight: the change on the board (always),
// and, in "sweep", the board's sweep as it runs hourly and at start. One rule answers all of them.
for (const outcome of ["text", "tool", "error", "sweep"] as const) {
  test(`a delivered task is ended when its turn ends, not while its reply is in flight: ${outcome}`, async () => {
    const tasks = new TaskStore(join(tempDir("agentbox-deliver-race-"), "tasks.jsonl"));
    const final = "The Q3 report is ready.";
    const latePath = "/home/box/work/late-write.txt";
    const steps: ScriptedReply[] = [
      { call: "write_file", input: { path: PATH, content: REPORT } },
      { call: "DeliverFile", input: { path: PATH, note: "Q3 report" } },
      { call: "Tasks", input: { action: "submit", id: "t1", note: "Revenue grew 12%; churn fell to 3%." } },
    ];
    let calls = 0, sweep: (now?: Date) => string[] = () => [];
    const during: string[] = [], ends: string[] = [], swept: string[] = [];
    const episode = await runEpisode({
      team: [{ name: "Ada" }], says: [], tasks,
      onBusEvent: event => { if (event.type === "turn_ended") ends.push(`${event.outcome.how}:${tasks.get("t1")!.status}`); },
      script: async () => {
        const step = calls++;
        if (step < steps.length) return steps[step];
        // The request for the closing reply is in flight for several ticks: the task is not ended under it.
        for (let tick = 0; tick < 3; tick++) await new Promise<void>(resolve => setImmediate(resolve));
        if (outcome === "sweep") swept.push(...sweep(), ...sweep(new Date(Date.now() + 30 * 86_400_000)));
        during.push(tasks.get("t1")!.status);
        if (outcome === "error") throw new Error("Provider disconnected");
        if (outcome === "tool" && step === steps.length) return { call: "write_file", input: { path: latePath, content: "a last note" }, saying: "One more file." };
        return { say: final };
      },
      drive: async context => {
        const { bus, frontId } = context; sweep = context.sweep;
        tasks.create({ title: "Write the Q3 summary", requester: "p-chris", conversation: "main", assigneeId: frontId });
        tasks.update("t1", { status: "doing" }, frontId);
        bus.sendFromUser(frontId, "Please write and deliver the Q3 summary.", fixtureAdmission({
          conversation: "main", messageId: "report-request", principalId: "p-chris", taskBinding: { taskId: "t1", role: "executor" },
        }));
        await bus.wake(frontId);
        await bus.idle();
        await new Promise<void>(resolve => setImmediate(resolve));
      },
    });
    try {
      assert.ok(during.length > 0 && during.every(status => status === "doing"), `delivered, and still the agent's work while its turn ran: ${during.join(",")}`);
      const task = tasks.get("t1")!;
      assert.deepEqual([task.status, task.history.at(-1)!.closed], ["done", "delivery"], "and was ended on delivery once the turn was over");
      assert.equal(ends.length, 1, "one turn");
      assert.match(ends[0]!, /:doing$/, "the turn's end is told before the task is ended: the end is what ends it");
      const transcript = episode.registry.readTranscript(episode.registry.resolve("Ada").id, "main");
      if (outcome === "sweep") assert.deepEqual(swept, [], "neither the sweep now nor one a month on ends it under its turn");
      if (outcome === "text" || outcome === "sweep") {
        assert.equal(replyForMessage(transcript, "report-request"), final, "the closing reply is the model's own, once");
        assert.match(ends[0]!, /^completed:/);
      }
      // Still its turn, so still its work: a call made before the turn ends runs like any other.
      if (outcome === "tool") { assert.equal(episode.files.get(latePath), "a last note"); assert.equal(replyForMessage(transcript, "report-request"), final); }
      // The model failing ends the turn as a failed turn ends; what was delivered is delivered, and the task ends all the same.
      if (outcome === "error") assert.doesNotMatch(ends[0]!, /^completed:/);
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
