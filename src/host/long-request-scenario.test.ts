import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A request that does not fit in one turn's budget is carried by the host (INV-1823).
 *
 * Before this, the long-run work only reached somebody who knew to type `/goal` in a private chat:
 * the same request typed into the app got sixty model calls and "tell me to continue". These episodes
 * are that person's: they say what they want, once, and never say "continue".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentBus } from "../agents/bus.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { continueAcrossBudget } from "./long-request.ts";
import { GoalLoop } from "./goal-loop.ts";
import { runEpisode } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** The real loop on the episode's bus, its delays shortened: they are for people, not for a test. */
function loop(told: string[]) {
  return ({ bus, registry, tasks, files }: { bus: AgentBus; registry: AgentRegistry; tasks: TaskStore | undefined; files: Map<string, string> }) =>
    new GoalLoop({
      tasks: tasks!,
      modelRecoveryRoot: registry.root,
      agentName: id => registry.tryGet(id)?.profile.name,
      bus,
      manifest: async () => new Map([...files.entries()].map(([path, content]) => [path, `h:${content.length}`])),
      busy: () => [],
      wakeGate: () => ({ allowed: true }),
      durableState: (agentId, conversation) => registry.readDurableState(agentId, conversation),
      notify: async (_task, text) => { told.push(text); },
      log: () => {},
      schedule: (fn, ms) => { const timer = setTimeout(fn, Math.min(ms, 10)); return { cancel: () => clearTimeout(timer) }; },
    });
}

async function settled(predicate: () => boolean, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > until) throw new Error("did not settle in time");
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

const parts = (files: Map<string, string>): number => [...files.keys()].filter(path => /part-\d+\.txt$/.test(path)).length;

test("a plain request that needs 245 tool calls finishes without /goal and without the person saying continue", { timeout: 20_000 }, async () => {
  const dir = tempDir("long-request-");
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  const told: string[] = [];
  let writes = 0;
  const result = await runEpisode({
    turnBudget: { calls: 60, repeats: 3 },
    team: [{ name: "Nova", tools: ["write_file"] }], says: [], tasks, goalLoop: loop(told), maxRounds: 400,
    script: ({ offered }) => {
      // The summariser and the handoff writer ask the same model, without tools: answer them in kind.
      if (!offered.includes("write_file")) return { say: "**Threads**\n- finish all 245 artifacts\n**State**\n- continue with the remaining artifacts" };
      if (writes >= 245) return { say: "All 245 artifacts are written." };
      writes++;
      return { call: "write_file", input: { path: `/home/box/work/part-${writes}.txt`, content: `artifact ${writes}` } };
    },
    drive: async ({ bus, frontId, files }) => {
      bus.sendFromUser(frontId, "Write all 245 artifacts, one file each.", fixtureAdmission());
      await bus.wake(frontId);
      const task = () => tasks.list().find(row => row.title.startsWith("Write all 245"));
      await settled(() => task()?.status === "done" || task()?.pursuit?.status === "paused", 15_000);
      assert.equal(parts(files), 245, "every artifact was written");
      const done = task()!;
      assert.equal(done.status, "done", "and the request closed like any answered request");
      assert.equal(done.pursuit?.completion, "answer");
      assert.ok(done.pursuit!.spent.continuations >= 4, "it crossed several turn budgets on the host's own continuation");
      assert.equal(told.length, 0, "nobody was told it had stopped");
    },
  });
  try {
    const said = result.score.said.map(row => row.text);
    assert.ok(said.some(text => text.includes("All 245 artifacts are written.")), "the answer reached the person, not only the record");
    assert.ok(!said.some(text => /tell me to continue|让我继续/.test(text)), "no slice handed the work back");
  } finally {
    result.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a continuation whose turn cannot open is tried again by itself, and the request still finishes (INV-2836)", { timeout: 20_000 }, async () => {
  const dir = tempDir("long-request-opening-");
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  const told: string[] = [];
  let writes = 0, refused = 0;
  const result = await runEpisode({
    turnBudget: { calls: 60, repeats: 3 },
    team: [{ name: "Nova", tools: ["write_file"] }], says: [], tasks, goalLoop: loop(told), maxRounds: 400,
    // The first continuation is let in and then fails before its turn proper begins, as when the box cannot be reached for its skills.
    turnOpening: async (_agentId, inbound) => {
      if (inbound.some(message => message.goal !== undefined) && refused < 1) { refused++; throw new Error("box unreachable"); }
    },
    script: ({ offered }) => {
      if (!offered.includes("write_file")) return { say: "**Threads**\n- finish all 90 artifacts\n**State**\n- continue with the remaining artifacts" };
      if (writes >= 90) return { say: "All 90 artifacts are written." };
      writes++;
      return { call: "write_file", input: { path: `/home/box/work/part-${writes}.txt`, content: `artifact ${writes}` } };
    },
    drive: async ({ bus, frontId, files }) => {
      bus.sendFromUser(frontId, "Write all 90 artifacts, one file each.", fixtureAdmission());
      await bus.wake(frontId);
      const task = () => tasks.list().find(row => row.title.startsWith("Write all 90"));
      await settled(() => task()?.status === "done" || task()?.pursuit?.status === "paused", 15_000);
      assert.equal(refused, 1, "one continuation failed to open");
      assert.equal(task()!.status, "done", `the next one ran without anybody restarting anything: ${JSON.stringify(task()!.history.map(row => row.note))}`);
      assert.equal(parts(files), 90);
      assert.ok(task()!.history.some(row => /continuation turn failed; retry 1 of/.test(row.note ?? "")), "and the failure is on the card as a failed continuation");
      assert.equal(told.length, 1);
      assert.match(told[0]!, /30 秒后重试/);
    },
  });
  try {
    assert.ok(result.score.said.map(row => row.text).some(text => text.includes("All 90 artifacts are written.")));
  } finally {
    result.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a request that stops making progress is not continued for ever, and its ceiling is the configured one", { timeout: 20_000 }, async () => {
  const dir = tempDir("long-request-ceiling-");
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  const told: string[] = [];
  let writes = 0;
  const result = await runEpisode({
    turnBudget: { calls: 60, repeats: 3 },
    team: [{ name: "Nova", tools: ["write_file"] }], says: [], tasks, goalLoop: loop(told), maxRounds: 400,
    longWork: { continuations: 2 },
    script: ({ offered, messages }) => {
      // The ceiling's last round forbids tools by tool_choice, which a provider enforces and a script must honour.
      const last = messages.at(-1);
      const lastRound = last?.role === "user" && typeof last.content === "string" && last.content.startsWith("[last round]");
      if (lastRound || !offered.includes("write_file")) return { say: "Stopped at the ceiling: 180 of an unbounded list written." };
      writes++;
      return { call: "write_file", input: { path: `/home/box/work/part-${writes}.txt`, content: `artifact ${writes}` } };
    },
    drive: async ({ bus, frontId, files }) => {
      bus.sendFromUser(frontId, "Keep writing artifacts until I say stop.", fixtureAdmission());
      await bus.wake(frontId);
      const task = () => tasks.list().find(row => row.title.startsWith("Keep writing"));
      await settled(() => task()?.pursuit?.status === "paused", 15_000);
      assert.equal(task()!.pursuit!.pausedReason, "continuations");
      assert.equal(task()!.pursuit!.limits.continuations, 2, "the ceiling is the operator's setting");
      assert.equal(task()!.status, "blocked", "and the request waits for the person, visibly");
      await bus.idle();
      assert.ok(parts(files) <= 60 * 3, `the first slice and two continuations at most, wrote ${parts(files)}: ${JSON.stringify(task()!.history.map(row => row.note))}`);
    },
  });
  try {
    assert.equal(told.length, 1, "the person is told once where it stopped");
  } finally {
    result.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one rough choice sets how far a request is carried, and at each doubling the agent is handed the account to judge for itself (INV-1844)", async () => {
  const { longRequestLimits } = await import("./long-request.ts");
  const { continuationNotice, newPursuit, stockTakeDue } = await import("./goal-mode.ts");
  assert.deepEqual(["lean", "standard", "open", undefined].map(level => longRequestLimits(undefined, level).continuations), [8, 30, 120, 30]);
  assert.equal(longRequestLimits({ continuations: 5, activeHours: 2 }, "open").continuations, 5, "numbers somebody wrote themselves win over the level");
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 16].filter(stockTakeDue), [2, 4, 8, 16], "looked at often while it is cheap to change course, rarely once it has proved itself");
  const pursuit = { ...newPursuit({ objective: "Cite 2,000 documents", workId: "w", completion: "answer", limits: longRequestLimits() }), spent: { continuations: 4, idleStreak: 0, rejections: 0, activeMs: 50 * 60_000, cost: 0 } };
  const at = (seq: number) => continuationNotice({ id: "t1", pursuit } as never, seq);
  assert.match(at(4), /Stock-take\. This request has now taken 4 slices and about 50 minutes[\s\S]*decide yourself — do not ask them/, "the account, and whose decision it is");
  assert.doesNotMatch(at(5), /Stock-take/, "and not at every slice");
});

test("a request that only talked at the budget line, or a card somebody made by hand, keeps the hand-back", async () => {
  const { continueAcrossBudget, longRequestLimits } = await import("./long-request.ts");
  const tasks = new TaskStore(null);
  const byHand = tasks.create({ title: "A card made by hand", requester: "person", assigneeId: "a1", conversation: "main" })!;
  const limits = longRequestLimits();
  assert.equal(continueAcrossBudget(tasks, { taskId: byHand.id, workId: "w", agentId: "a1", conversation: "main", worked: true, origin: "person" }, limits), false);
  assert.equal(continueAcrossBudget(tasks, { taskId: undefined, workId: "w", agentId: "a1", conversation: "main", worked: true, origin: "person" }, limits), false);
  assert.equal(tasks.get(byHand.id)!.pursuit, undefined);
});

test("a submission on the last model call is reported as delivered, not unfinished (INV-3027)", { timeout: 20_000 }, async () => {
  const tasks = new TaskStore(join(tempDir("last-call-"), "tasks.jsonl"));
  let calls = 0;
  const result = await runEpisode({
    turnBudget: { calls: 60, repeats: 3 },
    team: [{ name: "Nova", tools: ["write_file", "Tasks"] }], says: [], tasks, goalLoop: loop([]), maxRounds: 140,
    script: ({ offered }) => {
      if (!offered.includes("write_file")) return { say: "Finish the report." };
      if (++calls === 120) return { call: "Tasks", input: { action: "submit", id: tasks.list()[0]!.id, note: "Report ready." } };
      return { call: "write_file", input: { path: `/home/box/work/part-${calls}.txt`, content: `section ${calls}` } };
    },
    drive: async ({ bus, frontId, goalLoop }) => {
      bus.sendFromUser(frontId, "Prepare the report and submit it.", fixtureAdmission());
      await bus.wake(frontId);
      for (;;) {
        await bus.idle();
        const wake = goalLoop?.scheduledWake();
        if (!wake) break;
        await wake;
      }
    },
  });
  try {
    const task = tasks.list()[0]!;
    assert.equal(calls, 120);
    assert.equal(task.delivery?.action, "submit");
    assert.equal(task.workRoot?.state.status, "answered");
    const transcript = result.registry.readTranscript(result.registry.resolve("Nova").id) as { text?: string }[];
    assert.match(transcript.findLast(row => row.text)?.text ?? "", /submitted/i);
  } finally { result.cleanup(); }
});

test("an explicit continuation uses the same bounded request across early returns, independently of prose", async () => {
  for (const end of ["budget", "stop", "resume", "done", "slice"] as const) {
    const tasks = new TaskStore(join(tempDir("requested-slices-"), "tasks.jsonl"));
    const returns = end === "stop" || end === "resume";
    let updates = 0, replies = 0;
    const episode = await runEpisode({
      team: [{ name: "Nova", tools: ["SetTodos"] }], says: [], tasks, goalLoop: loop([]),
      turnBudget: end === "slice" ? { calls: 2, repeats: 3 } : undefined,
      longWork: { continuations: end === "budget" ? 0 : 3 },
      script: () => {
        if (end === "slice" ? updates === 3 : updates > replies) {
          replies++;
          return { say: replies === 1 ? "Finished." : "我稍后再查。" };
        }
        updates++;
        const next = updates < (returns ? 2 : 3) ? "continue" : "stop";
        return { call: "SetTodos", input: { next, todos: [{ text: "step " + updates, status: updates < 3 ? "doing" : "done" }] } };
      },
      drive: async ({ say, bus }) => {
        await say("Check the files in stages.");
        if (end !== "budget") await settled(() => tasks.list()[0]?.pursuit?.status === (returns ? "paused" : "complete"), 4000);
        if (returns) {
          await bus.idle();
          assert.equal(tasks.list()[0]?.pursuit?.pausedReason, "needs_person");
          assert.equal(tasks.list()[0]?.workRoot?.state.wait, "handoff");
          if (end === "resume") await say("Finish the last step.", "continue");
        }
        await bus.idle();
      },
    });
    try {
      const [task] = tasks.list();
      assert.equal(tasks.list().length, 1);
      assert.equal(replies, { budget: 1, stop: 2, resume: 3, done: 3, slice: 1 }[end]);
      assert.equal(task!.workRoot!.state.status, end === "done" || end === "resume" || end === "slice" ? "answered" : "waiting");
      if (end !== "budget") {
        assert.equal(task!.pursuit?.workId, task!.workRoot!.state.id);
        assert.equal(task!.pursuit?.spent.continuations, end === "resume" || end === "slice" ? 1 : replies - 1);
        assert.equal(task!.pursuit?.status, end === "stop" ? "paused" : "complete");
      } else assert.equal(task!.pursuit, undefined);
      if (end === "budget" || end === "stop") {
        assert.notEqual(task!.status, "done");
        assert.equal(task!.workRoot!.state.wait, "handoff");
      }
    } finally { episode.cleanup(); }
  }
});

test("initial and resumed requests honour the same alert-only policy for count and time", () => {
  for (const requested of [false, true]) {
    const tasks = new TaskStore(null);
    const state = { id: "w", taskId: "t1", owner: "a", conversation: "main", epoch: 1, generation: 1,
      status: "running" as const, messages: ["m"], peers: [], awaiting: [] };
    const task = tasks.create({ title: "request", assigneeId: "a", requester: "person", conversation: "main", workRoot: { automatic: true, state } })!;
    const slice = { taskId: task.id, workId: "w", agentId: "a", conversation: "main", worked: !requested, requested, origin: "person" as const };
    const seen: string[] = [];
    const admit = (alerts: boolean, continuations = 0) => continueAcrossBudget(tasks, slice, { continuations, activeMs: 100 }, alerts ? (_, limit) => !!seen.push(limit) : undefined);
    assert.equal(admit(false), false);
    assert.equal(admit(true), false);
    assert.equal(admit(true, 1), true);
    tasks.setPursuit(task.id, p => ({ ...p, status: "complete", spent: { ...p.spent, continuations: 1, activeMs: 105 } }), "answered");
    assert.equal(admit(false), false);
    assert.equal(admit(true), false);
    assert.equal(admit(false, 1), false);
    assert.equal(admit(true, 1), true);
    assert.deepEqual(seen, ["continuations", "deadline"]);
    assert.equal(tasks.get(task.id)?.pursuit?.spent.activeMs, 105);
  }
});
