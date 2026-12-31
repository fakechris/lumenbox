/**
 * Whose work each model call was, on the real stack with a scripted model (docs/43, INV-3563): a routine's run that
 * forks, and a person's request handed to a colleague. Nothing here writes a source; the turns do.
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureAdmission } from "../testing/admission.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ForkEvents } from "./fork-events.ts";
import { ModelRelay } from "./model-relay.ts";
import { PendingWork } from "./pending-work.ts";
import { registerScenarioRun } from "./scenario-routine.ts";
import { runEpisode, type Script } from "./scenario.ts";
import { factsOf, treeOf, usageReport, type WorldNames } from "./usage-report.ts";
import { TurnSources, turnSource, usageLabels, type UsageSource } from "./usage-source.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import { UsageLog } from "./usage.ts";

useTempDirCleanup();

const world: WorldNames = { mayRead: () => true, find: () => undefined, forkParent: () => undefined, workName: () => undefined };
const selection = { timeZone: "UTC", by: "when", filters: {} } as const;

test("a routine's run and the fork inside it are one piece of work, with the fork under the run and an engine under the fork", async () => {
  const dir = tempDir("usage-source-"), usage = new UsageLog(join(dir, "usage.jsonl")), at = "sched/daily";
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const script: Script = ({ system, messages }) => {
    if (/You are a fork/.test(system)) return { say: 'Found it.\nHANDOFF: {"status":"done","reason":"found"}' };
    return JSON.stringify(messages).includes('"tool_result"') ? { say: "Nothing new today." } : { call: "Fork", input: { briefs: ["look at the price page"] } };
  };
  const episode = await runEpisode({
    team: [{ name: "Ada" }], says: [], usage, pendingWork, script,
    drive: async ({ bus, frontId }) => {
      registerScenarioRun(bus, at, "run-1", ["Fork"]);
      bus.sendFromUser(frontId, "[scheduled] Daily: look at the prices", fixtureAdmission({ conversation: at, steerable: false, lane: "background", synthetic: true, toolScope: ["Fork"], routineRunId: "run-1" }));
      await bus.runExclusive(frontId, { conversation: at });
      for (let i = 0; i < 300 && pendingWork.open().length > 0; i++) await new Promise(resolve => setTimeout(resolve, 25));
      await bus.idle();
    },
  });
  try {
    const rows = usage.everything().rows, forked = rows.find(row => row.source?.role === "fork")!;
    assert.ok(forked, "the fork's calls say they are a fork's");
    assert.deepEqual([...new Set(rows.map(row => row.source?.root))], ["run-1"], "every call names the run");
    assert.deepEqual(forked.source!.parent, { agentId: forked.agentId, conversation: at });
    assert.deepEqual([...new Set(factsOf(rows, world, "when").map(fact => fact.work))], [`routine:${at}`], "and all of it is the routine's");

    // The fork starts an engine: the relay puts it under the turn that started it, and an engine it cannot count is still a start.
    const relay = new ModelRelay({ provider: () => ({ label: "P", model: "m", maxTokens: 1, vision: false, adaptiveThinking: false, effort: false, promptCaching: false, auth: "x-api-key", keyEnv: "K" }), key: () => "k", usage: () => usage });
    relay.baseUrl = "http://host";
    const from = { agentId: forked.agentId, agentName: "Ada", conversation: forked.conversation!, turnId: forked.turnId!, workId: "another-id", step: "call-1" };
    const minted = relay.mint({ ...from, preset: "pi" });
    assert.ok("route" in minted);
    assert.equal(minted.route.root, "run-1", "the turn's own root, not the id its work happens to have");
    relay.outside({ ...from, jobId: "job-9", preset: "codex" });

    const facts = factsOf(usage.everything().rows, world, "when"), tree = treeOf(facts, selection, "run-1", false);
    const main = tree.nodes.find(node => node.role === "main")!, fork = tree.nodes.find(node => node.role === "fork")!, engine = tree.nodes.find(node => node.role === "delegate")!;
    assert.deepEqual([fork.parent, engine.parent, engine.own.starts, engine.own.outside], [main.id, fork.id, 1, 1]);
    const started = usage.everything().rows.find(row => row.source?.role === "delegate")!.source!;
    assert.deepEqual([started.job, started.turn, started.step], ["job-9", forked.turnId, "call-1"], "an engine names the turn and the tool call that started it, as a fork does");
    assert.equal(main.within.tokens, usageReport(facts, selection, "origin", world, false).totals.tokens);
    assert.equal(main.within.tokens, main.own.tokens + fork.own.tokens);
  } finally { episode.cleanup(); }
});

test("a person's request handed to a colleague stays the person's, and each fork and each delegation is an execution that names the tool call it came from", async () => {
  const dir = tempDir("usage-source-"), usage = new UsageLog(join(dir, "usage.jsonl")), forksAt = join(dir, "fork-events.jsonl");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(forksAt);
  // The id the model gave each of Ada's tool calls, by what the call said: what a record must name is that id, not a guess at it.
  const called = new Map<string, string>();
  const attentionAt = join(dir, "work.json"), workAttention = new WorkAttention(attentionAt);
  let ada = 0, bob = 0, release!: () => void, afterRestart: UsageSource | undefined;
  const held = new Promise<void>(resolve => { release = resolve; });
  const ask = (message: string) => ({ call: "SendToAgent", input: { target_id: "Bob", message } });
  const script: Script = ({ agent, system, messages }) => {
    if (/You are a fork/.test(system)) return { say: 'Found it.\nHANDOFF: {"status":"done","reason":"found"}' };
    if (agent === "Bob") return (bob++ === 1 ? held : Promise.resolve()).then(() => ({ say: "It is 9." })); // its answer to the second question waits, so what it was asked is still open
    for (const message of messages) for (const block of Array.isArray(message.content) ? message.content : [])
      if (block.type === "tool_use") called.set(block.name === "Fork" ? "Fork" : String((block.input as { message?: string }).message), block.id);
    return [{ calls: [{ call: "Fork", input: { briefs: ["look at the price page"] } }, ask("What is the price?")] }, { say: "Asked Bob." }, ask("And the tax?"), { say: "Asked again." }][ada++] ?? { say: "Done." };
  };
  const episode = await runEpisode({
    team: [{ name: "Ada" }, { name: "Bob" }], says: [], usage, pendingWork, workAttention, script,
    drive: async ({ bus, say }) => {
      void say("Find the price and the tax, Bob knows.");
      for (let i = 0; i < 400 && (pendingWork.open().length > 0 || ada < 4 || bob < 2); i++) await new Promise(resolve => setTimeout(resolve, 25));
      // A host that starts now reads the request from disk, and the turn it resumes says which messages opened the one that was cut
      // (resume-shape.ts): the same execution, from the same tool call, with nothing in memory to go by.
      const first = usage.everything().rows.find(row => row.agentName === "Bob")!, onDisk = new WorkAttention(attentionAt).byId(first.source!.root!)!;
      const open = onDisk.delegations!.find(item => item.settled === undefined)!;
      afterRestart = turnSource({ agentId: first.agentId, conversation: first.conversation!, inbound: [], requested: true, unrequested: false, isFork: false,
        lineage: { id: onDisk.id, participants: [{ agent: first.source!.parent!.agentId, conversation: first.source!.parent!.conversation }, { agent: first.agentId, conversation: first.conversation! }] },
        delegations: onDisk.delegations, resumed: [open.id] });
      release();
      await bus.idle();
    },
  });
  try {
    const rows = usage.everything().rows, bob = rows.filter(row => row.agentName === "Bob"), mine = rows.filter(row => row.agentName === "Ada" && row.source?.role === "main"), first = mine[0]!;
    assert.deepEqual([first.source?.origin, first.source?.role, first.source?.execution], ["request", "main", undefined]);
    assert.ok(bob.every(row => row.source?.role === "colleague" && row.source.root === first.source!.root && row.source.parent?.agentId === first.agentId), JSON.stringify(bob[0]?.source));
    assert.deepEqual(usageReport(factsOf(rows, world, "when"), selection, "origin", world, false).groups.map(row => row.value), ["request"]);

    // Two delegations to one colleague in one request are two executions, each the message that asked.
    const asked = [...new Set(bob.map(row => row.source!.execution))];
    assert.equal(asked.length, 2, JSON.stringify(bob.map(row => row.source)));
    assert.ok(asked.every(id => typeof id === "string" && id.length > 0));
    const [price, tax] = asked.map(id => bob.filter(row => row.source!.execution === id));
    // A fork and a colleague started by one turn both name that turn, and each its own tool call in it.
    const forked = rows.find(row => row.source?.role === "fork")!.source!;
    assert.match(forked.execution ?? "", /^pw-/);
    assert.deepEqual([forked.turn, forked.step], [first.turnId, called.get("Fork")]);
    assert.deepEqual([price![0]!.source!.turn, price![0]!.source!.step], [first.turnId, called.get("What is the price?")]);
    assert.notEqual(called.get("Fork"), called.get("What is the price?"));
    // The second was asked by a later turn of Ada's, and says that turn.
    const later = tax![0]!.source!;
    assert.ok(later.turn !== first.turnId && mine.some(row => row.turnId === later.turn), JSON.stringify(later));
    assert.equal(later.step, called.get("And the tax?"));
    // Read back from disk while that delegation was open, it is the same execution from the same tool call; and so is the fork's record.
    assert.deepEqual([afterRestart?.execution, afterRestart?.turn, afterRestart?.step, afterRestart?.role], [later.execution, later.turn, later.step, "colleague"]);
    const kept = new ForkEvents(forksAt).get(forked.execution!);
    assert.deepEqual(kept?.by, { turnId: first.turnId, step: called.get("Fork") });
  } finally { episode.cleanup(); }
});

test("a request taken up again after a restart is the same piece of work: the new turn has an id of its own and the request's root", async () => {
  const usage = new UsageLog(join(tempDir("usage-source-"), "usage.jsonl"));
  let interrupt: (() => void) | undefined;
  const episode = await runEpisode({
    team: [{ name: "Ada" }], says: [], usage, script: () => {
      interrupt?.();
      interrupt = undefined;
      return { say: "Working on it." };
    },
    drive: async ({ bus, frontId, say }) => {
      const attention = bus.workAttention!;
      interrupt = () => attention.settle(attention.get(frontId, "main")!, "waiting", "execution interrupted", "interrupted");
      await say("Find the price.");
      assert.equal(attention.get(frontId, "main")?.wait, "interrupted");
      const first = usage.everything().rows[0]!;
      // As the orchestrator queues it (resumeInterrupted): in the person's place, and not from a person.
      bus.sendFromUser(frontId, "The host restarted while you were working. Carry on.", { execution: { kind: "derived", source: "resume", id: first.turnId! }, synthetic: true, steerable: false,
        resumeOf: { id: first.turnId!, attempt: 2, workId: first.source!.root! } });
      await bus.runExclusive(frontId, {});
    },
  });
  try {
    const rows = usage.everything().rows, facts = factsOf(rows, world, "when"), { totals, groups } = usageReport(facts, selection, "origin", world, false);
    assert.equal(new Set(rows.map(row => row.turnId)).size, 2, "a continuation is a turn of its own, and its use is new use");
    assert.deepEqual([totals.works, totals.starts, groups.map(row => row.value)], [1, 2, ["request"]]);
  } finally { episode.cleanup(); }
});

test("a turn that takes in a message of other work is shared from there; a scheduled nudge nobody asked for is the agent's own", () => {
  const base = { agentId: "ada", conversation: "main", requested: false, unrequested: true, isFork: false, lineage: { id: "w1", participants: [{ agent: "ada", conversation: "main" }] } };
  const own = turnSource({ ...base, inbound: [] });
  assert.deepEqual(own, { origin: "proactive", root: "w1", role: "main" });
  // A colleague's result for a request set aside, come back while the conversation is on another: signed by the host, and the request's.
  const late = { noticeOf: "ask-1", execution: { kind: "host", source: "notice" }, fromId: "system" } as never;
  assert.deepEqual(turnSource({ ...base, inbound: [late] }), { origin: "request", root: "ask-1", role: "main" });
  const two = turnSource({ ...base, inbound: [late, { work: { id: "ask-2" } } as never, { work: { id: "ask-2" } } as never] });
  assert.deepEqual([two.origin, two.works], ["shared", ["ask-1", "ask-2"]], "and it says which, by the ids its messages carry");
  assert.equal(turnSource({ ...base, inbound: [{ jobBatch: {}, fromId: "system" } as never] }).origin, undefined, "a job's end that names no work is not called anybody's");
  // A colleague's turn is the delegation its opening messages are, by id: one opened by two, or by none on record, names neither.
  const asked = (id: string) => ({ id, request: "w1", from: "ada", to: "bob", by: { turnId: `turn-${id}`, step: `call-${id}` } });
  const bob = { ...base, agentId: "bob", requested: true, unrequested: false, lineage: { id: "w1", participants: [...base.lineage.participants, { agent: "bob", conversation: "main" }] }, delegations: [asked("m1"), asked("m2")] };
  const opened = (...ids: string[]) => turnSource({ ...bob, inbound: ids.map(id => ({ id, work: { id: "w1" } }) as never) });
  assert.deepEqual(opened("m2"), { origin: "request", root: "w1", role: "colleague", parent: { agentId: "ada", conversation: "main" }, execution: "m2", turn: "turn-m2", step: "call-m2" });
  assert.deepEqual([opened("m1", "m2").execution, opened("m3").execution, opened("m3").turn], [undefined, undefined, undefined]);
  assert.deepEqual(turnSource({ ...bob, inbound: [], resumed: ["m1"] }).execution, "m1", "the turn that goes on after a restart is the one that was cut");
  // One recorded before a delegation kept who asked it is that execution, with no tool call on record; a row with neither says neither.
  assert.deepEqual(turnSource({ ...bob, delegations: [{ id: "m1", request: "w1", from: "ada", to: "bob" }], inbound: [{ id: "m1", work: { id: "w1" } } as never] }).turn, undefined);
  const sources = new TurnSources();
  sources.open("t1", own);
  sources.join("t1", [{ work: { id: "w1" } } as never]);
  assert.equal(sources.of("t1")?.origin, "proactive", "more of the same work is still that work");
  sources.join("t1", [{ work: { id: "w2" } } as never]);
  sources.join("t1", [{ work: { id: "w3" } } as never, { work: { id: "w2" } } as never, { jobBatch: {} } as never]);
  assert.deepEqual([sources.of("t1")?.origin, sources.of("t1")?.works], ["shared", ["w1", "w2", "w3"]], "what it was on, and each work that joined, once");
  // A call made beside a turn's rounds is written with that turn's id and source; one made between turns has neither, and none is guessed.
  const log = new UsageLog(join(tempDir("usage-source-"), "usage.jsonl")), beside = { agentId: "ada", agentName: "Ada", provider: "p", model: "m", usage: { input_tokens: 4, output_tokens: 1 } };
  log.sources.open("t9", { origin: "request", root: "ask-9", role: "main" });
  for (const kind of ["summarize", "memory", "review"] as const) log.recordAside({ ...beside, kind, turnId: "t9", conversation: "main" });
  log.recordAside({ ...beside, kind: "memory" });
  assert.deepEqual(log.everything().rows.map(row => [row.kind, row.turnId, row.source?.root]),
    [["summarize", "t9", "ask-9"], ["memory", "t9", "ask-9"], ["review", "t9", "ask-9"], ["memory", undefined, undefined]]);
  assert.deepEqual(usageLabels({ AGENTBOX_USAGE_ENV: " dev ", AGENTBOX_USAGE_ARM: "", OTHER: "x" }), { env: "dev" });
});
