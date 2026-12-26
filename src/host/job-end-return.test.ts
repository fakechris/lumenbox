/**
 * A background command's end reaches the request that started it, whatever became of the focus meanwhile (INV-3529, docs/134).
 *
 * The matrix a fork's report passes (work-return-acceptance.test.ts), on the host's own wiring of the job watch with the real
 * board, ledger and inbox; turns are not run, and what would open one is read off the inbox. Told means a notice was kept:
 * an end nobody was told of is not closed as told.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AgentBus } from "../agents/bus.ts";
import { Inbox } from "../agents/inbox.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import { WorkAttention, type WorkStamp } from "../agents/work-attention.ts";
import { ExceptionLedger } from "./exceptions.ts";
import { createJobWatch } from "./job-watch-host.ts";
import { PendingWork } from "./pending-work.ts";
import { TaskStore } from "./tasks.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const until = async (reached: () => boolean, what: string): Promise<void> => {
  for (let tries = 0; tries < 800 && !reached(); tries += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(reached(), what);
};
const person = (id: string, over: Partial<InboundMessage> = {}): InboundMessage =>
  ({ id, admissionKind: "person" as const, fromId: "user", fromName: "Mia", principalId: "p", text: "build it and tell me", priority: false, receivedAt: new Date().toISOString(), ...over });

function host() {
  const dir = tempDir("agentbox-job-end-"), path = join(dir, "pending-work.jsonl");
  const attention = new WorkAttention(join(dir, "work.json")), ledger = new PendingWork(path), inbox = new Inbox<InboundMessage>(join(dir, "inbox.jsonl"));
  // The real bus keeps what the host notes; turns are not run here, so what would open one is recorded instead.
  const real = new AgentBus({ tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false } as never, async () => undefined as never, () => {}, inbox, false, undefined, attention);
  real.holdUntil = new Promise<void>(() => {});
  const turns: { text: string; work?: WorkStamp }[] = [];
  let end!: () => void;
  const ended = new Promise<void>(resolve => { end = resolve; });
  const bus = {
    workAttention: attention, relatedPending: () => 0, isActive: () => false, wake: async () => {}, withdrawJobReceipt: () => {},
    deliverSystem: real.deliverSystem.bind(real),
    sendFromUser: (agent: string, text: string, options: { work?: WorkStamp }) => { turns.push({ text, work: options.work }); real.sendFromUser(agent, text, options as never); }, runExclusive: async () => {},
  };
  const watch = createJobWatch({
    bus: bus as never, exceptions: new ExceptionLedger(join(dir, "exceptions.jsonl")), pendingWork: ledger, generations: { current: () => 1 },
    registry: { tryGet: (id: string) => ({ id, profile: { name: id } }), boxOf: () => ({ id: "box-1" }), withContext: async (_agent: string, _conversation: string, run: () => Promise<void>) => run() } as never,
    policy: { pending: () => [] }, tasks: new TaskStore(null),
  }, () => ({ waitForJob: async request => { await ended; return { running: false, exit_code: 0, log_path: `/jobs/${request.job_id}.log`, tail: "built", reason: "exited" as const }; }, killJob: async () => {} }),
    () => false, () => {}, { retryMs: 5, pollMs: 5, mergeMs: 1 });
  const closed = () => readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { event: string; how?: string; why?: string }).filter(row => row.event !== "prepared").map(row => row.how ?? row.why ?? row.event);
  return { attention, ledger, inbox, watch, turns, end, closed, real, inboxPath: join(dir, "inbox.jsonl"), owed: () => ledger.open().filter(row => row.kind === "job-wake") };
}

for (const then of ["untouched", "taken up again", "set aside", "answered", "stopped"] as const) {
  test(`a command ends after its request was ${then}`, async () => {
    const h = host(), focus = h.attention;
    const first = focus.begin("mia", "main", [person("m1")])!;
    h.watch.watch({ agentId: "mia", conversation: "main", jobId: "job-build", command: "make", onEnd: "wake", work: first });
    focus.settle(first, "waiting", "waiting for related work", "dependency");
    assert.equal(h.owed().length, 1, "the notice is owed from the start");

    const away = () => focus.begin("mia", "main", [person("m2", { workRelation: "new", steerable: false })])!;
    if (then === "set aside") away();
    if (then === "taken up again") { focus.settle(away(), "answered", "done"); assert.ok(focus.resumePlan(focus.byId(first.id)!)); }
    if (then === "answered") { focus.release(first, "job-build"); focus.settle(first, "answered", "done"); }
    if (then === "stopped") focus.cancel(first, "user", "the person stopped it");

    h.end();
    await until(() => h.owed().length === 0, "the owed notice is settled one way or the other");
    const kept = h.inbox.pending().map(row => row.message), now = focus.byId(first.id)!;
    const seen = kept.map(message => [/job-build[\s\S]*built/.test(message.text), message.noticeOf, message.work?.id, message.work?.generation]);
    if (then === "untouched" || then === "taken up again") {
      assert.deepEqual(seen, [[true, undefined, first.id, now.generation]], "kept once, under the request as it is now: its turn opens");
      assert.equal(h.closed().at(-1), "done", "told, because it was");
    } else if (then === "set aside") {
      assert.deepEqual(h.turns, [], "no turn under a request that is set aside");
      assert.deepEqual([seen, kept.map(message => message.toolScope)], [[[true, first.id, undefined, undefined]], [[]]], "kept under the request as a notice, with nothing to act with");
      assert.equal(h.closed().at(-1), "done", "told, by the notice that was kept");
    } else {
      assert.deepEqual([h.turns, kept], [[], []], "nothing is sent for a request that is over");
      assert.notEqual(h.closed().at(-1), "done", `and the ledger does not say it was told: ${JSON.stringify(h.closed())}`);
    }
    h.watch.stop();
  });
}

test("what the host kept for a request while it had the focus, a command's end, is still there, as a notice, when the focus moves before it is read; a reminder of a fork's report is not, its report being on record", async () => {
  const h = host(), focus = h.attention;
  const first = focus.begin("mia", "main", [person("m1")])!;
  h.watch.watch({ agentId: "mia", conversation: "main", jobId: "job-build", command: "make", onEnd: "wake", work: first });
  focus.settle(first, "waiting", "waiting for related work", "dependency");
  h.end();
  await until(() => h.owed().length === 0, "the notice was kept and the ledger closed");
  assert.equal(h.inbox.pending().length, 1);
  assert.equal(h.real.deliverSystem("mia", "[fork pw-1] A fork you started has finished.", "main", first, undefined, undefined, undefined, { forkReceipt: "pw-1" }).how, "queued");
  const queued = () => ((h.real as unknown as { pending: Map<string, InboundMessage[]> }).pending.get("mia") ?? []).map(message => [message.noticeOf, message.work?.id, message.toolScope, message.forkReceipt]);
  assert.deepEqual(queued(), [[undefined, first.id, undefined, undefined], [undefined, first.id, undefined, "pw-1"]], "both under the request, which has the focus");
  focus.begin("mia", "main", [person("m2", { workRelation: "new", steerable: false })]);
  h.real.discardRevoked();
  assert.equal(h.inbox.pending().length, 1, "the command's end is kept through the cleanup; the fork's reminder goes, as anything queued for a request set aside does (INV-3603)");
  assert.deepEqual(queued(), [[first.id, undefined, [], undefined]], "as a notice of the request: nothing to act with");
  focus.cancel(focus.byId(first.id)! && { ...first, generation: focus.byId(first.id)!.generation }, "user", "the person stopped it");
  h.real.discardRevoked();
  assert.equal(h.inbox.pending().length, 0, "and gone once the request is stopped");
  h.watch.stop();
});

// Whose the end is does not depend on where the command was started or on when the person turned away: by the owner or by a
// fork of it, before the command ended or after its notice was queued and not yet read. A fork's command is queued in the
// fork's conversation, and the request it belongs to is in the owner's.
for (const where of ["main", "fork/main-1"] as const) for (const when of ["before the command ends", "after its notice is queued and before it is read"] as const) {
  test(`a command started in ${where}, the person turns to something else ${when}: its end is kept with the request`, async () => {
    const h = host(), focus = h.attention;
    const first = focus.begin("mia", "main", [person("m1")])!;
    h.watch.watch({ agentId: "mia", conversation: where, jobId: "job-build", command: "make", onEnd: "wake", work: first });
    focus.settle(first, "waiting", "waiting for related work", "dependency");
    const away = () => { focus.begin("mia", "main", [person("m2", { workRelation: "new", steerable: false })]); h.real.discardRevoked(); };
    if (when === "before the command ends") away();
    h.end();
    await until(() => h.owed().length === 0, "the owed notice is settled");
    if (when !== "before the command ends") { assert.equal(h.inbox.pending().length, 1, "queued while the request had the focus"); away(); }
    const queued = ((h.real as unknown as { pending: Map<string, InboundMessage[]> }).pending.get("mia") ?? []).filter(message => message.id !== "m2");
    assert.deepEqual(queued.map(message => [/job-build[\s\S]*built/.test(message.text), message.noticeOf, message.conversation ?? "main", message.work, message.toolScope]),
      [[true, first.id, "main", undefined, []]], "one notice of the request, in the request's conversation, with nothing to act with");
    assert.deepEqual(h.inbox.pending().filter(row => row.message.id !== "m2").map(row => [row.message.noticeOf, row.message.conversation ?? "main", row.message.work]), [[first.id, "main", undefined]], "and that is what the durable record holds, for a restart to find");
    assert.equal(h.closed().at(-1), "done", "told, and it was");
    h.watch.stop();
  });
}

test("an instruction the host queued for a fork is not a result: when the focus moves before the fork reads it, it does not become a notice in the owner's conversation", async () => {
  const h = host(), focus = h.attention;
  const first = focus.begin("mia", "main", [person("m1")])!;
  for (const [id, text] of [["brief", "You are a fork. Compile the numbers."], ["steer", "Guidance from the one who started you: use the June ledger."]] as const)
    h.real.sendFromUser("mia", text, { messageId: id, conversation: "fork/main-1", work: first, execution: { kind: "derived", source: "child", id: "pw-1" }, steerable: false, origin: "host:fork" } as never);
  assert.equal(h.inbox.pending().length, 2, "both queued for the fork, under the request");
  focus.begin("mia", "main", [person("m2", { workRelation: "new", steerable: false })]);
  h.real.discardRevoked();
  // Read back from disk, as a restart would.
  const onDisk = new Inbox<InboundMessage>(h.inboxPath).pending().map(row => row.message);
  assert.deepEqual(onDisk.filter(message => message.noticeOf !== undefined || (message.conversation ?? "main") === "main"), [], "nothing of it is in the owner's conversation, as a notice or otherwise");
  assert.deepEqual(onDisk.map(message => message.text).filter(text => /fork|Guidance/.test(text)), [], "the instructions went with the standing they were sent under, as before");
  h.watch.stop();
});

// The same end by the other road: the person turned away and came back while the command ran, so its end is handed to the
// request by id rather than sent to whoever started it. Then they turn away again before it is read.
for (const starter of ["mia", "bo"] as const) {
  test(`a command of ${starter === "mia" ? "the owner's" : "a colleague's"}, handed to the request after it was set aside and taken up again, is still there when the focus moves once more before it is read`, async () => {
    const h = host(), focus = h.attention;
    const first = focus.begin("mia", "main", [person("m1")])!;
    h.watch.watch({ agentId: starter, conversation: "main", jobId: "job-build", command: "make SECRET=1", onEnd: "wake", work: first });
    focus.settle(first, "waiting", "waiting for related work", "dependency");
    const away = (id: string) => focus.begin("mia", "main", [person(id, { workRelation: "new", steerable: false })])!;
    focus.settle(away("m2"), "answered", "done");
    assert.ok(focus.resumePlan(focus.byId(first.id)!), "taken up again");
    h.end();
    await until(() => h.owed().length === 0, "the owed notice is settled");
    assert.equal(h.inbox.pending().length, 1, "handed to the request, which has the focus");
    away("m3"); h.real.discardRevoked();
    const kept = new Inbox<InboundMessage>(h.inboxPath).pending().map(row => row.message).filter(message => message.id !== "m3");
    assert.deepEqual(kept.map(message => [message.noticeOf, message.conversation ?? "main", message.work, message.toolScope]), [[first.id, "main", undefined, []]], "kept as a notice of the request, on disk too");
    assert.equal(h.closed().at(-1), "done", "told, and it still is");
    if (starter !== "mia") assert.doesNotMatch(JSON.stringify(kept), /SECRET|built|make/, "and of a colleague's command, nothing it ran or printed came along");
    h.watch.stop();
  });
}
