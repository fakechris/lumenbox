/**
 * After a task has ended, what arrives late for it starts nothing under it (INV-3282 acceptance 4, INV-3284): a delegate's
 * report on the old request, a teammate's message still carrying that request, and a background callback bound to the task.
 * Each would have its agent run again under work that is over; none may write, submit or move the card.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { WorkStamp } from "../agents/work-attention.ts";
import { fixtureAdmission } from "../testing/admission.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { DOCKER_WORK } from "./box-paths.ts";
import { runEpisode, type ScriptedReply } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";

useTempDirCleanup();

const LATE = `${DOCKER_WORK}/late.txt`;
type Late = "delegate-report" | "teammate-message" | "background-callback" | "fresh-message";

// The control: a teammate's message that carries no old request does run Ada, so the three above are not passing for want of
// a delivery.
for (const late of ["delegate-report", "teammate-message", "background-callback", "fresh-message"] as const satisfies readonly Late[]) {
  test(late === "fresh-message" ? "after the task ended, a fresh message with no old request still runs its agent" : `after the task ended, a late ${late} starts nothing under it`, async () => {
    const tasks = new TaskStore(join(tempDir("delivery-late-"), "tasks.jsonl"));
    let adaCalls = 0, woken = false, old: WorkStamp | undefined;
    const first: ScriptedReply[] = [{ call: "Tasks", input: { action: "submit", id: "t1", note: "Written." } }, { say: "Done." }];
    const episode = await runEpisode({
      team: [{ name: "Ada" }, { name: "Bob" }], says: [], tasks,
      script: ({ agent }) => {
        if (agent !== "Ada") return { say: "ok" };
        const step = adaCalls++;
        if (step < first.length) return first[step]!;
        // Anything Ada is run for afterwards tries to go on with the old task.
        woken = true;
        return step === first.length ? { call: "write_file", input: { path: LATE, content: "late" } }
          : step === first.length + 1 ? { call: "Tasks", input: { action: "submit", id: "t1", note: "Late result.", evidence: ["late"] } } : { say: "Late." };
      },
      drive: async ({ bus, frontId, registry }) => {
        tasks.create({ title: "Write the report", requester: "p-chris", conversation: "main", assigneeId: frontId });
        tasks.update("t1", { status: "doing" }, frontId);
        bus.sendFromUser(frontId, "Please write the report.", fixtureAdmission({ conversation: "main", messageId: "ask", principalId: "p-chris", taskBinding: { taskId: "t1", role: "executor" } }));
        await bus.wake(frontId); await bus.idle();
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(tasks.get("t1")!.status, "done");
        const root = tasks.get("t1")!.workRoot!.state;
        old = { id: root.id, owner: root.owner, conversation: root.conversation, taskId: "t1", generation: root.generation, epoch: root.epoch } as WorkStamp;
        if (late === "delegate-report") bus.deliverSystem(frontId, "The piece you delegated is done.", "main", old);
        if (late === "teammate-message") bus.send({ fromId: registry.resolve("Bob").id, toId: frontId, text: "Here is the rest for the report.", work: old });
        if (late === "fresh-message") bus.send({ fromId: registry.resolve("Bob").id, toId: frontId, text: "A new question." });
        if (late === "background-callback") bus.deliverSystem(frontId, "The background job for t1 finished.", "main", undefined, undefined, undefined, undefined, { taskBinding: { taskId: "t1", role: "executor" } });
        await bus.wake(frontId); await bus.idle();
        await new Promise<void>(resolve => setImmediate(resolve));
      },
    });
    try {
      const task = tasks.get("t1")!;
      assert.equal(woken, late === "fresh-message", "only the fresh message runs Ada again");
      if (late !== "fresh-message") assert.equal(episode.files.has(LATE), false, "nothing was written under the ended task");
      assert.equal(task.status, "done");
      assert.equal(task.history.some(line => line.note === "Late result."), false, "no late submission");
      assert.ok(old);
    } finally { episode.cleanup(); }
  });
}
