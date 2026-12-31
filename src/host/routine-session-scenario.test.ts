import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A routine's own conversation, on the real stack with a scripted model (docs/43): two routines
 * firing every 10 and 15 minutes, and one that reports to a chat.
 *
 * `npm test` simulates one day of them (240 real turns, 40 replaced stretches): a test file has 30
 * seconds under the loaded suite, and the week docs/117 §5 describes is 1,680 turns. Everything
 * asserted is a bound per stretch, so a day shows it; `ROUTINE_SCENARIO_DAYS=7` runs the week.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deliverMainReport } from "./routine-main.ts";
import type { AgentBus } from "../agents/bus.ts";
import { conversationIdle } from "../agents/conversation-idle.ts";
import { type AgentRegistry, conversationIdFor } from "../agents/registry.ts";
import { runEpisode, type Script } from "./scenario.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

// ── 2026-12-03, the main conversation two routines wore out (INV-2641, docs/117 §3.1) ────────
//
// Two routines, every 10 and every 15 minutes, ran for three days in the conversation a person had given work in:
// 6,631 entries and 71 summaries later the agent could say nothing of that work, and a run with nothing to do cost
// 286,000 tokens. Each routine now has a conversation of its own, the host hands every run its record, and that
// conversation is replaced — never summarised — once it holds a few runs.

/** The orchestrator's routine runner over an episode's bus and registry: the real `runRoutine`, the real scheduler, a chat door that records. */
async function routineWorld(world: { bus: AgentBus; registry: AgentRegistry; frontId: string }, dir: string, routines: () => readonly Record<string, unknown>[]) {
  const { Scheduler } = await import("./schedule.ts");
  const { runRoutine } = await import("./scenario-routine.ts");
  const { RoutineResultLedger } = await import("./routine-resolve.ts");
  const ledger = new RoutineResultLedger(join(dir, "routine-results.jsonl")), pushed: { chat: string; text: string }[] = [], pending: Promise<unknown>[] = [];
  const host = (registry: AgentRegistry): import("./routine-run.ts").RoutineRunHost => ({
    mainReport: (id, text, report) => deliverMainReport(registry, id, text, { report, tasksFile: join(dir, "tasks.jsonl"), mode: "single-machine", owner: undefined, secrets: [], notify: undefined, log: () => {} }),
    registry, bus: world.bus, usage: { spentByTurns: () => 0 },
    prompt: (agent, text, options) => world.registry.withContext(agent, options.conversation ?? "main", async () => {
      world.bus.sendFromUser(agent, text, fixtureAdmission(options));
      await world.bus.runExclusive(agent, { userDriven: true, conversation: options.conversation ?? "main" });
    }),
    settleIn: (agentId, conversation) => conversationIdle(world.bus, agentId, conversation),
    delivery: () => ({ ledger, recentChat: () => [], deliverToChat: async (chat, text) => { pushed.push({ chat, text }); return { delivered: true }; } }),
  });
  /** A host process: the scheduler reads the run list back from disk, and nothing in memory is carried over. */
  const help: string[] = [];
  const start = (registry: AgentRegistry = world.registry) => new Scheduler({
    requestHelp: (key, agent, kind) => { help.push([key, agent, kind].join("/")); },
    due: async () => routines() as never,
    run: (agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, _urgency, token) => {
      const run = runRoutine(host(registry), { agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, run: token });
      pending.push(run.catch(() => {}));
      return run;
    },
    defaultAgent: () => world.frontId,
    path: join(dir, "schedules.jsonl"),
  });
  /** Everything a tick started has ended and is on the run list. */
  const settled = async () => { while (pending.length > 0) await Promise.all(pending.splice(0)); await new Promise(resolve => setImmediate(resolve)); };
  return { start, settled, pushed, help };
}

const DAYS = Number(process.env.ROUTINE_SCENARIO_DAYS ?? 1);

test("two routines every 10 and 15 minutes leave the main conversation to its person, each keeps a cursor across runs and a restart, and neither is ever summarised (INV-2641)", { timeout: 120_000 }, async () => {
  const { mock } = await import("node:test");
  const { parseSchedule } = await import("./schedule.ts");
  const { routineConversation, SESSION_RUNS, SESSION_ENTRIES } = await import("./routine-session.ts");
  const { AgentRegistry: Registry } = await import("../agents/registry.ts");
  const dir = tempDir("agentbox-routine-week-");
  const MINUTE = 60_000, start = Date.parse("2026-12-07T00:00:00Z");
  mock.timers.enable({ apis: ["Date"], now: start });
  const every = (spec: string) => { const parsed = parseSchedule(spec); assert.ok("schedule" in parsed); return parsed.schedule; };
  const routines = [
    { slug: "inbox-watch", name: "Inbox watch", path: "/home/box/work/skills/inbox-watch/SKILL.md", schedule: every("@every 10m"), whenIdle: "run" },
    { slug: "queue-check", name: "Queue check", path: "/home/box/work/skills/queue-check/SKILL.md", schedule: every("@every 15m"), whenIdle: "run" },
  ];
  // What each kind of turn was sent: a watch run's cursor as its prompt showed it, an idle check's request in characters.
  const cursors: number[] = [], idle: number[] = [], unexpected: string[] = [];
  let lastDay = "";
  const script: Script = ({ system, messages }) => {
    const last = JSON.stringify(messages.at(-1)?.content ?? ""), all = JSON.stringify(messages);
    const opening = JSON.stringify(messages.findLast(message => message.role === "user" && JSON.stringify(message.content).includes("[scheduled]"))?.content ?? "");
    if (opening.includes("Inbox watch") && all.includes("[scheduled]") && !all.includes("first-day")) {
      if (last.includes("tool_result")) return { say: "Nothing new in the inbox." };
      const cursor = Number(/\*\*cursor\*\*[^\n]*?: (\d+)/.exec(system)?.[1] ?? 0);
      cursors.push(cursor);
      return { call: "Checkpoint", input: { name: "cursor", value: String(cursor + 1), partial: false } };
    }
    if (opening.includes("Queue check") && !all.includes("first-day")) { idle.push(system.length + all.length); return { say: "Queue is empty." }; }
    if (all.includes("where does the first-day task stand")) { lastDay = all; return { say: "The Q1 outline: sections one and two are drafted." }; }
    if (all.includes("first-day task")) return { say: "On it: the Q1 report outline." };
    unexpected.push(all.slice(0, 200));
    return { say: "?" };
  };
  let result: Awaited<ReturnType<typeof runEpisode>> | undefined;
  try {
    result = await runEpisode({
      team: [{ name: "Nova" }], says: [], script, maxRounds: 10_000,
      drive: async ({ bus, registry, frontId, say }) => {
        const world = await routineWorld({ bus, registry, frontId }, dir, () => routines);
        let scheduler = world.start();
        const sessions = routines.map(routine => routineConversation(routine.slug));
        const longest = [0, 0];
        const until = async (from: number, to: number) => {
          for (let minute = from; minute < to; minute += 5) {
            mock.timers.setTime(start + minute * MINUTE);
            await scheduler.tick();
            await world.settled();
            sessions.forEach((conversation, i) => { longest[i] = Math.max(longest[i]!, registry.readTranscript(frontId, conversation).length); });
          }
        };
        await until(0, 60);
        await say("Here is the first-day task: draft the Q1 report outline. It is the main thing this week.");
        const main = registry.readTranscript(frontId).length;
        assert.ok(main > 0);
        const total = DAYS * 1440, restart = Math.floor((total * 3) / 7 / 60) * 60 + 20;
        await until(60, restart);

        // The host restarts part of the way through: a new scheduler over the run list on disk, a new registry over the same files.
        const before = { session: registry.readTranscript(frontId, sessions[0]).length, cursor: cursors.at(-1)!, epoch: registry.contextStore(frontId, sessions[0]).current().epoch };
        scheduler = world.start(new Registry(registry.root));
        await until(restart, restart + 5);
        assert.equal(cursors.at(-1), before.cursor + 1, "after a restart the next run reads the cursor the run before it wrote");
        assert.equal(registry.contextStore(frontId, sessions[0]).current().epoch, before.epoch, "in the same conversation, not a new one");
        assert.ok(registry.readTranscript(frontId, sessions[0]).length > before.session, "which went on from where it was");
        assert.equal(scheduler.runs("inbox-watch", 1)[0]?.conversation, sessions[0], "and is the one its run list points a person to");
        await until(restart + 5, total);

        assert.equal(registry.readTranscript(frontId).length, main, "all those runs added nothing to the main conversation");
        assert.deepEqual([cursors.length, idle.length], [total / 10, total / 15], "every window of both routines ran");
        assert.deepEqual(cursors, cursors.map((_, run) => run), "each watch run read the cursor the one before it wrote: none lost at a restart or when the conversation was replaced");
        const perRun = [4, 2]; // a trigger, the checkpoint call and its result, the reply; a trigger and the reply
        for (const [i, entries] of longest.entries()) assert.ok(entries <= SESSION_RUNS * perRun[i]! && entries < SESSION_ENTRIES, `${sessions[i]} never held more than ${SESSION_RUNS} runs (${entries} entries)`);
        // Its first run is sent an empty conversation; no later one is sent more than that plus the few runs a stretch holds.
        assert.ok(Math.max(...idle) < idle[0]! + 10_000, `a run with nothing to do is sent a request under a fixed size throughout: ${idle[0]} characters at first, never over ${Math.max(...idle)}`);
        assert.equal(Math.max(...idle), Math.max(...idle.slice(0, 2 * SESSION_RUNS)), "and the largest was already reached by the second stretch: nothing accumulates after it");
        for (const [i, conversation] of sessions.entries()) {
          const kept = registry.readAllContextTranscripts(frontId, conversation) as { kind?: string }[];
          assert.equal(kept.filter(entry => entry.kind === "summary").length, 0, "no stretch of a routine's conversation was ever summarised");
          assert.equal(registry.contextStore(frontId, conversation).current().epoch, Math.ceil([cursors.length, idle.length][i]! / SESSION_RUNS) - 1, `it was replaced every ${SESSION_RUNS} runs, and every stretch is still on record`);
        }
        assert.deepEqual(registry.listConversations(frontId).map(row => row.id), ["main"], "a routine's conversation is not in the list of the agent's conversations");

        await say("Some time on: where does the first-day task stand?");
        assert.match(lastDay, /draft the Q1 report outline/, "at the end the agent still has the first day's task in front of it, word for word");
        assert.doesNotMatch(lastDay, /\[scheduled\]|Queue is empty|Nothing new in the inbox/, "and none of a routine's rounds");
      },
    });
    assert.deepEqual(unexpected, [], "every model call was a turn of a routine or of the person: no summariser was ever asked");
    assert.deepEqual(result.score.refusals, []);
  } finally {
    mock.timers.reset();
    result?.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a routine that reports to a chat runs in its own conversation: the chat is sent every result and its conversation gains nothing (INV-2641)", async () => {
  const { routineConversation } = await import("./routine-session.ts");
  const chat = "feishu:oc_ops", chatConversation = conversationIdFor(chat), session = routineConversation("morning-brief");
  const dir = tempDir("agentbox-routine-chat-");
  let briefs = 0;
  const script: Script = ({ messages }) => {
    if (JSON.stringify(messages).includes("[scheduled]")) {
      if (!JSON.stringify(messages.at(-1)?.content ?? "").includes("Routine outcome recorded")) {
        return { call: "ReportRoutineOutcome", input: { outcome: "done", summary: "brief ready" } };
      }
      briefs += 1;
      return { say: `Brief ${briefs}: 1) standup at ten 2) the overdue invoice` };
    }
    return { say: "Morning." };
  };
  const result = await runEpisode({
    team: [{ name: "Nova" }], says: [], script,
    drive: async ({ bus, registry, frontId }) => {
      const { parseSchedule } = await import("./schedule.ts");
      const parsed = parseSchedule("@every 1d");
      assert.ok("schedule" in parsed);
      const world = await routineWorld({ bus, registry, frontId }, dir, () => [{ slug: "morning-brief", name: "Morning brief", path: "/home/box/work/skills/morning-brief/SKILL.md", schedule: parsed.schedule, deliver: chat, deliverWhen: "always", whenIdle: "run" }]);
      const scheduler = world.start();
      bus.sendFromUser(frontId, "good morning", fixtureAdmission({ conversation: chatConversation }));
      await bus.runExclusive(frontId, { userDriven: true, conversation: chatConversation });
      const before = registry.readTranscript(frontId, chatConversation).length;
      for (let run = 0; run < 2; run++) { assert.deepEqual(await scheduler.runNow("morning-brief"), { ok: true }); await world.settled(); }

      assert.deepEqual(world.pushed, [1, 2].map(n => ({ chat, text: `Brief ${n}: 1) standup at ten 2) the overdue invoice` })), "the chat is sent each result, as before");
      assert.equal(registry.readTranscript(frontId, chatConversation).length, before, "and its conversation holds nothing of the runs: no trigger, no tool round, no reply");
      assert.equal(registry.readTranscript(frontId).length, 0, "nor does the main conversation");
      assert.equal((registry.readTranscript(frontId, session) as { text?: string }[]).filter(entry => entry.text?.startsWith("[scheduled]")).length, 2, "the runs are in the routine's own conversation");
      assert.deepEqual(scheduler.runs("morning-brief").map(run => [run.outcome, run.said, run.conversation]), [2, 1].map(n => ["done", `Brief ${n}: 1) standup at ten 2) the overdue invoice`, session]), "and its run list says what each reported and where to read it");
      const openings = (registry.readTranscript(frontId, session) as { text?: string }[]).filter(entry => entry.text?.startsWith("[scheduled]"));
      assert.match(JSON.stringify(openings.at(-1)), /\[run record\][^"]*Its last run, newest first:\\n- [^"]*: done \[policy /, "which the second run was told when it opened");
    },
  });
  try { assert.deepEqual(result.score.refusals, []); } finally { result.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

test("a read-only delegation can reach a human without any chat or approval tools", async () => {
  const dir = tempDir("routine-help-");
  await runEpisode({
    team: [{ name: "Nova" }], says: [],
    script: ({ offered, messages }) => {
      assert.ok(offered.includes("ReportRoutineOutcome"));
      for (const name of ["AskUser", "AskSecret", "SendRoutineMessage", "Tell"]) assert.ok(!offered.includes(name));
      if (JSON.stringify(messages.at(-1)).includes("Routine outcome recorded")) return { say: "private diagnostic" };
      return { call: "ReportRoutineOutcome", input: { outcome: "blocked", needsHuman: "credential" } };
    },
    drive: async ({ bus, registry, frontId }) => {
      const { parseSchedule } = await import("./schedule.ts");
      const parsed = parseSchedule("@every 1d");
      assert.ok("schedule" in parsed);
      const world = await routineWorld({ bus, registry, frontId }, dir, () => [{
        slug: "sync", name: "Sync", path: "/home/box/work/skills/sync/SKILL.md", schedule: parsed.schedule,
        deliver: "feishu:oc_customer", deliverWhen: "always", allowedTools: ["read_file"], whenIdle: "run",
      }]);
      const scheduler = world.start();
      assert.deepEqual(await scheduler.runNow("sync"), { ok: true });
      await world.settled();
      assert.deepEqual(world.help, ["sync/" + frontId + "/credential"]);
      assert.deepEqual(world.pushed, []);
      assert.equal(scheduler.runs("sync")[0]?.outcome, "blocked");
    },
  });
});

test("only explicit skill settings select the host sender across a real scheduler turn", async () => {
  const { parseSkillFile, skillFrom } = await import("./skills.ts");
  const { routinesOf } = await import("./routine-kinds.ts");
  for (const [header, expected, restricted] of [["", false, false], ["outbound: send_alert:feishu:oc_ops", true, false],
    ["allowed-tools: Fork", false, false], ["", false, true], ["handling: read-only\nallowed-tools: WebFetch, Fork, write_file", false, false],
    ["outbound: send_alert:feishu:oc_ops\nallowed-tools: bash", false, false], ["allowed-tools: bash, SendRoutineMessage", true, false]] as const) {
    const parsed = skillFrom("sync", parseSkillFile("---\nname: Sync\ndescription: Check service\nschedule: @every 15m\n" + header + "\n---\nUse the configured service client."));
    assert.ok("skill" in parsed);
    const [schedule] = routinesOf("default", [parsed.skill]).scheduled;
    assert.ok(schedule);
    const dir = tempDir("sender-scope-");
    const observations: string[][] = [];
    const policies: string[] = [];
    const episode = await runEpisode({
      team: [{ name: "Nova", ...(restricted ? { tools: ["ReportRoutineOutcome", "read_file"] } : {}) }], says: [],
      script: ({ offered, messages, system }) => {
        policies.push(system);
        observations.push(offered);
        if (JSON.stringify(messages.at(-1)).includes("Routine outcome recorded")) return { say: "no external action" };
        return { call: "ReportRoutineOutcome", input: { outcome: "noop", reason: "no changes" } };
      },
      drive: async ({ bus, registry, frontId }) => {
        const world = await routineWorld({ bus, registry, frontId }, dir, () => [{ ...schedule, boxId: undefined }]);
        assert.deepEqual(await world.start().runNow("sync"), { ok: true });
        await world.settled();
        assert.deepEqual(world.pushed, []);
      },
    });
    episode.cleanup();
    assert.ok(observations.length);
    for (const policy of policies) {
      assert.equal(policy.includes("Host-managed routes"), !!schedule.hostOutbound, header);
      assert.equal(policy.includes("No host route binding at admission"), !schedule.hostOutbound, header);
    }
    for (const offered of observations) {
      assert.equal(offered.includes("SendRoutineMessage"), expected, header);
      assert.equal(offered.includes("Fork"), !restricted && (schedule.allowedTools?.includes("Fork") ?? true), header + JSON.stringify(offered));
      if (header.includes("read-only")) {
        assert.ok(offered.includes("WebFetch"));
        assert.ok(!offered.includes("write_file"));
      }
    }
  }
});

test("a scheduled peer inherits only the intersection and cannot launch on an unapproved route", async () => {
  const { parseSchedule } = await import("./schedule.ts");
  const parsed = parseSchedule("@every 1d");
  assert.ok("schedule" in parsed);
  const dir = tempDir("routine-peer-");
  let sent = false, attempts = 0, reported = false;
  let peerDone!: () => void;
  const peerFinished = new Promise<void>(resolve => { peerDone = resolve; });
  const reports: string[] = [], launched: string[] = [], rosters: string[][] = [];
  const episode = await runEpisode({
    team: [{ name: "Nova" }, { name: "Rex", tools: ["bash", "read_file", "write_file"] }], says: [],
    shell: async command => { launched.push(command); return { stdout: "", stderr: "", exit_code: 0, timed_out: false }; },
    script: async ({ agent, offered, messages }) => {
      if (agent === "Rex") {
        rosters.push(offered);
        if (!attempts++) return { call: "bash", input: { command: "opaque", network: true } };
        reports.push(JSON.stringify(messages.at(-1)));
        peerDone();
        return { say: "Review complete." };
      }
      if (!sent) {
        sent = true;
        return { call: "SendToAgent", input: { target_id: "Rex", message: "Check the records", expect_result: false } };
      }
      await peerFinished;
      if (!reported) {
        reported = true;
        return { call: "ReportRoutineOutcome", input: { outcome: "done" } };
      }
      return { say: "Recorded." };
    },
    drive: async ({ bus, registry, frontId }) => {
      const world = await routineWorld({ bus, registry, frontId }, dir, () => [{
        slug: "sync", name: "Sync", path: "/home/box/work/skills/sync/SKILL.md", schedule: parsed.schedule,
        hostOutbound: true, allowedTools: ["SendToAgent", "bash", "read_file", "Fork"], whenIdle: "run",
      }]);
      const scheduler = world.start();
      assert.deepEqual(await scheduler.runNow("sync"), { ok: true });
      await world.settled();
      await conversationIdle(bus, registry.resolve("Rex").id, "main");
      assert.equal(scheduler.runs("sync")[0]?.outcome, "blocked");
      assert.match(scheduler.runs("sync")[0]?.reason ?? "", /could not be verified/);
    },
  });
  episode.cleanup();
  assert.ok(rosters.length && rosters.every(row => row.includes("read_file") && !row.includes("Fork") && !row.includes("write_file")));
  assert.match(reports.join(""), /could not be verified/);
  assert.deepEqual(launched, []);
});

test("an in-app edition reaches main once without routing the private run to a channel", async () => {
  const dir = tempDir("routine-main-");
  const result = await runEpisode({
    team: [{ name: "Nova" }], says: [],
    script: ({ messages }) => JSON.stringify(messages.at(-1)).includes("Routine outcome recorded")
      ? { say: "Seven orders shipped." }
      : { call: "ReportRoutineOutcome", input: { outcome: "done", summary: "report ready" } },
    drive: async ({ bus, registry, frontId }) => {
      const { parseSchedule } = await import("./schedule.ts");
      const parsed = parseSchedule("@every 1d");
      assert.ok("schedule" in parsed);
      const world = await routineWorld({ bus, registry, frontId }, dir, () => [
        { slug: "shipping", name: "Shipping", path: "/home/box/work/skills/shipping/SKILL.md", schedule: parsed.schedule,
          deliver: "main", deliverWhen: "always", whenIdle: "run" },
      ]);
      const scheduler = world.start();
      assert.deepEqual(await scheduler.runNow("shipping"), { ok: true });
      await world.settled();
      assert.equal(scheduler.runs("shipping")[0]?.outcome, "done");
      assert.deepEqual(world.pushed, []);
      const main = registry.readTranscript(frontId) as { text: string }[];
      assert.deepEqual(main.map(row => row.text), ["Seven orders shipped."]);
      const { RoutineResultLedger } = await import("./routine-resolve.ts");
      const ledger = new RoutineResultLedger(join(dir, "routine-results.jsonl"));
      assert.equal(ledger.lastFor("shipping")?.delivered, true);
      assert.equal(ledger.lastFor("shipping", { agentId: "another", deliver: "main" }), undefined);
      assert.equal(world.start().runs("shipping")[0]?.outcome, "done");
      assert.equal(registry.readTranscript(frontId).length, 1);
    },
  });
  try { assert.deepEqual(result.score.refusals, []); } finally { result.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

test("a missing outcome gets one declaration-only round without rewriting the saved report or repeating work", async () => {
  for (const answer of ["done", "prose", "wrong-tool", "blocked"]) {
    let calls = 0;
    const dir = tempDir("routine-close-");
    const episode = await runEpisode({
      team: [{ name: "Rae" }], says: [],
      script: ({ offered }) => {
        if (++calls === 1) return { say: "Five orders are ready." };
        assert.deepEqual(offered, ["ReportRoutineOutcome"]);
        if (answer === "prose") return { say: "Replace the report." };
        if (answer === "wrong-tool") return { call: "bash", input: { command: "echo should-never-run" } };
        return { call: "ReportRoutineOutcome", input: { outcome: answer, reason: "Order count checked" } };
      },
      drive: async ({ bus, registry, frontId }) => {
        const { parseSchedule } = await import("./schedule.ts");
        const parsed = parseSchedule("@daily");
        assert.ok("schedule" in parsed);
        const world = await routineWorld({ bus, registry, frontId }, dir, () => [
          { slug: "orders", name: "Orders", path: "/home/box/work/skills/orders/SKILL.md", schedule: parsed.schedule,
            deliver: "main", deliverWhen: "always", whenIdle: "run" },
        ]);
        const scheduler = world.start();
        await scheduler.runNow("orders");
        await world.settled();
        assert.equal(calls, 2);
        assert.equal(scheduler.runs("orders")[0]?.outcome, answer === "done" || answer === "blocked" ? answer : "unreported");
        assert.deepEqual(world.pushed, []);
        assert.deepEqual((registry.readTranscript(frontId) as { text: string }[]).map(row => row.text),
          answer === "done" ? ["Five orders are ready."] : []);
      },
    });
    try { assert.deepEqual(episode.score.refusals, []); } finally { episode.cleanup(); rmSync(dir, { recursive: true, force: true }); }
  }
});

test("a blocked scheduled report gives its owner one status across restart and keeps the draft private", async () => {
  const dir = tempDir("routine-owner-status-");
  const result = await runEpisode({
    team: [{ name: "Nova" }], says: [],
    script: ({ messages }) => JSON.stringify(messages.at(-1)).includes("Routine outcome recorded")
      ? { say: "private diagnostic" }
      : { call: "ReportRoutineOutcome", input: { outcome: "blocked", needsHuman: "credential" } },
    drive: async ({ bus, registry, frontId }) => {
      const { parseSchedule } = await import("./schedule.ts");
      const parsed = parseSchedule("@every 1h");
      assert.ok("schedule" in parsed);
      const world = await routineWorld({ bus, registry, frontId }, dir, () => [{
        slug: "inventory", name: "Inventory", path: "/home/box/work/skills/inventory/SKILL.md", schedule: parsed.schedule,
        deliver: "main", deliverWhen: "always", whenIdle: "run",
      }]);
      const scheduler = world.start();
      await scheduler.tick();
      await world.settled();
      assert.equal(scheduler.runs("inventory")[0]?.outcome, "blocked");
      assert.deepEqual(world.help, ["inventory/" + frontId + "/credential"]);
      await world.start().tick();
      await world.settled();
      assert.deepEqual(world.pushed, []);
      const main = registry.readTranscript(frontId) as { text: string }[];
      assert.equal(main.length, 1);
      assert.match(main[0]!.text, /inventory/);
      assert.doesNotMatch(main[0]!.text, /diagnostic/);
    },
  });
  result.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

for (const tool of ["read_file", "write_file"]) test(`main can use a full Markdown ${tool} and fall back without a stale file`, async () => {
  const { readSent } = await import("./task-deliverables.ts");
  const { toDisplayEntries } = await import("../web/transcript.ts");
  const { RoutineResultLedger } = await import("./routine-resolve.ts");
  const dir = tempDir("edition-"), path = "/home/box/work/edition.md", report = "订单 [order](https://example.org/7).\n";
  const progress = { object: "a".repeat(64), version: 2, remaining: 7 };
  const side = "/home/box/work/progress.json";
  let step = -1;
  const result = await runEpisode({
    team: [{ name: "Nova" }], says: [], files: { [path]: tool === "read_file" ? report : "old", [side]: JSON.stringify({ reviewProgress: progress }) },
    script: () => {
      switch (step++) {
        case -1: return { call: "read_file", input: { path: side } };
        case 0: return { call: tool, input: tool === "read_file" ? { path } : { path, content: report, overwrite: true } };
        case 1:
        case 3: return { call: "ReportRoutineOutcome", input: { outcome: "done", mainReport: path } };
        case 2: return { say: "Short rewrite without the link." };
        default: return { say: "Next window." };
      }
    },
    drive: async ({ bus, registry, frontId }) => {
      const { parseSchedule } = await import("./schedule.ts");
      const parsed = parseSchedule("@every 1d");
      assert.ok("schedule" in parsed);
      const world = await routineWorld({ bus, registry, frontId }, dir, () => [
        { slug: "digest", name: "Digest", path: "/home/box/work/skills/digest/SKILL.md", schedule: parsed.schedule,
          deliver: "main", deliverWhen: "always", allowedTools: ["read_file", "write_file"], whenIdle: "run" },
      ]);
      const scheduler = world.start();
      const ledger = new RoutineResultLedger(join(dir, "routine-results.jsonl"));
      for (let i = 0; i < 2; i++) {
        assert.deepEqual(await scheduler.runNow("digest"), { ok: true });
        await world.settled();
        const observed = scheduler.reviewRuns("digest")[0]?.followup;
        assert.deepEqual(observed?.progress, i === 0 ? progress : undefined);
        assert.equal(observed?.main, "report");
        assert.equal(scheduler.runs("digest")[0]?.followup, undefined);
        const delivered = ledger.lastFor("digest");
        assert.equal(delivered?.delivered, true);
        const receipt = delivered.reportFile;
        const row = toDisplayEntries(registry.readTranscript(frontId), []).at(-1);
        assert.ok(row?.kind === "text");
        if (i === 0) {
          assert.equal(row.text.trim(), report.trim());
          assert.ok(receipt?.status === "saved");
          assert.equal(row.files?.[0]?.sha256, receipt.sha256);
          const store = join(dir, "tasks.jsonl");
          assert.equal(readSent(store, frontId, "main", receipt.sha256)?.toString(), report);
          assert.equal(readSent(store, frontId, "other", receipt.sha256), undefined);
          assert.equal(readSent(store, "other", "main", receipt.sha256), undefined);
        } else {
          assert.equal(receipt?.status, "unavailable");
          assert.match(row.text, /Next window/);
          assert.equal(row.files, undefined);
        }
      }
      assert.deepEqual(world.pushed, []);
    },
  });
  result.cleanup();
});

for (const [outcome, matches] of [["blocked", true], ["failed", true], ["blocked", false]] as const) {
  test(`scheduled owner on ${outcome}, matching report ${matches}, one copy after restart`, async () => {
    const dir = tempDir("retained-owner-");
    const path = "/home/box/work/stock.md", report = "Counted shelves. Shipment pending.";
    let step = 0;
    const result = await runEpisode({
      team: [{ name: "Nova" }], says: [], files: { [path]: report },
      script: () => {
        if (step++ === 0) return { call: "read_file", input: { path } };
        if (step === 2) return { call: "ReportRoutineOutcome", input: { outcome, reason: "Shipment pending", mainReport: matches ? path : "/missing.md" } };
        return { say: "Unselected draft" };
      },
      drive: async ({ bus, registry, frontId }) => {
        const { parseSchedule } = await import("./schedule.ts");
        const parsed = parseSchedule("@every 1h");
        assert.ok("schedule" in parsed);
        const world = await routineWorld({ bus, registry, frontId }, dir, () => [{
          slug: "stock", name: "Stock", path: "/home/box/work/skills/stock/SKILL.md", schedule: parsed.schedule,
          deliver: "main", deliverWhen: "always", whenIdle: "run", allowedTools: ["read_file"],
        }]);
        const scheduler = world.start();
        await scheduler.tick();
        await world.settled();
        assert.equal(scheduler.runs("stock")[0]?.outcome, outcome);
        await world.start().tick();
        await world.settled();
        const main = registry.readTranscript(frontId) as { text: string }[];
        assert.equal(main.length, 1);
        if (matches) assert.equal(main[0]?.text, report);
        else assert.doesNotMatch(main[0]!.text, /Unselected draft|Counted shelves/);
        const { RoutineResultLedger } = await import("./routine-resolve.ts");
        const receipt = new RoutineResultLedger(join(dir, "routine-results.jsonl")).lastFor("stock");
        assert.equal(receipt?.result, outcome);
        assert.equal(receipt?.delivered, true);
        assert.equal(receipt?.reportFile?.status, matches ? "saved" : undefined);
        assert.deepEqual(world.pushed, []);
      },
    });
    result.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });
}

test("a scheduled noop with an empty final response is silent in the ledger, transcript and delivery", async () => {
  const { parseSchedule } = await import("./schedule.ts");
  const { routineConversation } = await import("./routine-session.ts");
  const { UsageLog } = await import("./usage.ts");
  const { TurnLedger } = await import("./resume.ts");
  const { readFileSync } = await import("node:fs");
  const parsed = parseSchedule("@every 1d");
  assert.ok("schedule" in parsed);
  const dir = tempDir("quiet-routine-"), path = join(dir, "turns.jsonl");
  const usage = new UsageLog(join(dir, "usage.jsonl"));
  const episode = await runEpisode({
    turns: new TurnLedger(path, () => {}), usage, team: [{ name: "Nova" }], says: [],
    script: ({ messages }) => JSON.stringify(messages.at(-1)).includes("Routine outcome recorded")
      ? { say: "" } : { call: "ReportRoutineOutcome", input: { outcome: "noop", reason: "No changes" } },
    drive: async ({ bus, registry, frontId }) => {
      const world = await routineWorld({ bus, registry, frontId }, dir, () => [
        { slug: "check", name: "Check", path: "/home/box/work/skills/check/SKILL.md", schedule: parsed.schedule, whenIdle: "run" },
      ]);
      const scheduler = world.start();
      assert.deepEqual(await scheduler.runNow("check"), { ok: true });
      await world.settled();
      assert.equal(scheduler.runs("check")[0]?.outcome, "noop");
      const restarted = world.start();
      assert.deepEqual(restarted.runs("check").map(run => run.outcome), ["noop"]);
      await world.settled();
      assert.deepEqual(world.pushed, []);
      const entries = registry.readTranscript(frontId, routineConversation("check")) as { role: string; host?: boolean; text?: string }[];
      assert.ok(!entries.some(e => e.role === "assistant" && e.host && e.text));
    },
  });
  try {
    assert.ok(!usage.anomaliesSince().some(a => a.anomaly === "empty_output"));
    const ends = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(e => e.event === "end");
    assert.deepEqual(ends.map(e => e.how), ["silent"]);
  } finally { episode.cleanup(); }
});
