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
import { TurnSources, turnSource, usageLabels } from "./usage-source.ts";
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
    assert.equal(main.within.tokens, usageReport(facts, selection, "origin", world, false).totals.tokens);
    assert.equal(main.within.tokens, main.own.tokens + fork.own.tokens);
  } finally { episode.cleanup(); }
});

test("a person's request handed to a colleague stays the person's, with the colleague under whoever asked", async () => {
  const usage = new UsageLog(join(tempDir("usage-source-"), "usage.jsonl"));
  const script: Script = ({ agent, messages }) => {
    if (agent === "Bob") return { say: "The price is $9." };
    return JSON.stringify(messages).includes("SendToAgent") ? { say: "Asked Bob." } : { call: "SendToAgent", input: { target_id: "Bob", message: "What is the price?" } };
  };
  const episode = await runEpisode({ team: [{ name: "Ada" }, { name: "Bob" }], says: ["Find the price, Bob knows."], usage, script });
  try {
    const rows = usage.everything().rows, bob = rows.filter(row => row.agentName === "Bob"), ada = rows.find(row => row.agentName === "Ada")!;
    assert.ok(bob.length > 0);
    assert.deepEqual([ada.source?.origin, ada.source?.role], ["request", "main"]);
    assert.ok(bob.every(row => row.source?.role === "colleague" && row.source.root === ada.source!.root && row.source.parent?.agentId === ada.agentId), JSON.stringify(bob[0]?.source));
    assert.deepEqual(usageReport(factsOf(rows, world, "when"), selection, "origin", world, false).groups.map(row => row.value), ["request"]);
  } finally { episode.cleanup(); }
});

test("a request taken up again after a restart is the same piece of work: the new turn has an id of its own and the request's root", async () => {
  const usage = new UsageLog(join(tempDir("usage-source-"), "usage.jsonl"));
  const episode = await runEpisode({
    team: [{ name: "Ada" }], says: [], usage, script: () => ({ say: "Working on it." }),
    drive: async ({ bus, frontId, say }) => {
      await say("Find the price.");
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
  assert.equal(turnSource({ ...base, inbound: [late, { work: { id: "ask-2" } } as never] }).origin, "shared");
  assert.equal(turnSource({ ...base, inbound: [{ jobBatch: {}, fromId: "system" } as never] }).origin, undefined, "a job's end that names no work is not called anybody's");
  const sources = new TurnSources();
  sources.open("t1", own);
  sources.join("t1", [{ work: { id: "w1" } } as never]);
  assert.equal(sources.of("t1")?.origin, "proactive", "more of the same work is still that work");
  sources.join("t1", [{ work: { id: "w2" } } as never]);
  assert.equal(sources.of("t1")?.origin, "shared");
  assert.deepEqual(usageLabels({ AGENTBOX_USAGE_ENV: " dev ", AGENTBOX_USAGE_ARM: "", OTHER: "x" }), { env: "dev" });
});
