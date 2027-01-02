/**
 * A routine that stopped running is said once, to somebody who can end it, as what needs a person (INV-2646, docs/101).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { OutboundPurpose } from "../host/outbound.ts";
import { PUSHES_PER_DAY, PushBudget } from "../host/push-budget.ts";
import type { NamedEnd } from "../host/routine-end.ts";
import type { NamedFailure } from "../host/routine-retry.ts";
import type { NamedStall } from "../host/routine-stall.ts";
import { routineNotices, type RoutineNoticeDeps } from "./routine-notices.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { ExceptionLedger, noteRoutineEnd } from "../host/exceptions.ts";
import { tempDir } from "../testing/temp-dir.ts";

const stall = (more: Partial<NamedStall>): NamedStall => ({
  slug: "watch", name: "Inbox watch", agent: "ada", since: "2026-12-03T11:54:00.000Z", at: "2026-12-03T11:54:00.000Z", count: 1, streak: 1, causes: {},
  code: "member_busy", reason: "Ada is waiting on an earlier request in this chat (unfinished plan)", card: { id: "t12", title: "Host work: 39b1a312" }, ...more,
});

function wired(owner?: string) {
  const pushed: { chatKey: string; text: string; purpose: OutboundPurpose }[] = [], told: { to: string; text: string; why: { about: string; from?: string; exempt?: boolean } }[] = [], logged: string[] = [], shown: string[] = [];
  const pushBudget = new PushBudget();
  const scheduler: Parameters<typeof routineNotices>[0] = { onLifecycle: undefined };
  const deps = {
    noticeAllowed: ({ chatKey }: { chatKey: string }) => ["feishu:oc_ops", "dingtalk:cid_ops"].includes(chatKey),
    followUps: { compose: () => undefined, reserve: () => {}, release: () => {}, record: () => {} },
    pushBudget,
    channels: { tryPushToChat: async (chatKey: string, text: string, purpose: OutboundPurpose) => { pushed.push({ chatKey, text, purpose }); return { delivered: true }; } },
    reach: { ownerOf: () => (owner !== undefined ? { id: owner } : undefined), tell: async (to: string, text: string, why: { about: string; from?: string; exempt?: boolean }) => { told.push({ to, text, why }); return { delivered: to !== "unreachable" }; } },
    principals: people([["chris", "admin"], ["lin", "admin"], ["guest", "driver"]]),
    registry: { tryGet: (id: string) => (id === "ada" ? { profile: { name: "Ada" } } : undefined), box: { id: "box-1" } },
    broadcast: (event: { message: string; agentId?: string }) => { shown.push(`${event.agentId}: ${event.message}`); },
    localeOfPerson: (id: string) => (id === "lin" ? "zh" : "en"),
    log: (line: string) => { logged.push(line); },
  } as unknown as RoutineNoticeDeps;
  routineNotices(scheduler, deps);
  const explain = async (which: NamedStall) => { scheduler.onLifecycle!({ kind: "stalled", stall: which }); await new Promise(resolve => setImmediate(resolve)); };
  const ended = async (which: NamedEnd) => { scheduler.onLifecycle!({ kind: "ended", ended: which }); await new Promise(resolve => setImmediate(resolve)); };
  const failed = async (which: NamedFailure) => { scheduler.onLifecycle!({ kind: "failed", failure: which }); await new Promise(resolve => setImmediate(resolve)); };
  const idle = (deliver: string) => scheduler.onLifecycle!({ kind: "idle", days: 7, routines: [{ deliver, agent: "ada", name: "Inbox watch", slug: "watch" }] });
  return { pushed, told, logged, shown, pushBudget, explain, ended, failed, idle };
}

/** A roster as the notices read it: by roster id, never by a sign-in (INV-3420). */
const people = (rows: [string, string][]) => { const list = rows.map(([id, role]) => ({ id, role })); return { list: () => list, byId: (id: string) => list.find(row => row.id === id) }; };

test("a stalled routine never pollutes its business deliver chat; it escalates to an explicit escalate room or its owner (INV-2646, INV-2960)", async () => {
  const delayed = wired("chris");
  const overlap = stall({ code: "overlap_in_flight", count: 2, streak: 2 });
  await delayed.explain(overlap);
  assert.deepEqual([delayed.pushed, delayed.told, delayed.shown], [[], [], []], "ordinary overlap is visible on demand only");
  await delayed.explain({ ...overlap, urgency: "urgent" });
  assert.equal(delayed.told.length, 1, "urgent coverage loss still reaches the owner");
  await delayed.explain({ ...overlap, escalate: "feishu:oc_ops" });
  assert.equal(delayed.pushed.length, 1, "explicit escalation is honoured");
  const noEscalate = wired("chris");
  await noEscalate.explain(stall({ deliver: "feishu:oc_customer" }));
  assert.deepEqual(noEscalate.pushed, [], "business deliver chat must NEVER receive stall errors");
  assert.deepEqual(noEscalate.told.map(row => row.to), ["chris"], "owner receives the stall alert instead");
  assert.match(noEscalate.shown.join(), /^ada: .*Inbox watch/, "and the open page is given the notice");

  const w = wired("chris");
  for (let n = 0; n < PUSHES_PER_DAY; n++) w.pushBudget.admit({ agentId: "ada", chatKey: "feishu:oc_ops", text: "report" });
  assert.equal(w.pushBudget.admit({ agentId: "ada", chatKey: "feishu:oc_ops", text: "one more" }), "hold", "the agent's allowance for today is spent");
  await w.explain(stall({ deliver: "feishu:oc_customer", escalate: "feishu:oc_ops" }));
  assert.equal(w.pushed.length, 1, "explicit escalate room receives the alert even past daily budget");
  assert.equal(w.pushed[0]!.chatKey, "feishu:oc_ops", "sent to escalate room, never to deliver room");
  assert.deepEqual(w.pushed[0]!.purpose, { kind: "notice", about: "routine not running: watch", urgent: true, from: "ada" }, "marked as what cannot wait for a quiet conversation");
  assert.match(w.pushed[0]!.text, /定时任务「Inbox watch」没有在运行：Ada 在这个任务的对话里还在等 t12 "Host work: 39b1a312"/, "in the language of the door, naming the card that is in the way");
  assert.match(w.pushed[0]!.text, /从 2026-12-03 11:54Z 起.*回答它或者停止它/, "since when, and what ends it");
  assert.equal(w.pushBudget.counts("ada").exempt, 1, "and counted on the agent's day as that");
  assert.deepEqual(w.told, [], "the escalate room was told; nobody is told twice");
  assert.match(w.shown.join(), /^ada: .*Inbox watch/, "and the open page is given the notice, which is what makes it read Needs you again");
});

test("one that reports to no chat tells its agent's own person; an agent that is nobody's tells the admins, each in their language (INV-2646)", async () => {
  const mine = wired("chris");
  await mine.explain(stall({ code: "member_paused", reason: "Ada is paused; resume them, then run this again", by: "LumenBox (spend limit)", card: undefined }));
  assert.deepEqual(mine.told.map(row => [row.to, row.why]), [["chris", { about: "routine not running: watch", exempt: true, from: "ada" }]]);
  assert.match(mine.told[0]!.text, /Routine Inbox watch is not running: Ada is paused by LumenBox \(spend limit\)\..* Resume Ada and it runs at its next window\./, "who paused it, and that resuming is the way out");
  assert.deepEqual(mine.pushed, []);

  const shared = wired();
  await shared.explain(stall({ held: true, code: "missing_credentials", reason: "its key is not in the vault" }));
  assert.deepEqual(shared.told.map(row => row.to), ["chris", "lin"], "the admins, not everybody on the roster");
  assert.equal(shared.told.every(row => !row.text.includes("Inbox watch") && !row.text.includes("vault")), true);
  assert.notEqual(shared.told[0]!.text, shared.told[1]!.text);
  assert.deepEqual(shared.logged, [], "somebody was reached");
});

test("a routine that ended is said in the chat it reports to, or to its agent's person: an ordinary notice, not something that needs anybody (INV-2654)", async () => {
  const end: NamedEnd = { slug: "nightly", name: "Nightly inbox", agent: "ada", code: "until", value: "2026-12-16", reason: "it was to run until 2026-12-16" };
  const chat = wired("chris");
  await chat.ended({ ...end, deliver: "feishu:oc_ops" });
  assert.deepEqual(chat.pushed.map(row => row.purpose), [{ kind: "notice", about: "routine ended: nightly", from: "ada" }], "not urgent, and not counted as what needs a person");
  assert.match(chat.pushed[0]!.text, /定时任务「Nightly inbox」已结束：已过它的截止时间 2026-12-16。它不会再运行/, "in the language of the door: that it ended, why, and that it runs no more");
  assert.deepEqual([chat.told, chat.shown, chat.pushBudget.counts("ada").exempt], [[], [], 0], "nobody else is told, and nothing is put under Needs you");

  const mine = wired("chris");
  await mine.ended({ ...end, code: "for", value: "t12", reason: "the task it was for, t12, is done" });
  assert.deepEqual(mine.told.map(row => [row.to, row.why]), [["chris", { about: "routine ended: nightly", from: "ada" }]]);
  assert.match(mine.told[0]!.text, /^Routine Nightly inbox has ended: the task it was for, t12, is closed\. It will not run again; to keep it going, change the end in its file\.$/);

  // A one-time routine that was missed (INV-2854) has no end in its file to change: said in its own words, in both languages.
  const missed: NamedEnd = { slug: "remind", name: "Remind", agent: "ada", code: "missed", value: "2026-12-08T09:00:00.000Z", reason: "it was to run once at 2026-12-08 09:00Z and could not run then or in the day after" };
  const room = wired("chris"), person = wired("chris");
  await room.ended({ ...missed, deliver: "feishu:oc_ops" });
  await person.ended(missed);
  assert.equal(room.pushed[0]!.text, "定时任务「Remind」定在 2026-12-08 09:00Z 运行一次，但当时和之后的一天里都没能运行。它已经错过，不会再运行。如果仍然需要，请在“定时任务”里手动运行它，或者在它的文件里给它一个新的时间。");
  assert.equal(person.told[0]!.text, "Routine Remind was to run once at 2026-12-08 09:00Z and could not run then or in the day after. It was missed and will not run. If it is still wanted, run it by hand in Automations, or give it a new time in its file.");
});

test("the stall of an urgent routine notifies both its explicit escalate room and its owner, never its business deliver chat (INV-2643, INV-2960)", async () => {
  const urgent = wired("chris");
  await urgent.explain(stall({ deliver: "feishu:oc_customer", escalate: "feishu:oc_ops", urgency: "urgent" }));
  assert.deepEqual(urgent.pushed.map(row => [row.chatKey, row.purpose]), [["feishu:oc_ops", { kind: "notice", about: "routine not running: watch", urgent: true, from: "ada" }]], "escalate room, never deliver room");
  assert.deepEqual(urgent.told.map(row => [row.to, row.why]), [["chris", { about: "routine not running: watch", exempt: true, from: "ada" }]], "and its agent's own person");
  assert.match(urgent.told[0]!.text, /Routine Inbox watch is not running: Ada is waiting on t12/);

  const ordinary = wired("chris");
  await ordinary.explain(stall({ deliver: "feishu:oc_customer", escalate: "feishu:oc_ops" }));
  assert.equal(ordinary.pushed.length, 1);
  assert.deepEqual(ordinary.told, [], "non-urgent with explicit escalate room tells that room once");

  const noEscalate = wired("chris");
  await noEscalate.explain(stall({ deliver: "feishu:oc_customer", urgency: "urgent" }));
  assert.deepEqual(noEscalate.pushed, [], "no escalate room -> business deliver chat stays clean");
  assert.deepEqual(noEscalate.told.map(row => row.to), ["chris"], "owner is told once, not twice");
});

test("one failed run that runs again tells nobody; the failure that pauses it is told once, as what needs a person, to its escalate room or owner, never its business deliver chat (INV-2816, INV-2960)", async () => {
  const once = wired("chris");
  await once.failed({ slug: "morning-brief", name: "钉钉晨报", agent: "ada", deliver: "dingtalk:cid_customer", escalate: "dingtalk:cid_ops", reason: "dws binary missing after rebuild" });
  assert.deepEqual([once.pushed, once.told, once.shown], [[], [], []], "no push, nobody told, nothing on the page: it runs again at its next window");
  assert.equal(once.pushBudget.counts("ada").exempt, 0, "and nothing counted past the daily allowance");
  assert.match(once.logged.join("\n"), /钉钉晨报: failed \(dws binary missing after rebuild\); it runs again at its next window/);

  const held = wired("chris");
  const paused = { by: "host", at: "2026-12-07T08:00:00Z", code: "consecutive_failures", reason: "failed 3 times in a row; the last: timeout" };
  await held.failed({ slug: "morning-brief", name: "Morning brief", agent: "ada", deliver: "dingtalk:cid_customer", reason: paused.reason, held: paused });
  assert.deepEqual(held.pushed, [], "business deliver chat must NEVER receive failure noise");
  assert.deepEqual(held.told.map(row => [row.to, row.why]), [["chris", { about: "routine failed: morning-brief", exempt: true, from: "ada" }]]);
  assert.match(held.told[0]!.text, /Routine Morning brief failed and has been paused: failed 3 times in a row; the last: timeout\. Fix the cause, then turn it on again in Automations\./);
  assert.match(held.shown.join(), /^ada: .*Morning brief/, "a pause is what needs a person");

  const chat = wired("chris");
  await chat.failed({ slug: "morning-brief", name: "钉钉晨报", agent: "ada", deliver: "dingtalk:cid_customer", escalate: "dingtalk:cid_ops", reason: paused.reason, held: paused });
  assert.equal(chat.pushed.length, 1);
  assert.equal(chat.pushed[0]!.chatKey, "dingtalk:cid_ops");
  assert.deepEqual(chat.pushed[0]!.purpose, { kind: "notice", about: "routine failed: morning-brief", urgent: true, from: "ada" });
  assert.match(chat.pushed[0]!.text, /定时任务「钉钉晨报」运行失败并已被自动暂停/);
  assert.equal(chat.pushBudget.counts("ada").exempt, 1, "counted as exempt so daily budget never silences a pause");

  const urgent = wired("chris");
  await urgent.failed({ slug: "monitor", name: "Monitor", agent: "ada", deliver: "feishu:oc_customer", escalate: "feishu:oc_ops", reason: "timeout", urgency: "urgent" });
  assert.deepEqual([urgent.pushed, urgent.told], [[], []], "an urgent routine's run says nothing by itself either: its failure window does, once (below)");
});

/**
 * The table (INV-2816): "keeps running", "urgent" and "needs a person" are three facts of the run, none read from another. A world of
 * one exception ledger on disk and the notices over it; `restart` is a new process: the ledger read back, the notices wired again.
 */
function episodes(options: { quota?: "send" | "hold" } = {}) {
  /** Which chats may be told, how long a chat takes to answer, what refuses (every door, or only chats, or only people), and whose agent Ada is: a test may change each as it goes. */
  const doors = { allowed: new Set(["feishu:oc_alerts"]), refuse: false, refuseChat: false, refusePeople: false, answer: undefined as Promise<void> | undefined, owner: "chris" as string | undefined, quota: options.quota ?? "send" };
  const dir = tempDir("routine-window-");
  let clock = new Date("2026-12-11T09:00:00.000Z");
  const pushed: { chatKey: string; purpose: OutboundPurpose; text: string }[] = [], told: { to: string; text: string; exempt: boolean; digest: boolean }[] = [], shown: string[] = [];
  const admitted: { exempt: boolean; digest?: true; chatKey?: string }[] = [];
  const pushBudget = { admit: (input: { exempt?: boolean; digest?: boolean; chatKey?: string }) => {
    admitted.push({ exempt: input.exempt === true, ...(input.digest === true ? { digest: true as const } : {}), ...(input.chatKey !== undefined && input.chatKey.startsWith("dm:") ? { chatKey: input.chatKey } : {}) });
    return input.exempt === true ? "send" as const : input.digest === true ? "hold" as const : doors.quota;
  } };
  let scheduler: Parameters<typeof routineNotices>[0] = { onLifecycle: undefined }, ledger!: InstanceType<typeof ExceptionLedger>, stop = () => {};
  const open = () => {
    stop();
    ledger = new ExceptionLedger(join(dir, "exceptions.jsonl"), { now: () => clock });
    scheduler = { onLifecycle: undefined };
    stop = routineNotices(scheduler, {
      noticeAllowed: ({ chatKey }: { chatKey: string }) => doors.allowed.has(chatKey),
      followUps: { compose: () => undefined, reserve: () => {}, release: () => {}, record: () => {} }, pushBudget,
      channels: { tryPushToChat: async (chatKey: string, text: string, purpose: OutboundPurpose) => {
        if (doors.answer !== undefined) await doors.answer;
        if (doors.refuse || doors.refuseChat) return { delivered: false, notSent: true, why: "the channel refused it" };
        pushed.push({ chatKey, text, purpose }); return { delivered: true };
      } },
      // A person's door as reach-person.ts is: the same quota, past it (or asked to) kept for the digest — taken, not sent.
      reach: { ownerOf: () => (doors.owner !== undefined ? { id: doors.owner } : undefined), tell: async (to: string, text: string, why: { exempt?: boolean; digest?: boolean }) => {
        if (doors.refuse || doors.refusePeople) return { delivered: false, why: "the channel refused it" };
        const digest = pushBudget.admit({ chatKey: `dm:${to}`, exempt: why.exempt === true, digest: why.digest === true }) === "hold";
        told.push({ to, text, exempt: why.exempt === true, digest }); return digest ? { delivered: true, digest: true } : { delivered: true };
      } },
      principals: people([["chris", "driver"], ["lin", "admin"]]), registry: { tryGet: () => ({ profile: { name: "Ada" } }), box: { id: "box-1" } },
      broadcast: (event: { message: string }) => { shown.push(event.message); }, localeOfPerson: () => "en", log: () => {},
      orchestrator: { exceptions: ledger, spendLimits: { alertsOnly: () => false }, scheduler: { intake: undefined }, bus: {}, registry: { tryGet: () => ({ profile: { name: "Ada" } }), box: { id: "box-1" }, readTranscript: () => [] }, settleIn: async () => {}, replyForMessage: () => "" },
    } as unknown as RoutineNoticeDeps);
  };
  open();
  const settle = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };
  /** One run of `watch` ended: its ledger line first, then the scheduler's failure, as schedule.ts does. */
  const run = async (failed: Omit<NamedFailure, "slug" | "name" | "agent" | "reason"> | undefined) => {
    noteRoutineEnd(ledger, "watch", "ada", failed ? "failed" : "done", failed ? "the API said 500" : undefined);
    if (failed) scheduler.onLifecycle!({ kind: "failed", failure: { slug: "watch", name: "Inbox watch", agent: "ada", reason: "the API said 500", ...failed } });
    await settle();
    clock = new Date(clock.getTime() + 10 * 60_000);
  };
  return { doors, ledger: () => ledger, pushed, told, shown, admitted, run, settle, restart: open, done: () => { stop(); rmSync(dir, { recursive: true, force: true }); } };
}

test("the alert table: a run that will retry is on its record only; a window that keeps running is one ordinary notice and one recovery, on the daily quota; an urgent routine's window is one urgent alert to its group and its person; a pause needs a person (INV-2816)", async () => {
  const single = episodes();
  try {
    await single.run({});
    await single.run(undefined);
    assert.deepEqual([single.pushed, single.told, single.shown], [[], [], []], "an ordinary routine whose failure will be retried: run record only, and no recovery for a window never said");
  } finally { single.done(); }

  const keeps = episodes();
  try {
    for (let n = 0; n < 3; n++) await keeps.run({ continuing: true, escalate: "feishu:oc_alerts" });
    await keeps.run(undefined);
    assert.deepEqual(keeps.pushed.map(row => [row.chatKey, row.purpose.kind === "notice" && row.purpose.urgent === true]), [["feishu:oc_alerts", false], ["feishu:oc_alerts", false]]);
    assert.match(keeps.pushed[0]!.text, /「Inbox watch」运行失败：the API said 500。它不会被暂停/);
    assert.match(keeps.pushed[1]!.text, /「Inbox watch」已恢复正常：.*连续失败 3 次/);
    assert.deepEqual(keeps.admitted, [{ exempt: false }, { exempt: false }], "both counted on the agent's day");
    assert.deepEqual([keeps.told, keeps.shown], [[], []], "information: nobody else, nothing on the page");
  } finally { keeps.done(); }

  const urgent = episodes();
  try {
    for (let n = 0; n < 2; n++) await urgent.run({ urgency: "urgent", escalate: "feishu:oc_alerts" });
    assert.deepEqual(urgent.pushed.map(row => [row.chatKey, row.purpose.kind === "notice" && row.purpose.urgent === true]), [["feishu:oc_alerts", true]], "one urgent alert for the window, not one a run");
    assert.deepEqual(urgent.told.map(row => [row.to, row.exempt]), [["chris", true]], "and its person, as every urgent path tells both");
    assert.deepEqual(urgent.shown, [], "urgent is not 'needs a person': nothing lights Needs you");
  } finally { urgent.done(); }

  const paused = episodes();
  try {
    await paused.run({ held: { by: "host", at: "2026-12-11T09:00:00Z", code: "consecutive_failures", reason: "failed 3 times in a row" }, escalate: "feishu:oc_alerts" });
    assert.deepEqual(paused.pushed.map(row => [row.chatKey, row.purpose.kind === "notice" && row.purpose.urgent === true]), [["feishu:oc_alerts", true]]);
    assert.match(paused.pushed[0]!.text, /已被自动暂停/);
    assert.equal(paused.shown.length, 1, "a pause is what needs a person");
  } finally { paused.done(); }
});

test("an ordinary notice is counted on the daily quota: past it, the failure and the recovery are both held for the digest, not pushed (INV-2816)", async () => {
  const world = episodes({ quota: "hold" });
  try {
    await world.run({ continuing: true, escalate: "feishu:oc_alerts" });
    await world.run(undefined);
    assert.deepEqual(world.admitted, [{ exempt: false }, { exempt: false, digest: true }], "the failure asked the quota; its recovery follows it into the digest");
    assert.deepEqual(world.pushed, [], "and neither was sent");
  } finally { world.done(); }
});

test("a recovery is said from the mark its window's notice left on the episode, across a restart: said when the opening was, never when it was not (INV-2816)", async () => {
  const keeps = episodes();
  try {
    await keeps.run({ continuing: true, escalate: "feishu:oc_alerts" });
    keeps.restart();
    await keeps.run(undefined);
    assert.deepEqual(keeps.pushed.map(row => row.chatKey), ["feishu:oc_alerts", "feishu:oc_alerts"], "the window's notice, then — after the restart — its recovery, in the same group");
    assert.deepEqual(keeps.told, []);
    assert.match(keeps.pushed[1]!.text, /已恢复正常/);
  } finally { keeps.done(); }

  const pauses = episodes();
  try {
    await pauses.run({}); // pause-after 3, first failure: not a window anybody is told of
    pauses.restart();
    await pauses.run(undefined);
    assert.deepEqual([pauses.pushed, pauses.told], [[], []], "no failure notice, so no recovery either");
  } finally { pauses.done(); }
});

test("an urgent routine that never pauses: its window is one urgent alert to its alerts group and to its person, like every urgent path (INV-2816)", async () => {
  const world = episodes();
  try {
    for (let n = 0; n < 3; n++) await world.run({ continuing: true, urgency: "urgent", escalate: "feishu:oc_alerts" });
    await world.run(undefined);
    assert.deepEqual(world.pushed.map(row => [row.chatKey, row.purpose.kind === "notice" && row.purpose.urgent === true]), [["feishu:oc_alerts", true], ["feishu:oc_alerts", false]], "one urgent alert, then one ordinary recovery");
    assert.deepEqual(world.told.map(row => [row.to, row.exempt]), [["chris", true], ["chris", false]], "the person hears the alert too, and so its recovery");
  } finally { world.done(); }
});

for (const organisation of [true, false]) test(`${organisation ? "an organisation's failing routine" : "a routine a person set never to pause (K = 0)"} is said from its exception episode: three failures then a success are one episode, one ordinary chat failure line with one run.failed, then one recovery line with one run.failed.resolved, agreeing on when (INV-3003, INV-2816)`, async () => {
  const { join } = await import("node:path");
  const { ExceptionLedger, noteRoutineEnd } = await import("../host/exceptions.ts");
  const { Outbox } = await import("../host/outbox.ts");
  const { startHelpWebhook } = await import("./help-webhook-wiring.ts");
  const { tempDir } = await import("../testing/temp-dir.ts");
  const dir = tempDir("routine-episode-");
  let clock = new Date("2026-12-11T09:00:00.000Z");
  const ledger = new ExceptionLedger(join(dir, "exceptions.jsonl"), { now: () => clock });
  const told: string[] = [], hooked: { type: string; occurredAt?: string }[] = [], loud: unknown[] = [];
  const scheduler: Parameters<typeof routineNotices>[0] = { onLifecycle: undefined };
  const orchestrator = {
    exceptions: ledger, spendLimits: { alertsOnly: () => organisation }, scheduler: { intake: undefined }, bus: {}, registry: { tryGet: () => ({ profile: { name: "Ada" } }), box: { id: "box-1" }, readTranscript: () => [] },
    settleIn: async () => {}, replyForMessage: () => "",
  };
  routineNotices(scheduler, {
    followUps: { compose: () => undefined, reserve: () => {}, release: () => {}, record: () => {} }, pushBudget: new PushBudget(),
    channels: { tryPushToChat: async () => ({ delivered: true }) },
    reach: { ownerOf: () => ({ id: "chris" }), tell: async (_to: string, text: string, why: { exempt?: boolean }) => { told.push(text); if (why.exempt) loud.push(why); return { delivered: true }; } },
    principals: people([["chris", "admin"]]), registry: { tryGet: () => ({ profile: { name: "Ada" } }), box: { id: "box-1" } },
    broadcast: (event: unknown) => { loud.push(event); }, localeOfPerson: () => "en", log: () => {}, orchestrator, eventsPath: join(dir, "events.jsonl"),
  } as unknown as RoutineNoticeDeps);
  const help = startHelpWebhook({ home: dir, envUrl: "https://hooks.example/", origin: () => undefined, outbox: new Outbox(join(dir, "outbox.jsonl")), enabled: () => true, turns: new Set(),
    chatDoor: () => undefined, log: () => {}, now: () => clock, host: { exceptions: ledger, policy: { pending: () => [] }, bus: { pausedChains: () => [] } }, registry: { tryGet: () => ({ profile: { name: "Ada" } }) },
    sender: { send: async input => { const event = JSON.parse(input.text) as { type: string; occurredAt?: string }; hooked.push(event); return { delivered: true }; }, retry: async () => {} } });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const failure: NamedFailure = { slug: "watch", name: "Inbox watch", agent: "ada", reason: "the API said 500", continuing: true, ...(organisation ? { backsOff: true as const } : {}) };
  const opened = clock.toISOString();
  for (let n = 0; n < 3; n++) {
    noteRoutineEnd(ledger, "watch", "ada", "failed", "the API said 500");
    scheduler.onLifecycle!({ kind: "failed", failure });
    await settle();
    clock = new Date(clock.getTime() + 10 * 60_000);
  }
  noteRoutineEnd(ledger, "watch", "ada", "done", undefined);
  await settle(); await settle();
  assert.equal(ledger.list().filter(entry => entry.kind === "routine").length, 1, "one episode");
  assert.equal(told.length, 2, "one failure line and one recovery line");
  assert.match(told[0]!, /Inbox watch failed: the API said 500\. It is not paused/);
  assert.equal(/waits longer between runs/.test(told[0]!), organisation, "only an organisation's routine backs off, and only its words say so");
  assert.deepEqual(loud, [], "information, not something that needs anybody: never past the daily allowance, never on the page");
  assert.match(told[1]!, /Inbox watch is running well again: after 3 failed runs in a row since 2026-12-11 09:00/);
  assert.deepEqual(hooked.map(event => event.type), ["run.failed", "run.failed.resolved"]);
  assert.equal(hooked[0]!.occurredAt, opened, "the webhook's window opened when the episode did");
  assert.match(told[1]!, new RegExp(`since ${opened.slice(0, 16).replace("T", " ")}`), "and the chat says the same opening");
  assert.equal(hooked[1]!.occurredAt, clock.toISOString(), "and closed at the success");
  help.stop();
});

test("routine notice destinations are exact operator entries and revocation takes effect immediately", async () => {
  const { permitsNotice } = await import("./routine-notice-route.ts");
  const { tempDir } = await import("../testing/temp-dir.ts");
  const { writeFileSync } = await import("node:fs");
  const path = tempDir("notice-ops-") + "/routes.json";
  const row = { agent: "ada", boxId: "box", slug: "watch", purpose: "escalate" as const, chatKey: "im:ops" };
  assert.equal(permitsNotice(row, path), false);
  writeFileSync(path, JSON.stringify([row]));
  assert.equal(permitsNotice(row, path), true);
  for (const key of Object.keys(row)) assert.equal(permitsNotice({ ...row, [key]: "other" }, path), false);
  writeFileSync(path, "[");
  assert.equal(permitsNotice(row, path), false);
});

test("an unapproved room gets no lifecycle notices even when it has a valid address", async () => {
  const room = wired();
  const common = { agent: "ada", slug: "watch", name: "Sensitive", deliver: "im:private", escalate: "im:private", reason: "Sensitive" };
  await room.explain(stall({ ...common, urgency: "urgent" }));
  await room.failed({ ...common, held: { by: "host", at: "2026-12-07T08:00:00Z", code: "consecutive_failures", reason: "failed 3 times in a row" } });
  await room.ended({ ...common, code: "until", value: "2026-12-01" });
  room.idle(common.deliver);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(room.pushed, []);
  assert.equal(room.told.length, 8);
  assert.equal(room.told.every(row => !row.text.includes("Sensitive")), true);
});

test("an explicit administrator audience gets a review prompt, not private details", async () => {
  const room = wired("owner");
  await room.failed({ agent: "ada", slug: "sensitive", name: "sensitive", escalate: "admins", reason: "sensitive", held: { by: "host", at: "2026-12-07T08:00:00Z", code: "consecutive_failures", reason: "failed 3 times in a row" } });
  assert.deepEqual(room.told.map(row => row.to), ["chris", "lin"]);
  assert.doesNotMatch(JSON.stringify(room.told), /sensitive/);
});

test("a window is marked only when its notice was taken, with where it actually went: refused, nothing is marked and no recovery follows a restart (INV-2816)", async () => {
  const world = episodes();
  try {
    world.doors.refuse = true;
    await world.run({ continuing: true, escalate: "feishu:oc_alerts" });
    assert.equal(world.ledger().list()[0]?.notifiedAt, undefined, "the channel refused the failure notice: not marked");
    world.doors.refuse = false;
    world.restart();
    await world.run(undefined);
    assert.deepEqual([world.pushed, world.told], [[], []], "nobody heard of the failure, so nobody hears it is over");
  } finally { world.done(); }
});

for (const taken of [true, false]) test(`a failure notice still being sent when its routine runs well again: once the chat ${taken ? "takes it, its recovery follows, once" : "refuses it, no recovery is said"} (INV-2816)`, async () => {
  const world = episodes();
  try {
    world.doors.owner = undefined;
    let answer = () => {};
    world.doors.answer = new Promise(resolve => { answer = resolve; });
    await world.run({ continuing: true, escalate: "feishu:oc_alerts" });
    await world.run(undefined);
    assert.notEqual(world.ledger().list()[0]?.resolvedAt, undefined, "the window closed first");
    assert.deepEqual([world.pushed, world.told], [[], []], "and nothing is said over before the failure itself is");
    if (!taken) world.doors.refuse = true;
    answer();
    await world.settle();
    assert.deepEqual(world.pushed.map(row => row.purpose.kind === "notice" && row.purpose.about), taken ? ["routine failed: watch", "routine running again: watch"] : []);

    // The next window is its own: said and closed once more, with nothing left over from the first.
    world.doors.answer = undefined; world.doors.refuse = false; world.pushed.length = 0;
    await world.run({ continuing: true, escalate: "feishu:oc_alerts" });
    await world.run(undefined);
    assert.equal(world.pushed.length, 2);
  } finally { world.done(); }
});

test("a window said to its person because its group could not be told records that person; its recovery goes to them even once the group may be told (INV-2816)", async () => {
  const world = episodes();
  try {
    world.doors.allowed.clear();
    await world.run({ continuing: true, escalate: "feishu:oc_alerts" });
    assert.deepEqual(world.told.map(row => row.to), ["chris"], "the group was not authorized: its person was told");
    assert.deepEqual(world.ledger().list()[0]?.notifiedTo, [{ person: "chris" }], "and that is what the episode records, not the configured group");
    world.doors.allowed.add("feishu:oc_alerts");
    world.restart();
    await world.run(undefined);
    assert.deepEqual(world.pushed, [], "the group never saw the failure, so it does not get the recovery");
    assert.deepEqual(world.told.map(row => row.to), ["chris", "chris"]);
    assert.match(world.told[1]!.text, /running well again/);
  } finally { world.done(); }
});

test("a window said in its group records the group; its recovery is checked against that group's authorization again, and not rerouted (INV-2816)", async () => {
  const world = episodes();
  try {
    await world.run({ continuing: true, escalate: "feishu:oc_alerts" });
    assert.deepEqual(world.ledger().list()[0]?.notifiedTo, [{ chat: "feishu:oc_alerts" }]);
    world.doors.allowed.clear();
    await world.run(undefined);
    assert.deepEqual([world.pushed.length, world.told], [1, []], "no longer authorized there: no recovery to it, and nobody else instead");
  } finally { world.done(); }
});

for (const [group, person] of [["takes", "refuses"], ["refuses", "takes"], ["refuses", "refuses"]] as const) {
  test(`an urgent alert its group ${group} and its person ${person}: the episode records exactly who took it, and the recovery goes to exactly them (INV-2816)`, async () => {
    const world = episodes();
    try {
      world.doors.refuseChat = group === "refuses";
      world.doors.refusePeople = person === "refuses";
      await world.run({ continuing: true, urgency: "urgent", escalate: "feishu:oc_alerts" });
      const took = [...(group === "takes" ? [{ chat: "feishu:oc_alerts" }] : []), ...(person === "takes" ? [{ person: "chris" }] : [])];
      assert.deepEqual(world.ledger().list()[0]?.notifiedTo, took.length > 0 ? took : undefined);
      Object.assign(world.doors, { refuseChat: false, refusePeople: false });
      world.restart();
      const before = { pushed: world.pushed.length, told: world.told.length };
      await world.run(undefined);
      assert.deepEqual(world.pushed.slice(before.pushed).map(row => row.chatKey), group === "takes" ? ["feishu:oc_alerts"] : []);
      assert.deepEqual(world.told.slice(before.told).map(row => row.to), person === "takes" ? ["chris"] : []);
    } finally { world.done(); }
  });
}

test("an agent nobody owns: its window goes to the admins, recorded by name; an owner added before it recovers does not get a recovery for a failure they never saw (INV-2816)", async () => {
  const world = episodes();
  try {
    world.doors.owner = undefined;
    world.doors.allowed.clear();
    await world.run({ continuing: true, escalate: "feishu:oc_alerts" });
    assert.deepEqual(world.told.map(row => row.to), ["lin"], "no owner: the admins were told");
    assert.deepEqual(world.ledger().list()[0]?.notifiedTo, [{ person: "lin" }], "recorded as the admin who took it, not as 'owner'");
    world.doors.owner = "chris";
    world.restart();
    await world.run(undefined);
    assert.deepEqual(world.told.map(row => row.to), ["lin", "lin"], "the recovery goes to lin, who saw the failure; chris is not told");
  } finally { world.done(); }
});

test("a window kept only for the digest is recorded as accepted for the digest, not as delivered, and its recovery goes through the digest too (INV-2816)", async () => {
  const world = episodes({ quota: "hold" });
  try {
    await world.run({ continuing: true, escalate: "feishu:oc_alerts" });
    assert.deepEqual(world.ledger().list()[0]?.notifiedTo, [{ chat: "feishu:oc_alerts", digest: true }]);
    world.doors.quota = "send"; // the quota is back the next day: the recovery still follows its failure into the digest
    world.restart();
    await world.run(undefined);
    assert.deepEqual(world.pushed, [], "neither the failure nor the recovery was sent on its own");
    assert.deepEqual(world.admitted.at(-1), { exempt: false, digest: true });
  } finally { world.done(); }
});
