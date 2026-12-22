import { fixturePrompt } from "../testing/admission.ts";
/**
 * A routine's own conversation on a whole host (INV-2641): what the orchestrator, its scheduler and its
 * work bookkeeping do together, which the pieces cannot show apart. The week-long episode is in
 * routine-session-scenario.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { exportAudit } from "./audit-export.ts";
import { Orchestrator } from "./orchestrator.ts";
import { routineConversation, routineConversations, runRecord, SESSION_RUNS, sessionSpent } from "./routine-session.ts";
import { forkedFrom, ownRun } from "./run-result.ts";
import { heartbeatSlug, standingDir } from "./standing.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { isHiddenConversation } from "../web/agent-facts.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

async function finished(host: Orchestrator, slug: string) {
  for (let i = 0; i < 400 && host.scheduler.runs(slug)[0]?.outcome === "running"; i++) await new Promise(resolve => setTimeout(resolve, 5));
  await host.settle();
  return host.scheduler.runs(slug)[0];
}

test("a routine's runs keep their cursor in its own conversation through a replaced transcript and a restart, and the main conversation holds none of them (INV-2641)", async () => {
  const dir = tempDir("routine-session-"), previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const agents = join(dir, "agents");
    let registry = new AgentRegistry(agents);
    const mia = registry.create({ name: "Mia" });
    mkdirSync(standingDir(registry.dirFor(mia.id)), { recursive: true });
    writeFileSync(join(standingDir(registry.dirFor(mia.id)), "HEARTBEAT.md"), "- [ ] Check the queue\n");
    const slug = heartbeatSlug(mia.id), session = routineConversation(slug);
    // What each run was shown: the cursor in its prompt, and its opening message.
    const cursors: number[] = [], openings: string[] = [], other: string[] = [];
    const reply = (content: unknown[], stop: string) => ({ id: "r", type: "message", role: "assistant", model: "test", content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 40, output_tokens: 2 } }) as never;
    const policies: string[] = [];
    const model = () => fakeModel(({ params }) => {
      const sent = JSON.stringify(params.messages), shown = JSON.stringify(params.system) + sent;
      if (!sent.includes("[scheduled]")) { other.push(sent.slice(0, 120)); return reply([{ type: "text", text: "Hello." }], "end_turn"); }
      if (JSON.stringify(params.messages.at(-1)).includes("tool_result")) return reply([{ type: "text", text: `Queue checked, ${cursors.length} so far.\n## Next week\n- Schedule follow up on pending invoice` }], "end_turn");
      cursors.push(Number(/\*\*cursor\*\*[^\n]*?: (\d+)/.exec(shown.replace(/\\n/g, "\n"))?.[1] ?? 0));
      openings.push(sent);
      policies.push(JSON.stringify(params.system));
      return reply([
        { type: "tool_use", id: `c${cursors.length}`, name: "Checkpoint", input: { name: "cursor", value: String(cursors.length), partial: false } },
        { type: "tool_use", id: `p${cursors.length}`, name: "Checkpoint", input: { name: "progress", value: `recheck receipt #${cursors.length}#` } },
        { type: "tool_use", id: `o${cursors.length}`, name: "ReportRoutineOutcome", input: { outcome: "done", summary: `checked ${cursors.length}` } },
      ], "tool_use");
    });
    let host = new Orchestrator({ registry, useBox: false, inbox: null, mcp: null, hooks: null, extensions: null, client: model() });
    const run = async () => { assert.deepEqual(await host.scheduler.runNow(slug), { ok: true }); return finished(host, slug); };

    const runs = SESSION_RUNS + 2;
    for (let n = 0; n < runs; n++) assert.equal((await run())?.outcome, "done");
    assert.ok(host.commitments.lastFor(slug)?.checks[0]?.missing.includes("card"));
    assert.deepEqual(other, [], "a gap in a report never starts a second turn");
    assert.deepEqual(cursors, Array.from({ length: runs }, (_, n) => n), "each run was shown the cursor the one before it wrote, across the replaced transcript");
    assert.equal(registry.contextStore(mia.id, session).current().epoch, 1, `after ${SESSION_RUNS} runs the next one opened a new stretch`);
    assert.equal((registry.readTranscript(mia.id, session) as { text?: string }[]).filter(entry => entry.text?.startsWith("[scheduled]")).length, 2, "which holds only the runs since");
    assert.equal(registry.readAllContextTranscripts(mia.id, session).some(entry => (entry as { kind?: string }).kind === "summary"), false, "and nothing was summarised to make room");
    assert.doesNotMatch(openings[SESSION_RUNS]!, /Queue checked, 1 so far/, "the first run of the new stretch is not sent the old one");
    assert.match(openings[SESSION_RUNS]!, /done \[policy /);
    assert.match(openings[0]!, /\[run record\].*No earlier run is on record\./);
    assert.deepEqual(registry.readTranscript(mia.id), [], "the main conversation holds nothing of any run");

    // Carry an obsolete delivery instruction into a new host. It must neither
    // suppress fresh route evidence nor require wiping the business checkpoint.
    registry.appendTranscript(mia.id, {
      role: "assistant", text: "Prior refusal: only the old relay can publish. Receipt A remains uncertain.", at: new Date().toISOString(),
    }, session);
    const ledger = join(dir, "schedules.jsonl");
    const lines = readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line));
    const last = lines.findLast(row => row.authority);
    assert.ok(last?.authority.generation);
    assert.ok(last.run && registry.readTranscript(mia.id, session).some(entry =>
      (entry as { routineRunId?: string }).routineRunId === last.run), "a fork wake can find its parent by run id");
    last.authority.tools = "old-scope";
    last.authority.generation = "old";
    last.said = "Never send from this routine";
    writeFileSync(ledger, lines.map(row => JSON.stringify(row)).join("\n") + "\n");
    const notes = registry.readDurableState(mia.id, session).checkpoints!;
    assert.equal(notes[0]?.policyGeneration, policies.at(-1)!.match(/policy generation (\w+)/)?.[1]);
    registry.writeCheckpoints(mia.id, [...notes, { name: "receipt", at: new Date().toISOString(), partial: true,
      value: "Receipt A remains uncertain. Old relay only.", policyGeneration: "old" }], session);
    // The host restarts: another process over the same files.
    host.scheduler.stop();
    registry = new AgentRegistry(agents);
    host = new Orchestrator({ registry, useBox: false, inbox: null, mcp: null, hooks: null, extensions: null, client: model() });
    const before = registry.readTranscript(mia.id, session).length;
    assert.equal((await run())?.outcome, "done");
    const request = policies.at(-1)! + openings.at(-1)!;
    for (let n = 1; n <= runs; n++) {
      const shown = policies[n]! + openings[n]!;
      assert.ok(shown.includes(`recheck receipt #${n}#`), `missing progress from run ${n}`);
      assert.ok(shown.indexOf("**progress**") < shown.indexOf("**cursor**"));
    }
    assert.match(request, /\[prior policy old\] \*\*receipt\*\*.*Receipt A remains uncertain. Old relay only\./);
    assert.match(request, /Permissions changed since the previous run: tools/);
    assert.doesNotMatch(request, /Prior refusal|Never send from this routine/);
    assert.match(policies.at(-1)!, /No host route binding at admission/);
    assert.doesNotMatch(policies.at(-1)!, /only the old relay/);
    assert.equal(cursors.at(-1), runs, "after a restart the run reads the cursor written before it");
    assert.ok(registry.readTranscript(mia.id, session).length > before, "in the same conversation");
    assert.equal((await run())?.outcome, "done");
    assert.doesNotMatch(policies.at(-1)!, /Permissions changed since/);

    // Where a person finds it, and where nobody stumbles on it.
    assert.equal(host.scheduler.runs(slug)[0]?.conversation, session, "the run list names the conversation of each run");
    assert.deepEqual(registry.listConversations(mia.id).map(row => row.id), ["main"], "it is not among the agent's conversations");
    assert.equal(isHiddenConversation(session), true, "and counts towards no unread number");
    assert.deepEqual(routineConversations(registry, mia.id), [session], "an export and a search for what to forget still reach it");
    const manifest = exportAudit({ home: dir, registry, out: join(dir, "export"), box: registry.boxOf(mia.id).id, from: "2000-01-01T00:00:00Z", to: "2100-01-01T00:00:00Z" });
    assert.ok((manifest.files[join("transcripts", mia.id, `${session}.epoch-1.jsonl`)] ?? 0) > 0, "its transcript, every stretch, is in the audit export");

    await host.prompt(mia.id, "hello", undefined, fixturePrompt(undefined, {}));
    assert.deepEqual(other.length, 1, "a person's turn in the main conversation is sent none of it");
    assert.doesNotMatch(other[0]!, /Queue checked|run record/);
    host.scheduler.stop();
  } finally {
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a routine's conversation is replaced after a few runs, at a bound of entries, or as soon as it holds a summary", () => {
  const trigger = { role: "user", text: "[scheduled] This turn was started by a timer, not by a person. Read the skill.", at: "2026-12-03T00:00:00Z" };
  const said = { role: "assistant", text: "Nothing new.", at: "2026-12-03T00:00:01Z" };
  const runs = (n: number) => Array.from({ length: n }, () => [trigger, said]).flat();
  assert.equal(sessionSpent(runs(SESSION_RUNS - 1)), undefined, "still small");
  assert.equal(sessionSpent(runs(SESSION_RUNS)), "runs");
  assert.equal(sessionSpent([trigger, ...Array.from({ length: 300 }, () => said)]), "entries", "one run that went on for hundreds of rounds");
  assert.equal(sessionSpent([{ role: "user", kind: "summary", text: "Earlier: …", covers: 40, at: "2026-12-03T00:00:00Z" }, trigger, said]), "summarised", "a summary is never built on by the next run");
  assert.equal(sessionSpent([{ ...trigger, fromPerson: true }, said, { ...trigger, fromPerson: true }]), undefined, "a person who typed a trigger's words is not a run");
});

test("the run record is a few lines of host status without earlier claims or raw errors", () => {
  const long = "x".repeat(5_000);
  const history = Array.from({ length: 500 }, (_, n) => ({ at: `2026-12-03T${String(n % 24).padStart(2, "0")}:00:00.000Z`, outcome: n % 7 === 0 ? ("failed" as const) : ("done" as const), reason: long, said: "Checked: 3 new orders.", agent: "Mia" }));
  const record = runRecord([{ at: "2026-12-04T00:00:00.000Z", outcome: "skipped", reason: "Mia is paused" }, { at: "2026-12-04T00:00:00.000Z", outcome: "running" }, ...history]);
  assert.ok(record.length < 1_500, `bounded: ${record.length} characters for 500 runs`);
  assert.equal(record.split("\n- ").length - 1, 3, "its last three runs");
  assert.match(record, /failed \[policy legacy\]/);
  assert.doesNotMatch(record, /xxxx|Checked: 3/);
  const failed = runRecord([{ at: "2026-12-04", outcome: "blocked", code: "help_credential", reason: "obsolete rule", said: "old claim" }]);
  assert.match(failed, /credential help requested/);
  assert.match(runRecord([{ at: "now", outcome: "failed", code: "definition_unavailable" }]), /definition or outbound permissions/);
  assert.doesNotMatch(failed, /obsolete rule|old claim/);
  assert.doesNotMatch(record, /skipped|running|paused/, "a window that did not run is said once, by the note about skipped windows, not here");
  assert.match(record, /Keep what the next run needs[^\n]*with Checkpoint/, "and it says where to keep what the next run needs");
});

test("the forks a routine's run sent are charged to that run, and nobody else's are (INV-2641)", () => {
  const since = Date.parse("2026-12-03T10:00:00Z"), at = (minute: number) => [{ at: new Date(since + minute * 60_000).toISOString() }];
  const forks = [
    { parent: "routine/watch", child: "fork/a", steps: at(1) },
    { parent: "fork/a", child: "fork/a-1", steps: at(2) }, // a fork's own fork
    { parent: "routine/watch", child: "fork/earlier", steps: at(-30) }, // sent by the run before this one
    { parent: "main", child: "fork/persons", steps: at(1) }, // the person's own work, at the same time
  ];
  const mine = forkedFrom(forks, "routine/watch", since);
  assert.deepEqual([...mine].sort(), ["fork/a", "fork/a-1"]);
  const rows = [{ conversation: "fork/a", tokens: 300 }, { conversation: "fork/a-1", tokens: 50 }, { conversation: "fork/persons", tokens: 9_000 }, { conversation: "fork/earlier", tokens: 700 }];
  const usage = {
    spentByTurns: (ids: ReadonlySet<string>) => ids.size * 100,
    spentInConversations: (_agent: string, conversations: ReadonlySet<string>) => rows.filter(row => conversations.has(row.conversation)).reduce((sum, row) => sum + row.tokens, 0),
  };
  const turns = { turnsOf: () => ({ ids: new Set(["t1"]), ends: [{ how: "done" }] }) };
  assert.equal(ownRun(turns, usage, "m1").tokens, 100, "as before: the run's own turn");
  assert.deepEqual(ownRun(turns, usage, "m1", { agentId: "mia", conversations: mine, sinceMs: since }), { result: "done", tokens: 450 }, "and with its forks: 100 of its own, 300 and 50 of theirs");
});

test("a run with no chat still has its commitments written down; a routine that named its tools keeps the one for its notes; a reminder stays in its chat (INV-2641)", async () => {
  const { runRoutine } = await import("./routine-run.ts");
  const { conversationIdFor } = await import("../agents/registry.ts");
  const dir = tempDir("routine-run-");
  try {
    const registry = new AgentRegistry(join(dir, "agents")), mia = registry.create({ name: "Mia" });
    const prompted: { conversation?: string; toolScope?: readonly string[]; origin?: string }[] = [], reconciled: string[] = [], delivered: string[] = [];
    const { RoutineResultLedger } = await import("./routine-resolve.ts");
    const host: import("./routine-run.ts").RoutineRunHost = {
      registry, usage: { spentByTurns: () => 0 },
      bus: { workAttention: undefined, pauseOf: () => undefined, dropAdmissionsWhere: () => 0, isActive: () => false, heard: undefined } as never,
      // A turn, as far as a run can tell: the prompt and a reply land in the conversation it was sent to.
      prompt: async (agent, text, options) => {
        prompted.push({ ...(options.conversation !== undefined ? { conversation: options.conversation } : {}), ...(options.toolScope !== undefined ? { toolScope: options.toolScope } : {}), ...(options.origin !== undefined ? { origin: options.origin } : {}) });
        registry.appendTranscript(agent, { role: "user", text, at: new Date().toISOString() }, options.conversation);
        registry.appendTranscript(agent, { role: "assistant", text: "Next week: send the invoice.", at: new Date().toISOString() }, options.conversation);
      },
      settleIn: async () => {},
      reconcile: async (slug, _agent, _agentId, conversation, said) => { reconciled.push(`${slug} in ${conversation}: ${said}`); return undefined; },
      delivery: () => ({ ledger: new RoutineResultLedger(join(dir, "results.jsonl")), recentChat: () => [], deliverToChat: async (chat, text) => { delivered.push(`${chat}: ${text}`); return { delivered: true }; } }),
    };

    const quiet = await runRoutine(host, { agent: mia.id, prompt: "[scheduled] weekly retro", slug: "weekly-retro", toolScope: ["read_file"] });
    assert.deepEqual(reconciled, ["weekly-retro in routine/weekly-retro: Next week: send the invoice."], "what it committed to is checked and kept though no chat hears it, so its next run opens with it");
    assert.deepEqual(prompted[0], { conversation: "routine/weekly-retro", toolScope: ["read_file", "Checkpoint", "ReportRoutineOutcome"] }, "its declared tools, and the host tools for notes, structured outcome only");
    assert.deepEqual([quiet.result, quiet.said, delivered], ["unreported", "Next week: send the invoice.", []], "an undeclared routine turn is recorded as unreported; nothing was sent anywhere");

    await runRoutine(host, { agent: mia.id, prompt: "Remind them about the invoice.", deliver: "feishu:oc_ops", identity: "reminder:1", origin: "host:reminder" });
    assert.deepEqual(prompted[1], { conversation: conversationIdFor("feishu:oc_ops"), origin: "host:reminder" }, "a member's reminder is said in the chat it was set in, with that chat's history");
    assert.deepEqual(delivered, ["feishu:oc_ops: Next week: send the invoice."]);
    const failed = await runRoutine({ ...host, delivery: () => ({
      ledger: new RoutineResultLedger(join(dir, "results.jsonl")), recentChat: () => [],
      deliverToChat: async () => { throw new Error("network timeout"); },
    }) }, { agent: mia.id, prompt: "Reminder", deliver: "feishu:oc_other", identity: "reminder:2", origin: "host:reminder" });
    assert.equal(failed.result, "blocked");
    assert.equal(failed.code, "delivery_unconfirmed");
    const receipt = new RoutineResultLedger(join(dir, "results.jsonl")).lastFor("reminder:2");
    assert.equal(receipt?.result, "done");
    assert.equal(receipt?.deliveryError, "network timeout");
    assert.deepEqual(routineConversations(registry, mia.id), ["routine/weekly-retro"], "and is given no conversation of its own");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an organisation checks sandbox membership at the write even for a shared agent, redacts, and survives refresh failure and restart", async () => {
  const { deliverMainReport, mainReportAgent } = await import("./routine-main.ts");
  const root = join(tempDir("main-delivery-"), "agents");
  const registry = new AgentRegistry(root);
  const agent = registry.create({ name: "Robin", ownerUserId: "one", visibility: "shared" });
  const other = registry.create({ name: "Else" });
  const box = registry.boxOf(agent.id);
  const events: string[] = [];
  const send = () => deliverMainReport(registry, agent.id, "Daily report sensitive-example-value", {
    report: "digest.md", tasksFile: join(root, "tasks.jsonl"), mode: "organisation", owner: "one", secrets: [["DEMO", "sensitive-example-value"]], log: () => {},
    notify: event => { events.push(JSON.stringify(event)); throw new Error("page closed"); },
  });
  for (const members of [["other"], ["one", "other"], "everyone" as const]) {
    registry.updateBox(box.id, { members });
    assert.equal(send().notSent, true);
  }
  assert.equal(events.length, 0);
  assert.deepEqual(registry.readTranscript(agent.id), []);
  registry.updateBox(box.id, { members: ["one"] });
  const signedIn = registry.create({ name: "Ari", ownerUserId: "web:ari", boxId: box.id });
  assert.ok(mainReportAgent(registry, signedIn.id, "organisation", "one", key => key === "web:ari" ? "one" : undefined));
  assert.equal(mainReportAgent(registry, signedIn.id, "organisation", "one", () => "other"), undefined);
  assert.equal(mainReportAgent(registry, signedIn.id, "organisation", "one", () => undefined), undefined);
  assert.equal(send().delivered, true);
  assert.equal(events.length, 1);
  const restored = new AgentRegistry(root);
  assert.equal(restored.readTranscript(agent.id).length, 1);
  assert.deepEqual(restored.readTranscript(other.id), []);
  assert.doesNotMatch(JSON.stringify([events, restored.readTranscript(agent.id)]), /sensitive-example-value/);
  assert.match(events[0]!, /Daily report/);
  const { readSent } = await import("./task-deliverables.ts");
  const { toDisplayEntries } = await import("../web/transcript.ts");
  const row = toDisplayEntries(restored.readTranscript(agent.id), []).at(-1);
  assert.ok(row?.kind === "text" && row.files?.[0]?.sha256);
  assert.deepEqual(row.files, JSON.parse(events[0]!).files);
  assert.equal(readSent(join(root, "tasks.jsonl"), agent.id, "main", row.files[0].sha256)?.toString(), row.text);
});

test("a failed attachment write preserves the report and its links without a dangling file", async () => {
  const { deliverMainReport } = await import("./routine-main.ts");
  const dir = tempDir("failed-copy-"), registry = new AgentRegistry(join(dir, "agents"));
  const agent = registry.create({ name: "Sky" });
  writeFileSync(join(dir, "deliverables"), "not a directory");
  const result = deliverMainReport(registry, agent.id, "[details](https://example.org/detail)", {
    mode: "single-machine", owner: undefined, secrets: [], notify: undefined, log: () => {},
    tasksFile: join(dir, "tasks.jsonl"), report: "report.md", locale: "en",
  });
  assert.deepEqual(result, { delivered: true, reportFile: { status: "unavailable" } });
  const [row] = registry.readTranscript(agent.id) as { text: string; files?: unknown }[];
  assert.match(row!.text, /example.org\/detail/);
  assert.match(row!.text, /No file was attached/);
  assert.equal(row!.files, undefined);
});
