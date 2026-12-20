/**
 * How a routine run ends (INV-2973): an unreported run reaches its owner, a run settles on the work-owed event
 * rather than a poll and a deadline, a long fork is not a failure, and the outcome it declares is kept on the Run.
 */

import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { ExceptionLedger, noteRoutineEnd } from "./exceptions.ts";
import { PendingWork } from "./pending-work.ts";
import { RoutineResultLedger } from "./routine-resolve.ts";
import { runRoutine, type RoutineRunHost } from "./routine-run.ts";
import { dispatchRoutineOutcome, UNREPORTED_REASON } from "./routine-outcome.ts";
import type { Run } from "./routine-runs-live.ts";
import { routineConversation } from "./routine-session.ts";
import { owedWorldOf, settleWork, workOfRun } from "./work-owed.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test("a run that ends without saying how it went is under Needs you once per failure window, and a run that is done takes it off (INV-2973)", () => {
  const ledger = new ExceptionLedger(join(tempDir("routine-unreported-"), "exceptions.jsonl"));
  const open = () => ledger.list().filter(entry => entry.resolvedAt === undefined);
  noteRoutineEnd(ledger, "morning-brief", "ada", "unreported", UNREPORTED_REASON);
  assert.equal(open().length, 1, "the owner sees it");
  assert.equal(open()[0]!.kind, "routine");
  assert.equal(open()[0]!.agent, "ada");
  assert.ok(open()[0]!.handedAt, "enters Needs you, beyond the Issues list");
  noteRoutineEnd(ledger, "morning-brief", "ada", "unreported", UNREPORTED_REASON);
  assert.equal(open().length, 1, "the next silent run is the same entry, counted, not a second one");
  assert.equal(open()[0]!.attempt, 2);
  noteRoutineEnd(ledger, "morning-brief", "ada", "done", undefined);
  assert.equal(open().length, 0);
});

test("a run settles on the work-owed event with no poll, and an eleven-minute fork is not a failure (INV-2973)", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    const pending = new PendingWork(join(tempDir("settle-event-"), "pending-work.jsonl"));
    const id = pending.prepare({ agentId: "mia", kind: "fork", parent: "routine/check", child: "fork/1", brief: "dig", workId: "run-7", data: { background: true } });
    const world = owedWorldOf({ pendingWork: pending });
    let settles = 0, ended: string | undefined, threw: unknown;
    const waiting = settleWork(world, workOfRun("run-7", "mia", "routine/check"), async () => { settles += 1; }, { ...(world.onSettled !== undefined ? { onSettled: world.onSettled } : {}) })
      .then(how => { ended = how ?? "settled"; }, error => { threw = error; });
    await flush();
    mock.timers.tick(11 * 60_000);
    await flush();
    assert.equal(threw, undefined, "no deadline turns a long fork into a failed run");
    assert.equal(ended, undefined, "still waiting for the fork");
    assert.equal(settles, 1, "nothing looked again while nothing happened");
    pending.commit([{ id, how: "done" }]);
    await waiting;
    assert.equal(ended, "settled");
    assert.equal(settles, 2, "one look after the fork settled");
  } finally {
    mock.timers.reset();
  }
});

/** A host for one routine run whose registry can lose the run's early transcript, as a compaction or rollover does. */
function hostFor(dir: string, turn: (agent: string, conversation: string, run: Run) => void, extra: Partial<RoutineRunHost> = {}) {
  const registry = new AgentRegistry(join(dir, "agents"));
  const mia = registry.create({ name: "Mia" });
  const results = new RoutineResultLedger(join(dir, "routine-results.jsonl"));
  let compacted = false;
  const view = new Proxy(registry, {
    get: (target, key) => key === "readTranscript"
      ? (agent: string, conversation?: string) => (compacted ? target.readTranscript(agent, conversation).slice(-1) : target.readTranscript(agent, conversation))
      : Reflect.get(target, key, target),
  });
  const run: Run = { id: "run-1", key: "brief", trigger: "window", state: "taken", conversation: routineConversation("brief") };
  const host: RoutineRunHost = {
    registry: view as never,
    usage: { spentByTurns: () => 0 },
    bus: { workAttention: undefined, pauseOf: () => undefined, dropAdmissionsWhere: () => 0, isActive: () => false, heard: undefined } as never,
    prompt: async (agent, text, options) => {
      const conversation = options.conversation ?? "main";
      registry.appendTranscript(agent, { role: "user", text, at: new Date().toISOString() }, conversation);
      turn(agent, conversation, run);
    },
    settleIn: async () => {},
    delivery: () => ({ ledger: results, recentChat: () => [], deliverToChat: undefined }),
    ...extra,
  };
  // Earlier runs left history in the routine's conversation: the index taken before this run's turn is past zero.
  for (let i = 0; i < 4; i++) registry.appendTranscript(mia.id, { role: "assistant", text: `earlier run ${i}`, at: new Date().toISOString() }, routineConversation("brief"));
  return { host, mia, run, results, compact: () => { compacted = true; } };
}

test("the outcome a run declares is kept on the Run when the tool is called: a compaction in the middle of the run does not lose it (INV-2973)", async () => {
  const w = hostFor(tempDir("routine-declared-"), (_agent, conversation, run) => {
    assert.ok(!dispatchRoutineOutcome({ outcome: "done", reason: "brief sent" }, conversation, () => run).isError);
    w.compact();
  });
  const end = await runRoutine(w.host, { agent: w.mia.id, prompt: "[scheduled] brief", slug: "brief", run: w.run });
  assert.equal(end.result, "done");
  assert.equal(end.reason, "brief sent");
});

test("the same run receives a fork result even after a day", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const dir = tempDir("routine-long-");
    const pending = new PendingWork(join(dir, "pending-work.jsonl"));
    let id = "", finished = false;
    const w = hostFor(dir, (agent, conversation, run) => {
      id = pending.prepare({ agentId: agent, kind: "fork", parent: conversation, child: `fork/${conversation}-1`, brief: "dig", workId: run.id, data: { background: true } });
    }, { owed: owedWorldOf({ pendingWork: pending }) });
    const ending = runRoutine(w.host, { agent: w.mia.id, prompt: "[scheduled] brief", slug: "brief", run: w.run }).finally(() => { finished = true; });
    await flush();
    mock.timers.tick(24 * 60 * 60_000);
    await flush();
    assert.equal(finished, false);
    assert.ok(id);
    dispatchRoutineOutcome({ outcome: "done", reason: "late result" }, routineConversation("brief"), () => w.run);
    pending.commit([{ id, how: "done" }]);
    const end = await ending;
    assert.equal(end.result, "done");
    assert.equal(end.reason, "late result");
  } finally {
    mock.timers.reset();
  }
});

test("a clarification cannot become a successful business delivery", async () => {
  const w = hostFor(tempDir("routine-clarify-"), (_agent, conversation, run) => {
    assert.ok(!dispatchRoutineOutcome({ outcome: "done", reason: "explained" }, conversation, () => run).isError);
  }, { delivery: () => assert.fail("clarification reached business delivery") });
  w.run.clarifying = true;
  const end = await runRoutine(w.host, { agent: w.mia.id, prompt: "[scheduled] brief", deliver: "group", slug: "brief", run: w.run });
  assert.equal(end.code, "awaiting_clarification");
  assert.equal(end.result, "blocked");
  assert.deepEqual(w.results.list(), []);
});

test("manual and timed runs use the scheduled choice and record actual turn models (INV-3326)", async () => {
  for (const trigger of ["window", "manual"] as const) {
    const w = hostFor(tempDir("routine-choice-"), () => {});
    const sent: Array<string | undefined> = [];
    const send = w.host.prompt;
    w.host.prompt = async (agent, text, options) => { sent.push(options.chatModel); await send(agent, text, options); };
    w.host.modelFor = (key, agent) => {
      assert.equal(key, w.run.key);
      assert.equal(agent, w.mia.id);
      return "choice";
    };
    w.host.turns = { turnsOf: () => ({ ids: new Set(["own"]), ends: [{ how: "done" }] }) };
    w.host.usage.spentByTurns = (ids, onModel) => { if (ids.has("own")) onModel?.("actual"); return 0; };
    const run = { ...w.run, trigger };
    await runRoutine(w.host, { agent: w.mia.id, prompt: "Read the brief", slug: "brief", run });
    assert.deepEqual(sent, ["choice"]);
    assert.deepEqual(run.models, ["actual"]);
  }
});
