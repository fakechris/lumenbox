/** One turn that delivers a task, with events let in at a chosen point of it: the harness of the delivery timing tests (INV-3282). */
import { join } from "node:path";
import { fixtureAdmission } from "../../testing/admission.ts";
import { tempDir } from "../../testing/temp-dir.ts";
import { DOCKER_WORK } from "../box-paths.ts";
import { replyForMessage } from "../reply.ts";
import { runEpisode, type ScriptedReply } from "../scenario.ts";
import { TaskStore } from "../tasks.ts";

export const LATE = `${DOCKER_WORK}/after.txt`, FINAL = "The report is ready.";
export type Point = "before-submit" | "after-submit" | "closing";
/** `cancel` is the work-control cancel (the root revoked on disk, then its execution interrupted); `withdraw` a person's stop of the mandate. */
export type Event = "accept" | "done" | "send-back" | "sweep" | "stop" | "drop" | "reassign" | "cancel" | "withdraw";

/** One turn: a file, a submission, one more call, a closing reply. `event` happens once, as the model call at `point` is in flight. */
export async function turn(point: Point, event: Event | Event[], options: { signOff?: boolean } = {}) {
  const tasks = new TaskStore(join(tempDir("delivery-timing-"), "tasks.jsonl"));
  const steps: ScriptedReply[] = [
    { call: "write_file", input: { path: `${DOCKER_WORK}/report.md`, content: "# Report" } },
    { call: "Tasks", input: { action: "submit", id: "t1", note: "Written." } },
    { call: "write_file", input: { path: LATE, content: "one more note" }, saying: "One more note." },
    { say: FINAL },
  ];
  const at = { "before-submit": 1, "after-submit": 2, closing: 3 }[point];
  let calls = 0, happened = "";
  const outcomes: string[] = [];
  const ends: string[] = [];
  let one: (event: Event) => string = () => "";
  const inject = () => { for (const each of [event].flat()) outcomes.push(one(each)); return outcomes.at(-1)!; };
  const episode = await runEpisode({
    team: [{ name: "Ada" }, { name: "Bob" }], says: [], tasks,
    onBusEvent: found => { if (found.type === "turn_ended") ends.push(found.outcome.how); },
    script: async () => {
      const step = calls++;
      if (step === at) { await new Promise<void>(resolve => setImmediate(resolve)); happened = inject(); }
      return steps[Math.min(step, steps.length - 1)]!;
    },
    drive: async ({ bus, frontId, sweep, registry }) => {
      one = event => {
        if (event === "reassign") return tasks.update("t1", { assigneeId: registry.resolve("Bob").id }, "p-chris")?.coerced ?? "applied";
        if (event === "accept") return tasks.deliveryCommand("t1", "accept", "p-chris")?.outcome ?? "none";
        if (event === "done") return tasks.update("t1", { status: "done" }, "p-chris")?.coerced ?? "applied";
        if (event === "send-back") return tasks.update("t1", { status: "doing", note: "Add the totals." }, "p-chris")?.coerced ?? "applied";
        if (event === "drop") return tasks.update("t1", { status: "dropped" }, "p-chris")?.coerced ?? "applied";
        if (event === "sweep") { sweep(); sweep(new Date(Date.now() + 30 * 86_400_000)); return "swept"; }
        if (event === "withdraw") return tasks.withdraw("t1", "p-chris", "not needed any more")?.mandate?.withdrawn ? "applied" : "none";
        if (event === "cancel") {
          // What WorkControl.cancel does with the root, without its preview token: revoke on disk, then interrupt.
          const root = tasks.get("t1")!.workRoot?.state, work = root && bus.workAttention!.byId(root.id);
          if (!work || bus.workAttention!.cancelled(work.id)) return "none";
          bus.workAttention!.cancel(work, "p-chris", "not needed any more"); bus.interruptWork(work.id);
          return "applied";
        }
        const running = bus.flight.runningIn(frontId, "main");
        return running ? String(bus.flight.stopTurn(frontId, "main", running.turnId, running.executionId)) : "none";
      };
      tasks.create({ title: "Write the report", requester: "p-chris", conversation: "main", assigneeId: frontId, ...(options.signOff ? { signOff: true } : {}) });
      tasks.update("t1", { status: "doing" }, frontId);
      bus.sendFromUser(frontId, "Please write the report.", fixtureAdmission({ conversation: "main", messageId: "ask", principalId: "p-chris", taskBinding: { taskId: "t1", role: "executor" } }));
      await bus.wake(frontId); await bus.idle();
      await new Promise<void>(resolve => setImmediate(resolve));
    },
  });
  const transcript = episode.registry.readTranscript(episode.registry.resolve("Ada").id, "main");
  const root = tasks.get("t1")!.workRoot;
  const seen = { happened, outcomes, ends, root: root ? `${root.state.status}${root.cancellation ? ":cancelled" : ""}` : "none", status: tasks.get("t1")!.status, closed: tasks.get("t1")!.history.at(-1)?.closed, reply: replyForMessage(transcript, "ask"), late: episode.files.has(LATE) };
  episode.cleanup();
  return seen;
}
