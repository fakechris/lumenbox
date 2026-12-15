import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentRegistry } from "../agents/registry.ts";
import { WorkAttention, type CurrentWork } from "../agents/work-attention.ts";
import { ModelRetries } from "./model-retries.ts";
import { TaskStore } from "./tasks.ts";
import { pursuitBlockers, goalCommand, newPursuit, type GoalMarker } from "./goal-mode.ts";
import { ANTI_SPIN_LIMIT, CONTINUATION_DELAY_MS, GoalLoop, runGoalTurn, HELD_NOTICE_MS, HELD_RECHECK_MAX_MS, HELD_RECHECK_MS, MAX_CONTINUATION_RETRIES, RETRY_BACKOFF_MS, STALL_LIMIT, isWorkingTool, type GoalLoopDeps } from "./goal-loop.ts";
import { notifyGoal } from "./goal-loop.ts";
import { Vault } from "./vault.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/**
 * A harness around the loop: a fake bus that records wakes, a clock that only moves when the
 * test moves it, timers that fire when the test says so, and a chat that keeps what it was told.
 */
function harness(over: Partial<GoalLoopDeps> = {}, workAttention?: WorkAttention) {
  const dir = tempDir("agentbox-goal-loop-");
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  let nowMs = Date.parse("2026-09-27T09:00:00Z");
  const timers: { fn: () => void; at: number; ms: number; cancelled: boolean }[] = [];
  const wakes: { agentId: string; text: string; goal?: GoalMarker; principalId?: string }[] = [];
  const told: string[] = [];
  const busy: string[] = [];
  let active = false;
  let queued = 0;
  const deps: GoalLoopDeps = {
    tasks,
    agentName: () => "Nova",
    bus: {
      isActive: () => active,
      queuedCount: () => queued,
      sendFromUser: (agentId, text, options) => { wakes.push({ agentId, text, goal: options.goal, principalId: options.principalId }); return 1; },
      wake: async () => {},
      get workAttention() { return workAttention; },
    },
    busy: () => busy,
    wakeGate: () => ({ allowed: true }),
    durableState: () => ({ plan: "p", todos: [] }),
    notify: async (_task, text) => { told.push(text); },
    log: () => {},
    now: () => new Date(nowMs),
    schedule: (fn, ms) => { const entry = { fn, at: nowMs + ms, ms, cancelled: false }; timers.push(entry); return { cancel: () => { entry.cancelled = true; } }; },
    ...over,
  };
  const loop = new GoalLoop(deps);
  // Wired the way the orchestrator wires it: every write to the board, the loop's own included, comes back as a fact (INV-2835).
  tasks.onChange(changed => { loop.onTaskChanged(changed); });
  const fire = () => { const due = timers.splice(0).filter(t => !t.cancelled); for (const t of due) t.fn(); return due.length; };
  const task = tasks.create({ title: "quarterly", requester: "principal-user", assigneeId: "nova", conversation: "feishu-private", pursuit: newPursuit({ objective: "quarterly report", workId: "w-1", chatKey: "feishu:private" }) })!;
  return {
    tasks, loop, wakes, told, timers, fire, task,
    attachFocus: (focus: WorkAttention) => { workAttention = focus; },
    /** Continuations waiting out their delay — not the looks a held one has arranged. */
    armed: () => timers.filter(t => !t.cancelled && t.ms === CONTINUATION_DELAY_MS).length,
    /** The delays of the looks a held continuation has arranged. */
    looks: () => timers.filter(t => !t.cancelled && t.ms !== CONTINUATION_DELAY_MS).map(t => t.ms),
    tick: (ms: number) => { nowMs += ms; },
    setBusy: (value: boolean) => { active = value; },
    setQueued: (value: number) => { queued = value; },
    setBlocked: (...reasons: string[]) => { busy.length = 0; busy.push(...reasons); },
    pursuit: () => tasks.get(task.id)!.pursuit!,
    /** The host stops and starts: the old loop's timers die with its process, and a new loop over the same board looks at every goal again. */
    restart: () => { timers.splice(0); const next = new GoalLoop(deps); tasks.onChange(changed => { next.onTaskChanged(changed); }); next.rearm(); return next; },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("a Goal notice masks a held value in the transcript, live event and external chat", async () => {
  const h = harness();
  try {
    const secret = "fake-held-value-697903", reports: string[] = [];
    const dir = tempDir("goal-vault-");
    const vault = new Vault(join(dir, "vault.json"), join(dir, "audit.jsonl"));
    vault.setSecret({ id: "TEST_SECRET", value: secret, description: "", grants: [] });
    const registry = {
      tryGet: () => ({ id: "nova", profile: { name: "Nova" } }),
      appendTranscript: (_agent: string, entry: { text: string }) => { reports.push(entry.text); },
    } as unknown as AgentRegistry;
    await notifyGoal(h.task, `Partial result: ${secret}`, registry, {
      vault,
      onTurnEvent: event => { if (event.type === "told") reports.push(event.text); },
      deliverToChat: async (_chat, text) => { reports.push(text); },
    });
    assert.deepEqual(reports, Array(3).fill("Partial result: [vault:TEST_SECRET]"));
  } finally { h.cleanup(); }
});

test("a Goal notice is told for its conversation and says no turn said it (INV-2853)", async () => {
  const h = harness();
  try {
    const told: unknown[] = [];
    const registry = { tryGet: () => ({ id: "nova", profile: { name: "Nova" } }), appendTranscript: () => {} } as unknown as AgentRegistry;
    await notifyGoal(h.task, "The goal is paused.", registry, { onTurnEvent: event => { told.push({ ...event, at: "" }); } });
    assert.deepEqual(told, [{ type: "told", agentId: "nova", agentName: "Nova", conversation: h.task.conversation, scope: "conversation", text: "The goal is paused.", at: "" }]);
  } finally { h.cleanup(); }
});

const CONV = "feishu-private";
/** A continuation wake as the bus hands it to the turn. */
const inbound = (goal: GoalMarker) => ({ id: `g${goal.seq}`, fromId: "user", fromName: "user", text: "", priority: false, receivedAt: "", synthetic: true as const, goal });

test("an automatic continuation cannot move to a later request generation or epoch, even for the same task", async () => {
  for (const changed of ["generation", "epoch"] as const) {
    for (const boundary of ["timer", "replace", "queue", "restart"]) {
      const queued = boundary === "queue" || boundary === "restart";
      const h = harness();
      try {
        const state = {
          id: "request", taskId: "t2", owner: "nova", conversation: CONV, generation: 1, epoch: 1,
          status: "waiting" as const, wait: "plan" as const, messages: ["m"], peers: [], awaiting: [],
        };
        const task = h.tasks.create({
          requester: "person", title: "request", assigneeId: state.owner, conversation: CONV,
          workRoot: { automatic: true, state },
          pursuit: newPursuit({ objective: "request", workId: state.id, completion: "answer" }),
        })!;
        h.loop.consider(task);
        const timer = h.timers.find(t => !t.cancelled)!;
        if (queued) h.fire();
        const old = h.wakes[0]?.goal;
        h.tasks.workRoots.save([{ ...state, [changed]: 2 }], []);
        assert.equal(h.tasks.get(task.id)!.workRoot!.state[changed], 2);
        const loop = boundary === "restart" ? h.restart() : h.loop;
        if (boundary !== "timer") loop.consider(h.tasks.get(task.id)!);
        assert.equal(loop.resumeGoal({ agentId: state.owner, conversation: CONV, workId: state.id }), false, "bare id cannot take the new timer");
        if (boundary === "replace") assert.ok(timer.cancelled, "new request must not inherit the old retry delay");
        if (!queued) {
          timer.fn(); // even an already dispatched callback cannot run for its replacement
          assert.equal(h.wakes.length, 0);
        }
        h.fire();
        const wakes = h.wakes.filter(w => w.goal?.taskId === task.id);
        assert.equal(wakes.length, queued ? 2 : 1);
        const fresh = wakes.at(-1)!.goal!;
        assert.equal(fresh.request?.[changed], 2);
        if (old) {
          assert.equal(loop.turnStarting(state.owner, CONV, [inbound(old)]), false, changed);
          assert.equal(loop.resumeGoal({ agentId: state.owner, conversation: CONV, workId: state.id, goal: old }), false, changed);
          const { request: _request, ...legacy } = old;
          assert.equal(loop.turnStarting(state.owner, CONV, [inbound(legacy)]), false, "no stamp");
        }
        const admitted = loop.resumeGoal({ agentId: state.owner, conversation: CONV, workId: state.id, goal: fresh });
        assert.ok(admitted && admitted.request?.[changed] === 2);
        assert.equal(loop.turnStarting(state.owner, CONV, [inbound(admitted)]), true, changed);
        h.tick(100);
        if (queued) {
          h.tasks.setPursuit(task.id, p => ({ ...p, spent: { ...p.spent, errorStreak: 2 } }), "prior errors");
          h.tasks.workRoots.save([{ ...state, [changed]: 2, wait: "dependency" }], []);
          await loop.turnEnded({ marker: admitted, how: "done", worked: true });
          assert.equal(h.tasks.get(task.id)!.pursuit!.spent.errorStreak, 0);
        } else {
          const ending = loop.turnEnded({ marker: admitted, how: "done", worked: true, cost: 42 });
          h.tasks.workRoots.save([{ ...state, [changed]: 3 }], []);
          await ending;
          const spent = h.tasks.get(task.id)!.pursuit!.spent;
          assert.equal(spent.cost, 42);
          assert.equal(spent.activeMs, 100);
        }
      } finally { h.cleanup(); }
    }
  }
});

test("a returned request cannot be restarted by an old timer, inbox message or active pursuit on disk", () => {
  for (const boundary of ["timer", "inbox", "restart"]) {
    const h = harness();
    try {
      const state = {
        id: "request", taskId: "t2", owner: "nova", conversation: CONV, generation: 1, epoch: 1,
        status: "waiting" as const, wait: "plan" as const, messages: ["m"], peers: [], awaiting: [],
      };
      const task = h.tasks.create({
        requester: "person", title: "request", assigneeId: state.owner, conversation: CONV,
        workRoot: { automatic: true, state },
        pursuit: newPursuit({ objective: "request", workId: state.id, completion: "answer" }),
      })!;
      const focus = new WorkAttention(undefined, () => 1, h.tasks.workRoots);
      assert.equal(focus.byId(state.id)?.wait, "plan");
      h.loop.consider(task);
      assert.equal(h.armed(), 1);
      if (boundary === "inbox") h.fire();
      focus.settle(state, "waiting", "returned", "handoff");
      assert.equal(h.tasks.get(task.id)?.workRoot?.state.wait, "handoff");
      if (boundary === "restart") h.restart();
      h.fire();
      if (boundary === "inbox") {
        assert.equal(h.wakes.length, 1);
        assert.equal(h.loop.turnStarting(state.owner, CONV, [inbound(h.wakes[0]!.goal!)]), false);
      } else {
        assert.deepEqual(h.wakes.map(wake => wake.goal?.taskId), boundary === "restart" ? [h.task.id] : [], boundary);
      }
      assert.equal(h.loop.resumeGoal({ agentId: state.owner, conversation: CONV, workId: state.id }), false);
    } finally { h.cleanup(); }
  }
});

test("whether a paused Goal can be picked up is asked without changing it, and is the answer the press gets (INV-2853)", () => {
  let stopped = false;
  const focus = new WorkAttention();
  const h = harness({ isStopped: () => stopped }, focus);
  try {
    const pursuit = newPursuit({ objective: "saved work", workId: "original-work", completion: "answer", limits: { continuations: 5, activeMs: 1000 } });
    const task = h.tasks.create({ title: "saved work", requester: "principal-user", assigneeId: "nova", conversation: CONV, pursuit: { ...pursuit, status: "paused", pausedReason: "error" } })!;
    const asked = (who = task.requester) => h.loop.resumeProblem(task.id, who);
    assert.equal(asked("somebody-else"), "not-for-you");
    stopped = true; assert.equal(asked(), "stopped"); stopped = false;
    h.tasks.setPursuit(task.id, p => ({ ...p, pausedReason: "needs_person" }), "waits on its person");
    assert.equal(asked(), "not-resumable");
    h.tasks.setPursuit(task.id, p => ({ ...p, pausedReason: "error", spent: { ...p.spent, continuations: 5 } }), "at its limit");
    assert.equal(asked(), "continuations");
    h.tasks.setPursuit(task.id, p => ({ ...p, spent: { ...p.spent, continuations: 1 } }), "under it again");
    const before = JSON.stringify(h.tasks.get(task.id));
    assert.equal(asked(), undefined, "it can be picked up");
    assert.equal(asked(), undefined, "and asking again says the same");
    assert.equal(JSON.stringify(h.tasks.get(task.id)), before, "asking changed nothing");
    assert.equal(h.fire(), 0, "and arranged no wake");
    assert.equal(h.loop.resumeAnswerGoal(task.id, task.requester), undefined, "the press is taken");
    assert.equal(asked(), "not-resumable", "a goal that is running is not offered again");
    h.fire();
    const state = {
      id: "automatic", taskId: "t3", owner: "nova", conversation: CONV, generation: 1, epoch: 1,
      status: "waiting" as const, wait: "handoff" as const, messages: ["m"], peers: [], awaiting: [],
    };
    const paused = h.tasks.create({
      requester: "person", title: "automatic", assigneeId: state.owner, conversation: CONV,
      workRoot: { automatic: true, state },
      pursuit: { ...pursuit, workId: state.id, status: "paused", pausedReason: "error" },
    })!;
    const saved = new WorkAttention(undefined, () => 1, h.tasks.workRoots);
    h.attachFocus(saved);
    saved.project({ ...state, id: "newer", taskId: undefined, generation: 2, status: "answered", wait: undefined });
    assert.equal(h.loop.resumeAnswerGoal(paused.id, paused.requester), undefined);
    assert.equal(saved.get(state.owner, CONV)?.id, state.id);
    assert.equal(h.tasks.get(paused.id)?.workRoot?.state.wait, "plan");
    h.fire();
    assert.equal(h.wakes.find(w => w.goal?.taskId === paused.id)?.goal?.request?.generation, 3);
  } finally { h.cleanup(); }
});

test("only the original authorized requester can resume the same saved answer Goal, within its existing limits", () => {
  let stopped = false, authorized = true;
  const focus = new WorkAttention();
  const h = harness({ isStopped: () => stopped, revalidate: () => authorized }, focus);
  try {
    const pursuit = newPursuit({ objective: "saved work", workId: "original-work", completion: "answer", limits: { continuations: 5, activeMs: 1000 } });
    const task = h.tasks.create({ title: "saved work", requester: "principal-user", assigneeId: "nova", conversation: CONV, pursuit: {
      ...pursuit, status: "paused", pausedReason: "error", spent: { ...pursuit.spent, continuations: 2, cost: 13 },
    } })!;
    h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "paused", pausedReason: "person" }), "unrelated task paused");
    const resume = () => h.loop.resumeAnswerGoal(task.id, task.requester);
    assert.equal(h.loop.resumeAnswerGoal(task.id, "somebody-else"), "not-for-you");
    stopped = true;
    assert.equal(resume(), "stopped");
    stopped = false;
    authorized = false;
    assert.equal(resume(), "not-authorized");
    authorized = true;
    h.tasks.setPursuit(task.id, p => ({ ...p, limits: { ...p.limits, continuations: 2 } }), "continuation limit");
    assert.equal(resume(), "continuations");
    h.tasks.setPursuit(task.id, p => ({ ...p, limits: { ...p.limits, continuations: 5 }, spent: { ...p.spent, activeMs: 1000 } }), "time limit");
    assert.equal(resume(), "deadline");
    h.tasks.setPursuit(task.id, p => ({ ...p, limits: { ...p.limits, budget: 13 }, spent: { ...p.spent, activeMs: 25 } }), "goal budget");
    assert.equal(resume(), "budget");
    assert.equal(h.fire(), 0, "none of the refusals arranges a wake");
    h.tasks.setPursuit(task.id, p => ({ ...p, limits: { ...p.limits, budget: 20 } }), "budget restored");
    const newer: CurrentWork = { id: "newer-work", taskId: "other", owner: "nova", conversation: CONV,
      generation: 1, epoch: 0, status: "waiting", messages: [], awaiting: [], peers: [] };
    focus.project(newer);
    assert.equal(resume(), "other-work");
    assert.equal(h.tasks.get(task.id)?.pursuit?.status, "paused", "a refused resume remains retryable");
    assert.equal(h.fire(), 0, "nothing is queued behind unfinished work");
    focus.cancel(newer, task.requester, "stopped the newer work");
    assert.equal(resume(), undefined);
    h.fire();
    assert.equal(h.wakes.length, 1);
    assert.equal(h.wakes[0]!.principalId, task.requester, "the wake runs under the original requester");
    const marker = h.wakes[0]!.goal!;
    assert.equal(marker.taskId, task.id);
    assert.equal(marker.workId, "original-work");
    assert.equal(h.tasks.get(task.id)?.pursuit?.spent.cost, 13);
    assert.equal(h.tasks.get(task.id)?.pursuit?.spent.continuations, 3);
    h.tasks.setPursuit(task.id, p => ({ ...p, status: "paused", pausedReason: "error" }), "paused again");
    h.tasks.withdraw(task.id, task.requester, "authorization withdrawn");
    assert.equal(resume(), "stopped");
    assert.equal(h.fire(), 0, "withdrawn work cannot queue another wake");
  } finally { h.cleanup(); }
});

test("an idle conversation with an active goal gets one continuation after the delay, and only one", () => {
  const h = harness();
  try {
    h.loop.onTurnFinished("nova");
    assert.equal(h.wakes.length, 0, "not before the delay");
    assert.equal(h.timers.length, 1);
    assert.equal(h.timers[0]!.at - Date.parse("2026-09-27T09:00:00Z"), CONTINUATION_DELAY_MS);
    h.loop.onTurnFinished("nova");
    assert.equal(h.timers.length, 1, "a second consideration while one is pending arms nothing");
    h.fire();
    assert.equal(h.wakes.length, 1);
    const wake = h.wakes[0]!;
    assert.equal(wake.agentId, "nova");
    assert.match(wake.text, /<host_notification source="goal">[\s\S]*<objective>\nquarterly report\n<\/objective>[\s\S]*Stopping is not finishing/);
    assert.deepEqual({ taskId: wake.goal?.taskId, workId: wake.goal?.workId, seq: wake.goal?.seq, finishOnly: wake.goal?.finishOnly }, { taskId: h.task.id, workId: "w-1", seq: 1, finishOnly: undefined });
    assert.equal(h.pursuit().spent.continuations, 1, "counted at start, on the board");
    // While it runs nothing else is armed.
    assert.equal(h.loop.turnStarting("nova", CONV, [{ id: "g1", fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]), true);
    h.loop.onTurnFinished("nova");
    assert.equal(h.timers.length, 0, "not while the continuation runs");
  } finally { h.cleanup(); }
});


test("what a continuation writes on the board as it starts arranges no second one that would refuse its turn (INV-2835)", () => {
  const logs: string[] = [];
  const sent: GoalMarker[] = [];
  // Admitting a wake is a board write the listeners hear before the wake is in the queue, as on the real bus.
  let admit = (): void => {};
  const h = harness({
    log: line => { logs.push(line); },
    bus: { isActive: () => false, queuedCount: () => sent.length, sendFromUser: (_agentId, _text, options) => { admit(); sent.push(options.goal!); return 1; }, wake: async () => {} },
  });
  admit = () => { h.tasks.setPursuit(h.task.id, current => current, "wake admitted"); };
  try {
    h.loop.onTurnFinished("nova");
    h.fire();
    assert.equal(sent.length, 1);
    assert.equal(h.pursuit().spent.continuations, 1);
    assert.equal(h.armed(), 0, "starting a continuation arms no other");
    // The bus opens the turn at once, well inside the delay.
    assert.equal(h.loop.turnStarting("nova", CONV, [inbound(sent[0]!)]), true, logs.join("\n"));
    assert.equal(h.fire(), 0, "and nothing is left to fire behind it");
    assert.equal(sent.length, 1);
    assert.equal(h.pursuit().spent.continuations, 1);
  } finally {
    h.cleanup();
  }
});

test("busy conversations, queued messages, questions and approvals hold the loop; a paused goal is never woken", async () => {
  const h = harness();
  try {
    h.setBusy(true); h.loop.onTurnFinished("nova"); assert.equal(h.armed(), 0, "a running turn");
    h.setBusy(false); h.setQueued(2); h.loop.onTurnFinished("nova"); assert.equal(h.armed(), 0, "queued messages");
    h.setQueued(0); h.setBlocked("a question waiting on the person"); h.loop.onTurnFinished("nova"); assert.equal(h.armed(), 0, "a question");
    h.setBlocked(); h.loop.onTurnFinished("nova"); assert.equal(h.armed(), 1, "free at last");
    // Busy again by the time the delay elapses: the start is not queued behind the turn — and not forgotten (INV-2659).
    h.setBusy(true); h.fire(); assert.equal(h.wakes.length, 0);
    assert.equal(h.looks().length, 1, "the loop has arranged to look again");
    h.setBusy(false);
    h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "paused", pausedReason: "person" }), "paused", "principal-user");
    h.loop.onTurnFinished("nova");
    h.fire();
    assert.equal(h.timers.length, 0, "a paused goal is not the loop's: the look finds it paused and arranges nothing more");
    h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "active", pausedReason: undefined, completion: "answer" }), "resumed", "principal-user"); // the person's pause is the person's to end (INV-2851)
    h.loop.onTurnFinished("nova"); h.fire();
    const wake = h.wakes.at(-1)!;
    assert.equal(h.loop.turnStarting("nova", CONV, [{ id: "g1", fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]), true);
    h.setBlocked("a question waiting on the person");
    await h.loop.turnEnded({ marker: wake.goal!, how: "waiting_confirmation", worked: true, cost: 12 });
    h.loop.onTurnFinished("nova");
    assert.equal(h.pursuit().status, "active", "the question is not the answer to the request");
    assert.equal(h.pursuit().spent.errorStreak ?? 0, 0);
    assert.equal(h.pursuit().spent.cost, 12);
    assert.equal(h.armed(), 0, "no failure retry while waiting for the answer");
    h.setBlocked();
    h.loop.onTurnFinished("nova");
    assert.equal(h.armed(), 1, "the goal can resume once the answer is in");
  } finally { h.cleanup(); }
});

// INV-2659: an approval that expires, a wake window that rolls and a mandate a person restores end no
// turn. A continuation dropped on one of them left the goal active with nothing running and nothing arranged.
test("a continuation that cannot start is held and starts by itself once the way is clear, with no turn ending in between", () => {
  let gate: { allowed: boolean; reason?: string } = { allowed: true };
  let mandate = true;
  const h = harness({ wakeGate: () => gate, revalidate: () => mandate });
  try {
    // Held when first considered.
    h.setBlocked("审批 ab12cd34 仍在等人");
    h.loop.onTurnFinished("nova");
    assert.equal(h.armed(), 0);
    assert.deepEqual(h.looks(), [HELD_RECHECK_MS]);
    h.tick(HELD_RECHECK_MS); h.fire();
    assert.deepEqual(h.looks(), [HELD_RECHECK_MS * 2], "still held: it looks again, less often");
    for (let i = 0; i < 3; i++) { h.tick(HELD_RECHECK_MAX_MS); h.fire(); }
    assert.deepEqual(h.looks(), [HELD_RECHECK_MAX_MS], "and never less often than the cap");
    // The approval is settled without a turn. Nothing tells the loop; the next look finds the way clear.
    h.setBlocked();
    h.tick(HELD_RECHECK_MAX_MS); h.fire();
    assert.equal(h.armed(), 1, "a continuation is armed");
    h.fire();
    assert.equal(h.wakes.length, 1, "and starts");
    assert.equal(h.timers.length, 0, "nothing is left looking once it has");
    const first = h.wakes[0]!;
    assert.equal(h.loop.turnStarting("nova", CONV, [{ id: "g1", fromId: "user", fromName: "user", text: first.text, priority: false, receivedAt: "", synthetic: true, goal: first.goal }]), true);
    void h.loop.turnEnded({ marker: first.goal!, how: "done", worked: true });

    // Refused at the moment of starting — by the wake gate, then by a lapsed mandate: held the same way.
    gate = { allowed: false, reason: "over the wake rate" };
    h.loop.onTurnFinished("nova"); h.fire();
    assert.equal(h.wakes.length, 1, "refused by the gate");
    assert.deepEqual(h.looks(), [HELD_RECHECK_MS]);
    gate = { allowed: true }; mandate = false;
    h.tick(HELD_RECHECK_MS); h.fire(); h.fire();
    assert.equal(h.wakes.length, 1, "the mandate no longer holds");
    assert.equal(h.looks().length, 1);
    mandate = true;
    h.tick(HELD_RECHECK_MS * 2); h.fire(); h.fire();
    assert.equal(h.wakes.length, 2, "the window rolled and the mandate is back: the continuation starts");
    assert.equal(h.told.length, 2, "new blockers are reported once, before the long-wait threshold");
    assert.match(h.told[0]!, /over the wake rate.*系统会重试/);
    assert.match(h.told[1]!, /授权.*在授权恢复前不会继续/);
  } finally { h.cleanup(); }
});

test("a goal held past the limit tells the person once what it is waiting on; its own conversation's turn is not such a wait", async () => {
  const h = harness();
  try {
    const look = () => { h.tick(HELD_RECHECK_MAX_MS); h.fire(); };
    // A long turn of the person's in the same conversation: its end reconsiders the goal, and there is nothing to report.
    h.setBusy(true);
    h.loop.onTurnFinished("nova");
    for (let waited = 0; waited < HELD_NOTICE_MS * 2; waited += HELD_RECHECK_MAX_MS) look();
    assert.deepEqual(h.told, []);
    // Then a question nobody answers.
    h.setBusy(false); h.setBlocked("有一个提问在等你回答");
    look();
    for (let waited = 0; waited < HELD_NOTICE_MS - HELD_RECHECK_MAX_MS; waited += HELD_RECHECK_MAX_MS) look();
    assert.deepEqual(h.told, [], "the wait is counted from when the question was in the way, not from the turn before it");
    look(); await Promise.resolve();
    assert.equal(h.told.length, 1);
    assert.match(h.told[0]!, new RegExp(`^目标 ${h.task.id} 的下一步已等待 30 分钟：有一个提问在等你回答。`));
    assert.equal(h.pursuit().status, "active", "telling is not pausing: it continues by itself when the wait ends");
    for (let waited = 0; waited < HELD_NOTICE_MS * 2; waited += HELD_RECHECK_MAX_MS) look();
    assert.equal(h.told.length, 1, "once per wait");
    h.setBlocked(); look(); h.fire();
    assert.equal(h.wakes.length, 1);
  } finally { h.cleanup(); }
});

test("a person speaking first makes a scheduled continuation stale, and the loop drops it at the door (review R6)", () => {
  const h = harness();
  try {
    h.loop.onTurnFinished("nova");
    const person = [{ id: "p1", fromId: "user", fromName: "user", text: "改一下标题", priority: false, receivedAt: "" }];
    assert.equal(h.loop.turnStarting("nova", CONV, person), true, "a person's turn always runs");
    assert.equal(h.fire(), 0, "the pending wake was cancelled when the person spoke");
    assert.equal(h.wakes.length, 0);
    // A wake that made it into the queue before the person spoke is not run.
    h.loop.onTurnFinished("nova");
    h.fire();
    assert.equal(h.wakes.length, 1);
    const stale = h.wakes[0]!;
    h.loop.turnStarting("nova", CONV, person); // the person overtook it
    assert.equal(h.loop.turnStarting("nova", CONV, [{ id: "g", fromId: "user", fromName: "user", text: stale.text, priority: false, receivedAt: "", synthetic: true, goal: stale.goal }]), false);
    assert.equal(h.pursuit().status, "active", "dropping a wake changes nothing on the board");
  } finally { h.cleanup(); }
});

test("three continuations without a working tool pause the goal as anti_spin, and the person is told", async () => {
  const h = harness();
  try {
    for (let i = 1; i <= ANTI_SPIN_LIMIT; i++) {
      h.loop.onTurnFinished("nova"); h.fire();
      const wake = h.wakes.at(-1)!;
      h.loop.turnStarting("nova", CONV, [{ id: `g${i}`, fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
      h.tick(60_000);
      await h.loop.turnEnded({ marker: wake.goal!, how: "done", worked: false });
      if (i < ANTI_SPIN_LIMIT) assert.equal(h.pursuit().status, "active", `still active after ${i}`);
    }
    assert.equal(h.pursuit().status, "paused");
    assert.equal(h.pursuit().pausedReason, "anti_spin");
    assert.equal(h.pursuit().spent.idleStreak, ANTI_SPIN_LIMIT);
    assert.equal(h.pursuit().spent.activeMs, ANTI_SPIN_LIMIT * 60_000, "active time accrues per continuation");
    assert.equal(h.tasks.get(h.task.id)?.status, "blocked");
    assert.match(h.told[0] ?? "", /目标 t1 已暂停：连续 3 次续跑没有做任何实际工作/);
    assert.equal(isWorkingTool("SetTodos"), false); assert.equal(isWorkingTool("Goal"), false); assert.equal(isWorkingTool("bash"), true);
  } finally { h.cleanup(); }
});

test("INV-3200: a change of exit code resets a goal stall, changing elapsed times and repeat counts do not", async () => {
  const { activityHash } = await import("./progress.ts");
  const h = harness({ manifest: async () => new Map() });
  try {
    const run = async (exit: number) => {
      h.loop.onTurnFinished("nova"); h.fire();
      const wake = h.wakes.at(-1)!;
      h.loop.turnStarting("nova", CONV, [{ id: `g${h.wakes.length}`, fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
      const activity = activityHash(Array.from({ length: h.wakes.length }, (_, i) =>
        ({ signatures: ["op"], statuses: ["op:" + exit], resultHash: "duration " + i, stateHash: "fixed" })));
      await h.loop.turnEnded({ marker: wake.goal!, how: "done", worked: true, activity });
    };
    await run(1); await run(1);
    assert.equal(h.pursuit().spent.stallStreak, 1);
    await run(0);
    assert.equal(h.pursuit().spent.stallStreak, 0);
    for (let i = 0; i < STALL_LIMIT; i++) await run(0);
    assert.equal(h.pursuit().pausedReason, "stalled");
  } finally { h.cleanup(); }
});

test("a working continuation resets the idle streak; an unchanged plan, todos and workspace across continuations is a stall", async () => {
  let manifest = new Map([["/home/box/work/a.md", "aaa"]]);
  const h = harness({ manifest: async () => manifest });
  try {
    const run = async (worked: boolean) => {
      h.loop.onTurnFinished("nova"); h.fire();
      const wake = h.wakes.at(-1)!;
      h.loop.turnStarting("nova", CONV, [{ id: `g${h.wakes.length}`, fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
      await h.loop.turnEnded({ marker: wake.goal!, how: "done", worked });
    };
    await run(false); await run(false);
    assert.equal(h.pursuit().spent.idleStreak, 2);
    await run(true);
    assert.equal(h.pursuit().spent.idleStreak, 0, "one working call clears the streak");
    // Working, but nothing changes: the state hash repeats.
    assert.equal(h.pursuit().spent.stallStreak, 2, "the hash was already the same twice while idle");
    assert.equal(h.pursuit().status, "paused", "STALL_LIMIT reached");
    assert.equal(h.pursuit().pausedReason, "stalled");
    assert.equal(STALL_LIMIT, 2);
    // A changed workspace would have kept it going.
    h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "active", pausedReason: undefined, spent: { ...p.spent, stallStreak: 0 } }), "resumed", "principal-user");
    manifest = new Map([["/home/box/work/a.md", "bbb"]]);
    await run(true);
    assert.equal(h.pursuit().spent.stallStreak, 0);
    assert.equal(h.pursuit().status, "active");
  } finally { h.cleanup(); }
});

test("a failed continuation is retried with backoff, and after the retries the goal pauses as error", async () => {
  const h = harness();
  try {
    h.loop.onTurnFinished("nova"); h.fire();
    for (let failures = 1; failures <= MAX_CONTINUATION_RETRIES + 1; failures++) {
      const wake = h.wakes.at(-1)!;
      h.loop.turnStarting("nova", CONV, [{ id: `g${failures}`, fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
      await h.loop.turnEnded({ marker: wake.goal!, how: "failed", worked: false });
      if (failures <= MAX_CONTINUATION_RETRIES) {
        assert.equal(h.pursuit().status, "active");
        assert.equal(h.pursuit().spent.errorStreak, failures);
        assert.equal(h.timers.length, 1);
        assert.equal(h.timers[0]!.at - Date.parse("2026-09-27T09:00:00Z"), RETRY_BACKOFF_MS * 2 ** (failures - 1), `backoff ${failures}`);
        h.fire();
        assert.equal(h.wakes.length, failures + 1, "retried");
      }
    }
    assert.equal(h.pursuit().status, "paused");
    assert.equal(h.pursuit().pausedReason, "error");
    assert.match(h.told[0] ?? "", /30 秒后重试/);
    assert.match(h.told.at(-1) ?? "", /连续几次续跑都失败了（最近一次：failed）/);
  } finally { h.cleanup(); }
});

test("a continuation yielding to Send now accounts for spend without increasing the failure streak", async () => {
  const h = harness();
  try {
    h.tasks.setPursuit(h.task.id, p => ({ ...p, spent: { ...p.spent, errorStreak: MAX_CONTINUATION_RETRIES } }), "prior failures");
    h.loop.onTurnFinished("nova"); h.fire();
    const wake = h.wakes.at(-1)!;
    h.loop.turnStarting("nova", CONV, [{ id: "g1", fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
    await h.loop.turnEnded({ marker: wake.goal!, how: "incomplete", yieldedToPerson: true, worked: true, cost: 12 });
    assert.equal(h.pursuit().status, "active");
    assert.equal(h.pursuit().spent.errorStreak, MAX_CONTINUATION_RETRIES);
    assert.equal(h.pursuit().spent.cost, 12);
  } finally { h.cleanup(); }
});

test("a continuation a person stopped pauses the goal at once: no retry undoes the Stop (INV-2421)", async () => {
  const h = harness();
  try {
    h.loop.onTurnFinished("nova"); h.fire();
    const wake = h.wakes.at(-1)!;
    h.loop.turnStarting("nova", CONV, [{ id: "g1", fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
    await h.loop.turnEnded({ marker: wake.goal!, how: "aborted", stopReason: "person", worked: true });
    assert.equal(h.pursuit().status, "paused");
    assert.equal(h.pursuit().pausedReason, "person");
    assert.equal(h.timers.length, 0, "nothing is scheduled to run it again");
    h.loop.onTurnFinished("nova");
    assert.equal(h.wakes.length, 1, "and the turn ending does not start the next continuation");
    assert.match(h.told[0]!, /不会自动重试.*\/goal resume/);
    const result = goalCommand({ tasks: h.tasks, mayUse: () => true, contextMode: () => "normal", blockers: () => [] },
      { agentId: "nova", conversation: CONV, requester: h.task.requester, privateChat: true, text: "/goal resume", operationId: "resume" });
    assert.match(result.text, /已请求目标/);
    h.fire();
    assert.equal(h.wakes[1]?.goal?.taskId, wake.goal?.taskId);
    assert.equal(h.wakes[1]?.goal?.workId, wake.goal?.workId);
    assert.equal(h.pursuit().spent.continuations, 2, "the old slice is still charged");
  } finally { h.cleanup(); }
});

test("at the continuation limit the last turn is finish-only, its report reaches the person, and the goal pauses", async () => {
  const h = harness();
  try {
    h.tasks.setPursuit(h.task.id, p => ({ ...p, limits: { ...p.limits, continuations: 2 }, spent: { ...p.spent, continuations: 2 } }), "two used");
    h.loop.onTurnFinished("nova"); h.fire();
    const wake = h.wakes[0]!;
    assert.equal(wake.goal?.finishOnly, true);
    assert.equal(wake.goal?.reason, "continuations");
    assert.match(wake.text, /Goal t1 is pausing: the continuation limit is reached\. This turn has one response and no tools/);
    h.loop.turnStarting("nova", CONV, [{ id: "g", fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
    await h.loop.turnEnded({ marker: wake.goal!, how: "done", worked: false, finalText: "做完了 1 和 2；3 还差数据。" });
    assert.equal(h.pursuit().status, "paused");
    assert.equal(h.pursuit().pausedReason, "continuations");
    assert.match(h.told[0] ?? "", /^做完了 1 和 2；3 还差数据。\n\n目标 t1 已暂停：续跑次数到了上限（2）/);
    // Active-time limit works the same way.
    h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "active", pausedReason: undefined, limits: { continuations: 30, activeMs: 1_000 }, spent: { ...p.spent, activeMs: 1_000 } }), "resumed with time spent");
    h.loop.onTurnFinished("nova"); h.fire();
    const final = h.wakes.at(-1)!.goal!;
    assert.equal(final.reason, "deadline");
    assert.equal(h.loop.turnStarting("nova", CONV, [inbound(final)]), true);
    await h.loop.turnEnded({ marker: final, how: "incomplete", stopReason: "spend_limit", worked: false });
    assert.equal(h.pursuit().pausedReason, "deadline", "a spend refusal cannot replace the actual hard stop");
    assert.doesNotMatch(h.told.at(-1) ?? "", /\/goal resume/);
  } finally { h.cleanup(); }
});

test("the wake gate holds a continuation, and rearm looks at every active goal after a restart", () => {
  const h = harness({ wakeGate: () => ({ allowed: false, reason: "stopped by the person" }) });
  try {
    h.loop.onTurnFinished("nova"); h.fire();
    assert.equal(h.wakes.length, 0, "refused by the gate");
    assert.equal(h.pursuit().spent.continuations, 0, "and not counted");
    h.timers.length = 0; // the old process and the look it had arranged are gone
    const fresh = new GoalLoop({ ...(h.loop as unknown as { deps: GoalLoopDeps }).deps, wakeGate: () => ({ allowed: true }) });
    assert.equal(fresh.rearm(), 1);
    h.fire();
    assert.equal(h.wakes.length, 1, "a new process picks the goal up from the board");
    assert.equal(h.wakes[0]!.goal?.workId, "w-1", "under the same workId");
  } finally { h.cleanup(); }
});

test("if the gate refuses a finish-only turn, the person hears why and it does not retry", () => {
  const h = harness({ wakeGate: () => ({ allowed: false, reason: "wake limit" }) });
  try {
    h.tasks.setPursuit(h.task.id, p => ({ ...p, spent: { ...p.spent, continuations: p.limits.continuations } }), "all slices spent");
    h.fire();
    assert.equal(h.pursuit().status, "paused");
    assert.equal(h.pursuit().pausedReason, "continuations");
    assert.deepEqual(h.wakes, []);
    assert.match(h.told[0]!, /收尾回合被唤醒限制拦下：wake limit.*不会自动重试/);
    assert.equal(h.fire(), 0);
  } finally { h.cleanup(); }
});

test("cost accrues from every continuation's report, and a spent budget ends with a finish-only turn (INV-772)", async () => {
  const h = harness();
  try {
    h.tasks.setPursuit(h.task.id, p => ({ ...p, limits: { ...p.limits, budget: 1_000 } }), "budget");
    const run = async (cost: number, how = "done") => {
      h.loop.onTurnFinished("nova"); h.fire();
      const wake = h.wakes.at(-1)!;
      h.loop.turnStarting("nova", CONV, [{ id: `g${h.wakes.length}`, fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
      await h.loop.turnEnded({ marker: wake.goal!, how, worked: true, cost });
      return wake;
    };
    await run(400);
    assert.equal(h.pursuit().spent.cost, 400);
    await run(300, "failed");
    assert.equal(h.pursuit().spent.cost, 700, "a failed turn still cost what it cost");
    h.fire(); // the retry timer
    const retry = h.wakes.at(-1)!;
    h.loop.turnStarting("nova", CONV, [{ id: "r", fromId: "user", fromName: "user", text: retry.text, priority: false, receivedAt: "", synthetic: true, goal: retry.goal }]);
    await h.loop.turnEnded({ marker: retry.goal!, how: "done", worked: true, cost: 350 });
    assert.equal(h.pursuit().spent.cost, 1_050, "over budget");
    assert.equal(h.pursuit().status, "active", "the limit is read when the next continuation is considered");
    const last = await run(20);
    assert.equal(last.goal?.finishOnly, true);
    assert.equal(last.goal?.reason, "budget");
    assert.match(last.text, /the budget is reached/);
    assert.equal(h.pursuit().status, "paused");
    assert.equal(h.pursuit().pausedReason, "budget");
    assert.equal(h.pursuit().spent.cost, 1_070, "the finish-only turn is on the bill too");
    assert.match(h.told.at(-1) ?? "", /预算到了上限/);
  } finally { h.cleanup(); }
});


test("on an organisation a Goal over its budget goes on, and the admins are told once (INV-3001)", async () => {
  const { SpendLimits } = await import("./spend-limits.ts");
  const { goalLimitAlerts } = await import("./continuous-work.ts");
  const alerts: string[] = [];
  const lines = new SpendLimits({ alertsOnly: () => true, ledger: () => [], rates: () => ({}), nameOf: id => id, notify: text => alerts.push(text), log: () => {},
    isPaused: () => false, pause: async () => assert.fail("no pause"), resume: async () => {} });
  let step = 0; // each round moves the plan on: real progress, so the stall check stays quiet
  const h = harness({ durableState: () => ({ plan: `step ${step++}`, todos: [] }), onlyAlerts: goalLimitAlerts(() => lines) });
  try {
    h.tasks.setPursuit(h.task.id, p => ({ ...p, limits: { ...p.limits, budget: 100 } }), "budget");
    for (let n = 0; n < 3; n++) {
      h.loop.onTurnFinished("nova"); h.fire();
      const wake = h.wakes.at(-1)!;
      assert.equal(wake.goal?.finishOnly, undefined, `continuation ${n + 1} is a full one`);
      h.loop.turnStarting("nova", CONV, [{ id: `g${n}`, fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
      await h.loop.turnEnded({ marker: wake.goal!, how: "done", worked: true, cost: 80 });
    }
    assert.equal(h.pursuit().spent.cost, 240, "three times past the budget's middle");
    assert.equal(h.pursuit().status, "active");
    assert.equal(alerts.length, 1, "told once");
    assert.match(alerts[0]!, /reached its budget \(100\)[\s\S]*continues/);
    lines.setOperating("nova", "stops");
    h.loop.onTurnFinished("nova"); h.fire();
    assert.equal(h.wakes.at(-1)?.goal?.reason, "budget", "an agent an Admin put on stopping lines stops at it");
  } finally { h.cleanup(); }
});

test("on an organisation a Goal goes past its count of continuations while it makes progress, and its stall check still stops it (INV-3002)", async () => {
  const { SpendLimits } = await import("./spend-limits.ts");
  const { goalLimitAlerts } = await import("./continuous-work.ts");
  const alerts: string[] = [];
  const lines = new SpendLimits({ alertsOnly: () => true, ledger: () => [], rates: () => ({}), nameOf: id => id, notify: text => alerts.push(text), log: () => {},
    isPaused: () => false, pause: async () => {}, resume: async () => {} });
  let step = 0, moving = true;
  const stuck: { agentId: string; reason: string }[] = [];
  const h = harness({ durableState: () => ({ plan: moving ? `step ${step++}` : "same", todos: [] }), onlyAlerts: goalLimitAlerts(() => lines), stuck: event => { stuck.push(event); } });
  try {
    h.tasks.setPursuit(h.task.id, p => ({ ...p, limits: { ...p.limits, continuations: 2 } }), "a small allowance");
    const run = async (n: number) => {
      h.loop.onTurnFinished("nova"); h.fire();
      const wake = h.wakes.at(-1)!;
      h.loop.turnStarting("nova", CONV, [{ id: `c${n}`, fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
      await h.loop.turnEnded({ marker: wake.goal!, how: "done", worked: true });
      return wake;
    };
    for (let n = 0; n < 5; n++) assert.equal((await run(n)).goal?.finishOnly, undefined, `continuation ${n + 1} is a full one`);
    assert.equal(h.pursuit().spent.continuations, 5);
    assert.equal(h.pursuit().status, "active");
    assert.equal(alerts.length, 1, "told once that it went past its usual count");
    moving = false;
    for (let n = 5; n < 5 + STALL_LIMIT + 1 && h.pursuit().status === "active"; n++) await run(n);
    assert.equal(h.pursuit().pausedReason, "stalled", "no progress still stops it");
    assert.equal(stuck.length, 1, "and goes out as the host's stuck event, once");
    assert.equal(stuck[0]!.agentId, "nova");
    assert.equal(stuck[0]!.reason, h.told.at(-1), "the same words the person was told");
  } finally { h.cleanup(); }
});

test("each continuation leaves one experiment on the ledger; experiment labels cannot pause progress or conceal stalls, and the next notice carries the ledger (INV-1475)", async () => {
  const answers: string[] = [];
  const prompts: string[] = [];
  const h = harness({ judgeExperiment: async prompt => { prompts.push(prompt); return answers.shift(); } });
  try {
    const run = async (finalText: string, answer: string | undefined, activity = "same") => {
      if (answer !== undefined) answers.push(answer);
      h.loop.onTurnFinished("nova"); h.fire();
      const wake = h.wakes.at(-1)!;
      h.loop.turnStarting("nova", CONV, [{ id: `g${h.wakes.length}`, fromId: "user", fromName: "user", text: wake.text, priority: false, receivedAt: "", synthetic: true, goal: wake.goal }]);
      await h.loop.turnEnded({ marker: wake.goal!, how: "done", worked: true, finalText, activity });
    };
    await run("Tried the vendor API; it 403s.", '{"kind":"new","hypothesis":"the vendor API can list orders","action":"called /orders","outcome":"403, no scope"}');
    assert.deepEqual(h.pursuit().experiments?.map(e => `${e.n} ${e.kind} ${e.hypothesis}`), ["1 new the vendor API can list orders"]);
    assert.match(prompts[0]!, /## Ledger\n\(nothing yet\)/);
    assert.match(h.wakes.at(-1)!.text, /Continue working/);
    // The judge could not read round two: no entry, no streak.
    await run("Looked around.", "not json at all", "different");
    assert.equal(h.pursuit().experiments?.length, 1);
    assert.equal(h.pursuit().spent.repeatStreak, 0);
    // The notice for the next round carries the ledger and the rule.
    await run("Tried /orders again with the same key.", '{"kind":"repeat","hypothesis":"the vendor API can list orders","action":"called /orders again","outcome":"403"}');
    assert.match(h.wakes.at(-1)!.text, /Experiments so far[\s\S]*1\. \[new\] the vendor API can list orders → called \/orders → 403, no scope[\s\S]*Do not repeat a hypothesis the ledger shows failed/);
    assert.match(prompts.at(-1)!, /## Ledger\n1\. the vendor API can list orders → 403, no scope/);
    assert.equal(h.pursuit().spent.repeatStreak, 1);
    assert.equal(h.pursuit().status, "active", "one repeat is a warning, not a stop");
    await run("Retried /orders once more.", '{"kind":"repeat","hypothesis":"the vendor API can list orders","action":"retried","outcome":"403"}', "fresh");
    assert.equal(h.pursuit().spent.repeatStreak, 2);
    assert.equal(h.pursuit().status, "active", "model repetition alone cannot stop a round that had changed receipts");
    await run("New idea.", '{"kind":"new","hypothesis":"different idea","action":"same call","outcome":"403"}', "fresh");
    assert.equal(h.pursuit().status, "active");
    await run("Newer idea.", "invalid", "fresh");
    assert.equal(h.pursuit().status, "paused");
    assert.equal(h.pursuit().pausedReason, "stalled");
    assert.equal(h.pursuit().experiments?.length, 4);
    assert.equal(h.pursuit().spent.stallStreak, STALL_LIMIT);
  } finally { h.cleanup(); }
});


test("a failed request's durable cost hold still limits Goal after restart and executor handoff", () => {
  const dir = tempDir("goal-recovery-cost-");
  const h = harness({ modelRecoveryRoot: dir });
  try {
    new ModelRetries(dir, "w-1").holdCost(1000);
    h.tasks.setPursuit(h.task.id, p => ({ ...p, limits: { ...p.limits, budget: 1000 } }), "budget");
    assert.equal(h.pursuit().spent.cost, 0, "simulates exit before turnEnded recorded measured cost");
    h.loop.rearm(); h.fire();
    assert.equal(h.wakes.at(-1)?.goal?.finishOnly, true);
    assert.equal(h.wakes.at(-1)?.goal?.reason, "budget", "the durable hold cannot be refunded by a new execution");
  } finally { h.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});


test("resumption reconstructs only the current Goal owner and does not revive a paused or replaced pursuit", async () => {
  const h = harness();
  try {
    assert.equal(h.loop.resumeGoal({ agentId: "nova", conversation: CONV }), undefined);
    const turn = { agentId: "nova", conversation: CONV, workId: "w-1" };
    const marker = h.loop.resumeGoal(turn);
    assert.ok(marker);
    assert.equal(h.loop.turnStarting("nova", CONV, [{ id: "resumed", fromId: "user", fromName: "user", text: "resume", synthetic: true, receivedAt: "", priority: false, goal: marker }]), true);
    await h.loop.turnEnded({ marker, how: "done", worked: true, cost: 18 });
    assert.equal(h.pursuit().spent.cost, 18);
    assert.equal(h.loop.resumeGoal({ ...turn, agentId: "other" }), false, "a different executor cannot inherit the old resume");
    h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "paused", pausedReason: "person" }), "person paused");
    assert.equal(h.loop.resumeGoal(turn), false);
    assert.equal(h.loop.resumeGoal({ ...turn, agentId: "other" }), false);
    h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "active", pausedReason: undefined, workId: "replacement" }), "replacement");
    assert.equal(h.loop.resumeGoal({ ...turn, goal: marker }), false, "persisted identity cannot migrate to a replacement goal");
  } finally { h.cleanup(); }
});


test("queued and in-flight resumptions cannot mutate a replacement or transferred Goal", async () => {
  for (const change of ["replace", "transfer"] as const) {
    const h = harness();
    try {
      const marker = h.loop.resumeGoal({ agentId: "nova", conversation: CONV, workId: "w-1" });
      assert.ok(marker);
      const inbound = [{ id: "resume", fromId: "user", fromName: "user", text: "resume", synthetic: true, receivedAt: "", priority: false, goal: marker }];
      assert.equal(h.loop.turnStarting("nova", CONV, inbound), true);
      if (change === "replace") h.tasks.setPursuit(h.task.id, p => ({ ...p, workId: "replacement" }), "replace");
      else h.tasks.update(h.task.id, { assigneeId: "other" }, "principal-user");
      assert.equal(h.loop.turnStarting("nova", CONV, inbound), false, "revalidate at execution, after queuing");
      await h.loop.turnEnded({ marker: { ...marker, finishOnly: true, reason: "budget" }, how: "done", worked: false, cost: 18 });
      assert.equal(h.pursuit().status, "active", "old finish-only cannot pause current authority");
      assert.equal(h.pursuit().spent.idleStreak, 0);
      assert.equal(h.pursuit().spent.cost, change === "replace" ? 0 : 18, "charge only the same work, without changing its state");
    } finally { h.cleanup(); }
  }
});

test("a continuation turn that leaves before it can report is closed as a failed one, exactly once (INV-2836)", async () => {
  const h = harness();
  const wakeOf = (goal: GoalMarker) => [{ id: `g${goal.seq}`, fromId: "user", fromName: "user", text: "", priority: false, receivedAt: "", synthetic: true as const, goal }];
  const landed = () => new Promise(resolve => setImmediate(resolve));
  try {
    h.loop.onTurnFinished("nova"); h.fire();
    // Let in, then the opening threw before the turn proper existed: the skills refresh against a box that is gone.
    const first = h.wakes.at(-1)!.goal!;
    await assert.rejects(runGoalTurn(h.loop, undefined, "nova", CONV, wakeOf(first), async () => { throw new Error("box unreachable"); }), /box unreachable/, "the failure still reaches the bus");
    assert.equal(h.pursuit().spent.errorStreak, 1, "counted as a failed continuation");
    assert.equal(h.pursuit().status, "active");
    assert.ok(h.looks().includes(RETRY_BACKOFF_MS), "and retried after the backoff");
    h.fire();
    assert.equal(h.wakes.length, 2, "the loop is not left believing the dead turn is running");

    // A turn that reported its own end and then threw is not reported a second time.
    const second = h.wakes.at(-1)!.goal!;
    await assert.rejects(runGoalTurn(h.loop, undefined, "nova", CONV, wakeOf(second), async onGoalTurn => { onGoalTurn({ marker: second, how: "failed", worked: false }); throw new Error("model down"); }), /model down/);
    assert.equal(h.pursuit().spent.errorStreak, 2, "one failure, not two");
    h.fire();
    assert.equal(h.wakes.length, 3);

    // An early return is an end too. It is the third failure in a row: the goal pauses and the person is told.
    await runGoalTurn(h.loop, undefined, "nova", CONV, wakeOf(h.wakes.at(-1)!.goal!), async () => {});
    await landed();
    assert.equal(h.pursuit().status, "paused");
    assert.equal(h.pursuit().pausedReason, "error");
    assert.equal(h.pursuit().spent.errorStreak, MAX_CONTINUATION_RETRIES + 1);
    assert.match(h.told.at(-1) ?? "", /连续几次续跑都失败了（最近一次：failed）/);

    // A continuation that is out of date is not run, and so has no end to report.
    let ran = false;
    await runGoalTurn(h.loop, undefined, "nova", CONV, wakeOf(first), async () => { ran = true; });
    assert.equal(ran, false);
    assert.equal(h.pursuit().spent.errorStreak, MAX_CONTINUATION_RETRIES + 1);
  } finally { h.cleanup(); }
});

test("a held goal across a restart: the wait is counted again from the start, so the person is told once more, after the full wait and not at the start (INV-2852)", async () => {
  const h = harness();
  try {
    const look = () => { h.tick(HELD_RECHECK_MAX_MS); h.fire(); };
    h.setBlocked("有一个提问在等你回答");
    h.loop.onTurnFinished("nova");
    for (let waited = 0; waited <= HELD_NOTICE_MS; waited += HELD_RECHECK_MAX_MS) look();
    await Promise.resolve();
    assert.equal(h.told.length, 1, "told once, in the run that held it");

    // The hold — since when, and that the person was told — is kept in memory only. By decision it is not written down:
    // the goal itself is on the board and is held again at once; what a restart costs is one more notice, a full wait later.
    h.restart();
    assert.equal(h.pursuit().status, "active", "the goal is still active, and held again");
    assert.deepEqual(h.looks(), [HELD_RECHECK_MS], "a look is arranged again without anything else reconsidering it");
    assert.equal(h.wakes.length, 0, "it is not continued while what holds it is still there");
    await Promise.resolve();
    assert.equal(h.told.length, 1, "nothing is said at the start");
    for (let waited = 0; waited < HELD_NOTICE_MS - HELD_RECHECK_MAX_MS; waited += HELD_RECHECK_MAX_MS) look();
    await Promise.resolve();
    assert.equal(h.told.length, 1, "nor before the wait has run its length again");
    look(); look(); await Promise.resolve();
    assert.equal(h.told.length, 2, "then once more");
    assert.match(h.told[1]!, /的下一步已等待 3\d 分钟：有一个提问在等你回答。/, "with the wait as this run has counted it");
    for (let waited = 0; waited < HELD_NOTICE_MS * 2; waited += HELD_RECHECK_MAX_MS) look();
    assert.equal(h.told.length, 2, "and not again in this run");
    h.setBlocked(); look(); h.fire();
    assert.equal(h.wakes.length, 1, "and the goal continues when the wait ends");
  } finally { h.cleanup(); }
});

test("a scheduled wake settles on dispatch or cancellation and excludes held work (INV-3026)", async () => {
  const h = harness();
  try {
    h.loop.onTurnFinished("nova");
    const cancelled = h.loop.scheduledWake();
    assert.ok(cancelled);
    h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "paused", pausedReason: "person" }), "paused", "principal-user");
    await cancelled;
    assert.equal(h.loop.scheduledWake(), undefined);
    assert.equal(h.fire(), 0);
    h.setBlocked("waiting for the person");
    h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "active", pausedReason: undefined }), "resumed", "principal-user");
    assert.equal(h.loop.scheduledWake(), undefined);
    h.setBlocked();
    h.loop.onTurnFinished("nova");
    const dispatched = h.loop.scheduledWake();
    assert.ok(dispatched);
    assert.equal(h.wakes.length, 0);
    h.fire();
    await dispatched;
    assert.equal(h.wakes.length, 1);
    assert.equal(h.loop.scheduledWake(), undefined);
  } finally { h.cleanup(); }
});

for (const wait of ["scheduled", "capability", "model_auth_rejected", "dependency"] as const)
  test("request waits project real continuation state: " + wait, () => {
    const h = harness();
    try {
      h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "cleared" }), "other goal finished");
      const state: CurrentWork = { id: "request", taskId: "t2", owner: "nova", conversation: CONV, generation: 1, epoch: 1,
        status: "running", messages: ["m"], peers: [], awaiting: [] };
      const task = h.tasks.create({ requester: "person", title: "request", assigneeId: state.owner, conversation: CONV,
        due: wait === "scheduled" ? "2099-01-01T00:00:00Z" : undefined, workRoot: { automatic: true, state },
        pursuit: newPursuit({ objective: "result", workId: state.id, completion: "answer" }) })!;
      const focus = new WorkAttention(undefined, () => 1, h.tasks.workRoots);
      h.attachFocus(focus);
      focus.settle(state, "waiting", wait, wait);
      assert.equal(h.fire(), 0);
      if (wait === "dependency") {
        focus.settle(state, "waiting", "continue", "plan");
      } else {
        assert.deepEqual(pursuitBlockers(h.tasks.list(), CONV), []);
        const restored = new WorkAttention(undefined, () => 1, h.tasks.workRoots);
        h.attachFocus(restored);
        assert.equal(restored.byId(state.id)?.wait, wait);
        const resume = () => goalCommand({
          tasks: h.tasks, mayUse: () => true, contextMode: () => "normal", blockers: () => [],
          resumeAnswer: (id, by) => h.loop.resumeAnswerGoal(id, by),
        }, { agentId: state.owner, conversation: CONV, requester: task.requester, operationId: "resume", privateChat: true, text: "/goal resume" });
        if (wait === "scheduled") {
          assert.match(resume().text, /等待任务日期/);
          assert.equal(h.loop.resumeAnswerGoal(task.id, task.requester), "not-resumable");
          assert.equal(h.fire(), 0);
          return;
        }
        assert.match(resume().text, /已从原进度继续/);
      }
      h.fire();
      assert.equal(h.wakes.filter(w => w.goal?.taskId === task.id).length, 1);
    } finally { h.cleanup(); }
  });
