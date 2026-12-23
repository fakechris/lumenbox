import { fixturePrompt } from "../testing/admission.ts";
/**
 * Run now and a due window start a real turn, or say why not (INV-2036). The failure this exists for:
 * a routine whose agent had an earlier request waiting in the same conversation showed "Done, 0 seconds,
 * 0 tokens" every minute while nothing ran, and its message sat queued for whenever the chat freed up.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clearPause, writePause } from "../agents/pause.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { attentionFor, isDecision } from "./attention.ts";
import { Orchestrator } from "./orchestrator.ts";
import { routineConversation } from "./routine-session.ts";
import { heartbeatSlug, standingDir } from "./standing.ts";
import { fakeModel } from "./testing/fake-model.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const person = (id: string) => ({ id, admissionKind: "person" as const, fromId: "user", fromName: "Chris", principalId: "chris", text: "Install the package", priority: false, receivedAt: new Date().toISOString() });

async function finished(host: Orchestrator, slug: string) {
  for (let i = 0; i < 200 && host.scheduler.runs(slug)[0]?.outcome === "running"; i++) await new Promise(resolve => setTimeout(resolve, 5));
  await host.settle();
  return host.scheduler.runs(slug)[0];
}

test("an auto routine's Run now is a real turn; with the chat held it is refused, skipped or failed with why, never a 0-second Done (INV-2036)", async () => {
  const dir = tempDir("routine-start-"), previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents")), mia = registry.create({ name: "Mia" });
    mkdirSync(standingDir(registry.dirFor(mia.id)), { recursive: true });
    writeFileSync(join(standingDir(registry.dirFor(mia.id)), "HEARTBEAT.md"), "- [ ] Check the queue\n");
    let calls = 0;
    const host = new Orchestrator({
      registry, useBox: false, inbox: null, mcp: null, hooks: null, extensions: null,
      client: fakeModel(({ params }) => {
        const last = JSON.stringify(params.messages.at(-1));
        if (last.includes("Routine outcome recorded")) return { id: "r", type: "message", role: "assistant", model: "test", content: [{ type: "text", text: "Queue checked." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 18, output_tokens: 2 } } as never;
        calls++;
        if (JSON.stringify(params.messages).includes("[scheduled]")) return { id: "r0", type: "message", role: "assistant", model: "test", content: [{ type: "tool_use", id: `o${calls}`, name: "ReportRoutineOutcome", input: { outcome: "done" } }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 20, output_tokens: 2 } } as never;
        return { id: "r", type: "message", role: "assistant", model: "test", content: [{ type: "text", text: "Queue checked." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 40, output_tokens: 2 } } as never;
      }),
    });
    const slug = heartbeatSlug(mia.id);

    assert.deepEqual(await host.scheduler.runNow(slug), { ok: true });
    const ran = await finished(host, slug);
    assert.equal(calls, 1, "the click started a turn");
    assert.equal(ran?.outcome, "done");
    assert.equal(ran?.tokens, 42, "and its tokens are that turn's");

    assert.deepEqual(registry.readTranscript(mia.id), [], "which happened in the routine's own conversation: the main one holds nothing of it (INV-2641)");
    assert.ok(registry.readTranscript(mia.id, routineConversation(slug)).length > 0);

    // A request of the person's waiting in the main conversation is not in the routine's way any more: its runs are elsewhere.
    const focus = host.bus.workAttention!, elsewhere = focus.begin(mia.id, "main", [person("asked-in-main")])!;
    focus.settle(elsewhere, "waiting", "waiting for confirmation");
    assert.deepEqual(await host.scheduler.runNow(slug), { ok: true });
    assert.equal((await finished(host, slug))?.outcome, "done");
    assert.equal(calls, 2, "it ran while the main conversation waited on its person");
    focus.settle(elsewhere, "answered");

    // What one of its own runs left waiting is: nothing else is let into that conversation until it is answered.
    const work = focus.begin(mia.id, routineConversation(slug), [person("request")])!;
    focus.settle(work, "waiting", "waiting for confirmation");
    const refused = await host.scheduler.runNow(slug);
    assert.equal(refused.ok, false);
    assert.match(!refused.ok ? refused.reason : "", /did not run: Mia is waiting on an earlier request in this chat \(waiting for confirmation\)/);
    await host.scheduler.tick();
    assert.equal(host.scheduler.runs(slug)[0]?.outcome, "skipped", "a due window is skipped and says so");
    assert.match(host.scheduler.runs(slug)[0]?.reason ?? "", /waiting on an earlier request/);
    assert.ok(host.scheduler.runs(slug)[0]?.agent !== undefined, "and names whose chat, so the list shows it only to who may read that agent");
    assert.equal(host.scheduler.holds.holdOf(slug), undefined, "and is not held: the next window runs once the chat is free");

    // Slipped past the check (the chat is busy, not yet waiting): the message is not let in, so the run fails with why and is taken back.
    focus.settle(work, "running");
    for (let click = 0; click < 3; click++) {
      assert.deepEqual(await host.scheduler.runNow(slug), { ok: true });
      const unstarted = await finished(host, slug);
      assert.equal(unstarted?.outcome, "failed");
      assert.match(unstarted?.reason ?? "", /its turn did not start: Mia did not take it up \(busy with other work in this chat\)/);
    }
    assert.equal(host.scheduler.holds.holdOf(slug), undefined, "a turn that never started is not the routine's failure: three of them do not pause it");
    assert.equal(host.exceptions.list().some(entry => entry.kind === "routine" && entry.skip === undefined), false, "nor do they open an issue whose Retry could not run it");
    assert.deepEqual(host.exceptions.list().map(entry => [entry.skip?.code, entry.skip?.count, entry.resolvedAt !== undefined]), [["member_busy", 1, true]], "the window skipped behind the waiting request was listed as that, and closed when a run started (INV-2646)");
    focus.settle(work, "answered");
    writePause(registry.dirFor(mia.id), { by: "chris", at: new Date().toISOString(), reason: "on leave" });
    const paused = await host.scheduler.runNow(slug);
    assert.match(!paused.ok ? paused.reason : "", /did not run: Mia is paused; resume them/, "a paused member is refused at the click, not a run that waits for a resume");
    clearPause(registry.dirFor(mia.id));
    await host.prompt(mia.id, "thanks", undefined, fixturePrompt(undefined, {}));
    assert.equal(calls, 3, "the person's next message is the only turn: the routine did not run late behind it");
    host.scheduler.stop();
  } finally {
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a routine's result and tokens are its own turn's: a neighbouring chat that times out meanwhile neither fails it nor bills it (INV-2153)", async () => {
  const dir = tempDir("routine-own-turn-"), previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents")), mia = registry.create({ name: "Mia" });
    mkdirSync(standingDir(registry.dirFor(mia.id)), { recursive: true });
    writeFileSync(join(standingDir(registry.dirFor(mia.id)), "HEARTBEAT.md"), "- [ ] Check the queue\n");
    let sideOver!: () => void;
    const sideFailed = new Promise<void>(resolve => { sideOver = resolve; });
    const said = (text: string) => ({ id: "r", type: "message", role: "assistant", model: "test", content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 90, output_tokens: 10 } }) as never;
    const host = new Orchestrator({
      registry, useBox: false, inbox: null, mcp: null, hooks: null, extensions: null,
      client: fakeModel(async ({ params }) => {
        const asked = JSON.stringify(params.messages);
        if (asked.includes("side question")) {
          // The other chat: 50 tokens, then the provider times out on its next call.
          if (!asked.includes("tool_result")) return { id: "s", type: "message", role: "assistant", model: "test", content: [{ type: "tool_use", id: "t1", name: "NoSuchTool", input: {} }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 40, output_tokens: 10 } } as never;
          setTimeout(sideOver, 0);
          throw new Error("Request timed out.");
        }
        if (JSON.stringify(params.messages.at(-1)).includes("Routine outcome recorded")) {
          return { id: "r", type: "message", role: "assistant", model: "test", content: [{ type: "text", text: "Queue checked." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 45, output_tokens: 5 } } as never;
        }
        await Promise.race([sideFailed, new Promise(resolve => setTimeout(resolve, 2_000))]); // the routine's turn ends after the other chat failed
        return { id: "r0", type: "message", role: "assistant", model: "test", content: [{ type: "tool_use", id: "ro-1", name: "ReportRoutineOutcome", input: { outcome: "done" } }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 45, output_tokens: 5 } } as never;
      }),
    });
    const slug = heartbeatSlug(mia.id);
    assert.deepEqual(await host.scheduler.runNow(slug), { ok: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    await host.prompt(mia.id, "side question", undefined, fixturePrompt(undefined, { conversation: "side" })).catch(() => {});
    const ran = await finished(host, slug);
    assert.equal(ran?.outcome, "done", `the routine's own turn succeeded: ${ran?.reason ?? ""}`);
    assert.equal(ran?.tokens, 100, "its 100 tokens, not the other chat's 50 as well");
    assert.equal(ran?.retrying, undefined, "and nothing is retried");
    assert.equal(host.scheduler.holds.holdOf(slug), undefined);
    host.scheduler.stop();
  } finally {
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-12-03: an agent at its daily spend line was paused for four hours; 32 windows of two routines were skipped, a line
// each in the ledger. One pause notice went out and nothing else: nobody could see that the routines had stopped.
test("an agent paused through sixteen windows is one entry on the exception list and under Needs you; a run starting closes it and is told what it missed (INV-2646)", async () => {
  const { mock } = await import("node:test");
  const dir = tempDir("routine-stall-"), previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  let clock = Date.parse("2026-12-03T04:00:00Z");
  mock.timers.enable({ apis: ["Date"], now: clock });
  try {
    const registry = new AgentRegistry(join(dir, "agents")), mia = registry.create({ name: "Mia" });
    mkdirSync(standingDir(registry.dirFor(mia.id)), { recursive: true });
    writeFileSync(join(standingDir(registry.dirFor(mia.id)), "HEARTBEAT.md"), "- [ ] Check the queue\n");
    const sent: string[] = [];
    const host = new Orchestrator({
      registry, useBox: false, inbox: null, mcp: null, hooks: null, extensions: null,
      client: fakeModel(({ params }) => {
        if (JSON.stringify(params.messages.at(-1)).includes("Routine outcome recorded")) return { id: "r", type: "message", role: "assistant", model: "test", content: [{ type: "text", text: "Queue checked." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 20, output_tokens: 2 } } as never;
        sent.push(JSON.stringify(params.messages));
        return { id: "r0", type: "message", role: "assistant", model: "test", content: [{ type: "tool_use", id: `ro-${sent.length}`, name: "ReportRoutineOutcome", input: { outcome: "done" } }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 20, output_tokens: 2 } } as never;
      }),
    });
    const slug = heartbeatSlug(mia.id), told: string[] = [];
    host.scheduler.stallExplain = stall => { told.push(`${stall.name}: ${stall.code}`); };
    const windows = async (n: number) => { for (let i = 0; i < n; i++) { clock += 30 * 60_000; mock.timers.setTime(clock); await host.scheduler.tick(); } return finished(host, slug); };
    const open = () => host.exceptions.list().filter(entry => entry.resolvedAt === undefined);
    const needsYou = () => attentionFor({ principalId: "", identities: [], all: true, tasks: [], questions: [], nameOf: id => registry.tryGet(id)?.profile.name ?? id,
      routinesStalled: open().flatMap(entry => (entry.skip !== undefined ? [{ ...entry, skip: entry.skip }] : [])) }).mine;

    assert.equal((await windows(1))?.outcome, "done");
    assert.deepEqual([open(), needsYou()], [[], []], "a routine that runs is on neither list");

    writePause(registry.dirFor(mia.id), { by: "LumenBox (spend limit)", at: new Date().toISOString(), reason: "reached its daily spend line" });
    await windows(16);
    assert.equal(host.scheduler.runs(slug, 100).filter(run => run.outcome === "skipped" && run.code === "member_paused").length, 16, "the run list keeps every window");
    assert.equal(open().length, 1, "sixteen skipped windows are one entry");
    const entry = open()[0]!;
    assert.deepEqual([entry.kind, entry.subject, entry.agent, entry.attempt], ["routine", slug, mia.id, 16], "counted in windows");
    assert.equal(entry.skip?.since, "2026-12-03T05:00:00.000Z", "since the first window that did not run");
    assert.match(entry.reason, /Routine Mia's heartbeat is not running: 16 windows skipped since 2026-12-03 05:00Z\. Mia is paused by LumenBox \(spend limit\)\. Resume Mia and it runs at its next window\./, "why, and the way out");
    const [item, ...others] = needsYou();
    assert.deepEqual(others, [], "and one item under Needs you");
    assert.deepEqual([item?.kind, item?.ref, item?.agentId, isDecision(item!)], ["exception", entry.id, mia.id, true], "which waits on a person, with the agent it is about");
    assert.match(`${item?.title} — ${item?.detail}`, /16 windows skipped since 2026-12-03 05:00Z — Mia is paused by LumenBox \(spend limit\)\. Resume Mia/);
    assert.deepEqual(told, ["Mia's heartbeat: member_paused"], "a person is told once in sixteen windows");

    clearPause(registry.dirFor(mia.id));
    assert.equal((await windows(1))?.outcome, "done", "resumed: the next window runs");
    assert.deepEqual([open(), needsYou()], [[], []], "and the entry closes by itself");
    const closed = host.exceptions.get(entry.id)!;
    assert.equal(closed.resolution, "succeeded");
    assert.match(closed.reason, /did not run for 8 h: 16 windows skipped since 2026-12-03 05:00Z \(Mia was paused by LumenBox \(spend limit\)\)\. It is running again\./, "saying how long it had stopped");
    assert.match(sent.at(-1)!, /\[host\] Since this routine last ran, 16 windows of it were skipped, the first at 2026-12-03 05:00Z: 16 because you were paused by LumenBox \(spend limit\)/, "the run is told in the host's words");

    // A failed run's own entry is another thing: a later stall does not close it, and its start does not either.
    host.exceptions.failed({ kind: "routine", agent: mia.id, subject: slug, reason: "the model refused" });
    writePause(registry.dirFor(mia.id), { by: "chris", at: new Date().toISOString(), reason: "on leave" });
    await windows(2);
    assert.deepEqual(open().map(each => [each.skip?.count ?? "failure", each.attempt]).sort(), [[2, 2], ["failure", 1]]);
    assert.deepEqual(told.length, 2, "a new stall is said once more");
    host.scheduler.stop();
  } finally {
    mock.timers.reset();
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a heartbeat runs as its agent wherever its row is asked about, and a folder named like one is no routine (INV-3421)", async () => {
  const { decideRunner } = await import("./routine-runner.ts");
  const { routinesOf } = await import("./routine-kinds.ts");
  const deps = { defaultAgent: () => "default", resolveAgent: (id: string) => id, heartbeatOf: (slug: string) => slug === heartbeatSlug("ada") ? "ada" : undefined };
  const heartbeat = { runAs: "ada", slug: heartbeatSlug("ada") };
  assert.equal(decideRunner(deps, heartbeat, id => id).agent, "ada");
  assert.equal(decideRunner(deps, { ...heartbeat }, id => id).agent, "ada", "the page asks with a copy of the row and gets the same answer");
  assert.equal(decideRunner(deps, { slug: heartbeatSlug("gone"), runAs: "ada" }, id => id).agent, undefined, "a heartbeat slug the host did not make names nobody");
  const forged = { slug: heartbeatSlug("ada"), name: "x", path: "/p", description: "", schedule: {} } as never;
  assert.deepEqual(routinesOf("b1", [forged]).scheduled, [], "a skill folder cannot take a heartbeat's name");
});

test("an unstarted admission with duplicate text only removes its own id", async () => {
  const { routineNotStarted } = await import("./routine-start.ts");
  const rows = ["first", "second"].map(id => ({ id, synthetic: true, text: "duplicate" }));
  const bus = {
    dropAdmissionsWhere: (keep: (at: string, message: object, owner: string) => boolean) => {
      const taken = rows.filter(row => keep("routine/watch", row, "ada"));
      assert.deepEqual(taken.map(r => r.id), ["second"]);
      return taken.length;
    },
    pauseOf: () => undefined,
  };
  assert.equal(routineNotStarted(bus as never, "ada", "routine/watch", "second", "Ada")?.result, "failed");
});
