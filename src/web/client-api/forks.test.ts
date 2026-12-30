import { fixtureAdmission } from "../../testing/admission.ts";
/**
 * Background runs in `/api/v1` (INV-2710): what the page shows of a conversation's forks is what a phone reads, a fork's own
 * conversation is read as its parent's and written in by nobody, a stop is the page's stop, and a fork's steps reach `/changes`.
 *
 * The first test is the real stack (scenario.ts): an agent sends two forks out, one asks for an approval that bubbles up to the
 * parent and the other finishes; the page's projection and the v1 handlers read them, and v1 stops the waiting one. The second is a
 * real server (testing/contract-world.test.ts): the same over HTTP, with who may read what.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rmSync } from "node:fs";
import type { BoxClient } from "../../box/client.ts";
import { ForkEvents } from "../../host/fork-events.ts";
import { JobWatch } from "../../host/job-watch.ts";
import { PendingWork } from "../../host/pending-work.ts";
import { PolicyGate } from "../../host/policy.ts";
import { runEpisode } from "../../host/scenario.ts";
import { ConversationLive } from "../conversation-live.ts";
import { forkAccess, forksForConversation, forksOnPage } from "../fork-read.ts";
import { conversationIdOf } from "./conversations.ts";
import { type Caller, type ClientApiDeps, callAs } from "./frame.ts";
import { cancelFork, forkOfApproval, getFork, listConversationForks } from "./forks.ts";
import { problemsOf } from "./routes.ts";
import { OPERATIONS, SCHEMAS, SCOPE_NAMES, type Operation, type Schema } from "./schema.ts";
import { server } from "./testing/contract-world.test.ts";
import { tempDir, useTempDirCleanup } from "../../testing/temp-dir.ts";

useTempDirCleanup();

const op = (id: string) => OPERATIONS.find(operation => operation.operationId === id) as Operation;
type V1Fork = { id: string; conversationId: string; parentConversationId: string; title: string; status: string; waitingFor?: string; waitingApprovalId?: string; activity?: string; steps?: { event: string; status?: string }[] };
type PageFork = { id: string; child: string; title: string; status: string; waitingFor?: string; waitingApprovalId?: string };

test("two forks on the real stack — one waiting on a bubbled approval, one done — read alike by the page and /api/v1, and v1 stops the waiting one alone", async () => {
  const root = tempDir("agentbox-v1-forks-");
  const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(root, "fork-events.jsonl"));
  const policy = new PolicyGate({
    path: join(root, "policy.jsonl"),
    limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["read_file"], approvalRequiredCommands: [] },
  });
  const live = new ConversationLive();
  let runtime: { box: BoxClient; jobWatch: JobWatch } | undefined;
  let fronted = 0;
  const episode = await runEpisode({
    team: [{ name: "Mia" }], says: [], files: { "/home/box/work/status.txt": "ready" }, pendingWork, policy,
    jobWatch: ({ box }) => { const jobWatch = new JobWatch({ box: () => box, wake: async () => {}, log: () => {} }); runtime = { box, jobWatch }; return jobWatch; },
    onBusEvent: event => live.event(event as never),
    script: ({ system, messages }) => {
      if (/You are a fork/.test(system)) {
        // The status check needs a person's yes for read_file; the count needs nothing.
        return /Read the current status/.test(JSON.stringify(messages)) ? { call: "read_file", input: { path: "/home/box/work/status.txt" } } : { say: 'The count is 42.\nHANDOFF: {"status":"done"}' };
      }
      if (fronted++ === 0) {
        return { call: "Fork", input: { background: true, briefs: [
          { title: "Status check", scope: "Read the current status", done_when: "Status checked" },
          { title: "Count", scope: "Count to forty-two", done_when: "A number" },
        ] } };
      }
      return { say: "Both are under way." };
    },
    drive: async ({ bus, registry, frontId }) => {
      bus.sendFromUser(frontId, "Check the status and count, in the background.", fixtureAdmission());
      await bus.runExclusive(frontId, { userDriven: true });
      const until = async (what: string, ok: () => boolean) => {
        for (const deadline = Date.now() + 10_000; !ok() && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 10));
        assert.ok(ok(), what);
      };
      const forks = () => pendingWork.forks!.children(frontId);
      await until("one waits on its approval, the other is done", () => forks().some(fork => fork.status === "waiting") && forks().some(fork => fork.status === "done"));
      assert.equal(policy.pending().length, 1, "the child's approval is on the parent's Needs you");
      assert.ok(runtime);
      const { box, jobWatch } = runtime;
      const access = forkAccess({ pendingWork, bus, boxClient: () => box, jobWatch }, registry, live, () => []);
      // A run's own page reads that run whole, by its conversation, with the runs sent out of the conversation it is in (INV-3302):
      // what stopping it does is said from this record, so it is not one of a recent few of its parent's.
      const first = forks()[0]!;
      const own = forksOnPage(pendingWork, live, bus, frontId, first.child);
      assert.deepEqual(own.map(fork => [fork.id, fork.child, fork.parent]), [[first.id, first.child, first.parent]], "the run itself, and nothing sent out of it");
      assert.ok(forksOnPage(pendingWork, live, bus, frontId, "main").every(fork => fork.parent === "main"), "a conversation's page reads what it sent out, as before");
      const deps = {
        forks: access, chat: { conversations: () => [{ id: "main" }] },
        world: { agents: () => [{ id: frontId, name: "Mia", description: "", boxId: registry.box.id, boxName: "box", teams: [], hidden: false, working: false }], tasks: () => [], reachOf: () => ({ box: () => true, agent: () => true, task: () => true }) },
      } as unknown as ClientApiDeps;
      const caller = { person: { id: "dee", name: "Dee", role: "driver" }, credential: { id: "c", kind: "personal", principalId: "dee", label: "", scopes: [...SCOPE_NAMES], createdAt: "", expiresAt: "" } } as Caller;
      const v1 = (operationId: string, params: Record<string, string>, body: Record<string, unknown> = {}) => ({ ...callAs(deps, caller, op(operationId), params), body });

      // One record, two readers: what the page's chips draw is what a phone lists, run by run.
      const page = forksForConversation(pendingWork, live, bus, frontId, "main", () => []) as PageFork[];
      const listed = listConversationForks(v1("listConversationForks", { id: conversationIdOf(frontId, "main") }));
      assert.deepEqual(problemsOf(listed, SCHEMAS.ForkList as Schema), [], "a ForkList, every field documented");
      assert.deepEqual(listed.items.map(fork => [fork.id, fork.title, fork.status, fork.waitingFor, fork.waitingApprovalId, fork.conversationId]),
        page.map(fork => [fork.id, fork.title, fork.status, fork.waitingFor, fork.waitingApprovalId, conversationIdOf(frontId, fork.child)]));
      assert.deepEqual([listed.total, listed.done, listed.active], [2, 1, 1]);
      const waiting = listed.items.find(fork => fork.status === "waiting")!, done = listed.items.find(fork => fork.status === "done")!;
      const approval = policy.pending()[0]!;
      assert.equal(waiting.waitingApprovalId, approval.id, "the run names the approval its parent's Needs you lists");
      assert.deepEqual(forkOfApproval(v1("listInbox", {}), frontId, approval.id), { forkId: waiting.id }, "and the inbox item names the run that asked");

      // A stop from v1 is the page's stop: the waiting run ends, recorded aborted; the finished one is untouched; a repeat stops nothing.
      const stopped = await cancelFork(v1("cancelFork", { id: waiting.id }, { reason: "not needed" }));
      assert.deepEqual([stopped.status, stopped.stopped], ["cancelled", true]);
      await until("the child's turn ends", () => !bus.isActive(frontId, pendingWork.forks!.get(waiting.id)!.child));
      const after = getFork(v1("getFork", { id: waiting.id })) as V1Fork;
      assert.equal(after.status, "cancelled");
      assert.ok(after.steps!.some(step => step.event === "merged" && step.status === "aborted"), `the ledger says aborted: ${JSON.stringify(after.steps)}`);
      assert.equal((getFork(v1("getFork", { id: done.id })) as V1Fork).status, "done", "its sibling goes on as it was");
      assert.equal(policy.pending().length, 0, "the approval it waited on is gone with it");
      const pageAfter = new Map(forksForConversation(pendingWork, live, bus, frontId, "main").map(fork => [fork.id, fork.status]));
      assert.deepEqual([pageAfter.get(waiting.id), pageAfter.get(done.id)], ["cancelled", "done"], "the page reads the same after");
      const again = await cancelFork(v1("cancelFork", { id: waiting.id }));
      assert.deepEqual([again.status, again.stopped], ["cancelled", false], "a repeat answers the same and stops nothing");
      await bus.idle();
    },
  });
  try {
    assert.equal(episode.score.said.length > 0, true);
  } finally {
    episode.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});

test("over HTTP: the page's chips and /api/v1 read one record; a fork's conversation is readable and read-only; others' forks are 404; steps reach /changes", async t => {
  const box = await server(t, { forkReport: true });
  const dee = (await box.mint({ principalId: "dee", label: "phone", scopes: SCOPE_NAMES })).token;
  const pat = (await box.mint({ principalId: "pat", label: "phone", scopes: SCOPE_NAMES })).token;
  // An integration that reads every agent's titles and states, never conversation text.
  const blind = (await box.mint({ kind: "service", principalId: "ann", label: "board", scopes: ["chat:read", "work:read"], view: { allAgents: true } })).token;
  const read = async <T>(answer: Promise<Response>, status = 200): Promise<T> => { const response = await answer; const body = await response.json() as T; assert.equal(response.status, status, JSON.stringify(body)); return body; };

  // The page's snapshot of the Writer's conversation and v1's list: the same runs, the same states, the same waits.
  const page = await read<{ forks: PageFork[]; entries: unknown[] }>(fetch(`${box.base}/api/transcript?sync=1&agent=${box.ids.writer}&conversation=main`, { headers: box.operator }));
  const listed = await read<{ items: V1Fork[]; total: number; done: number; active: number }>(box.call(box.op("listConversationForks"), { token: dee }));
  assert.deepEqual(listed.items.map(fork => [fork.id, fork.title, fork.status, fork.waitingFor, fork.waitingApprovalId]),
    page.forks.map(fork => [fork.id, fork.title, fork.status, fork.waitingFor, fork.waitingApprovalId]));
  assert.deepEqual(listed.items.map(fork => fork.id), [box.forks.done, box.forks.waiting, box.forks.stopped, box.forks.loose], "the Writer's, oldest first, never PatBot's");
  assert.equal(listed.items.find(fork => fork.id === box.forks.waiting)?.waitingApprovalId, "ap-reach");

  // The work's breakdown, and one run's handover and chain.
  const ofWork = await read<{ items: V1Fork[]; done: number; active: number }>(box.call(box.op("listWorkForks"), { token: dee, id: box.ids.t1 }));
  assert.deepEqual([ofWork.items.map(fork => fork.id), ofWork.done, ofWork.active], [[box.forks.done, box.forks.waiting], 1, 1]);
  const one = await read<V1Fork & { handover: Record<string, unknown>; workId: string; mode: string }>(box.call(box.op("getFork"), { token: dee, id: box.forks.done }));
  assert.deepEqual(one.handover, { forwardedRequest: "How many people subscribed last month?", scope: "Read the mailing list's export", doNotTouch: ["the list itself"], doneWhen: "The month's total is known" });
  assert.deepEqual([one.workId, one.mode, one.steps!.map(step => step.event)], [box.ids.t1, "explore", ["spawned", "started", "reported"]]);

  // Its own conversation reads as any other, and takes nothing: not a message, not a stop. The page refuses the same.
  const parent = await read<{ items: { kind: string; text?: string }[] }>(box.call(box.op("listMessages"), { token: dee, id: box.main }));
  assert.ok(!parent.items.some(row => row.kind === "notice"));
  assert.ok(!JSON.stringify(page.entries).includes("Internal reminder"));
  const childId = listed.items.find(fork => fork.id === box.forks.done)!.conversationId;
  const child = await read<{ items: { kind: string; text?: string }[] }>(box.call(box.op("listMessages"), { token: dee, id: childId }));
  assert.ok(child.items.some(row => row.kind === "agent" && row.text === "Last month's total was 120."));
  const said = await read<{ code: string }>(box.call(box.op("sendMessage"), { token: dee, id: one.conversationId, body: { clientMessageId: "fork-write-0001", text: "hello" } }), 409);
  assert.equal(said.code, "fork-read-only");
  assert.equal((await read<{ code: string }>(box.call(box.op("stopTurn"), { token: dee, id: one.conversationId }), 409)).code, "fork-read-only");
  const onPage = await fetch(`${box.base}/api/prompt`, { method: "POST", headers: box.operator, body: JSON.stringify({ agent: box.ids.writer, conversation: "fork/main-figures", text: "hi" }) });
  assert.equal(onPage.status, 409);
  assert.equal(((await onPage.json()) as { code: string }).code, "fork-read-only");
  // Listing conversations still shows no fork as one of its own: the page shows it under its parent.
  const conversations = await read<{ items: { id: string }[] }>(box.call(box.op("listConversations"), { token: dee }));
  assert.ok(!conversations.items.some(row => row.id === one.conversationId));

  // Who may read a run is who may read the conversation that sent it out.
  await read(box.call(box.op("getFork"), { token: dee, id: box.forks.pat }), 404);
  await read(box.call(box.op("cancelFork"), { token: dee, id: box.forks.pat, body: {} }), 404);
  assert.equal((await read<V1Fork>(box.call(box.op("getFork"), { token: pat, id: box.forks.pat }))).id, box.forks.pat);
  await read(box.call(box.op("getFork"), { token: blind, id: box.forks.done }), 404);
  await read(box.call(box.op("listMessages"), { token: blind, id: one.conversationId }), 404);

  // What waits on Dee names the run that asked for it.
  const inbox = await read<{ items: { id: string; forkId?: string }[] }>(box.call(box.op("listInbox"), { token: dee }));
  assert.equal(inbox.items.find(item => item.id === "approval:ap-reach")?.forkId, box.forks.waiting);

  // A step is a change, after where the client was, with the conversation that sent it out; nobody else is told.
  const before = await read<{ durableSeq: number }>(box.call(box.op("getChanges"), { token: dee, query: "?since=0&limit=1000" }));
  const refused = await read<{ code: string }>(box.call(box.op("cancelFork"), { token: dee, id: box.forks.loose, body: {} }), 409);
  assert.equal(refused.code, "fork-cancel-failed", "no turn and no job to stop: never said stopped");
  const changes = await read<{ items: { seq: number; type: string; id: string; conversationId?: string }[]; durableSeq: number }>(box.call(box.op("getChanges"), { token: dee, query: `?since=${before.durableSeq}` }));
  assert.deepEqual(changes.items.filter(item => item.type === "fork").map(item => [item.id, item.conversationId]), [[box.forks.loose, box.main]]);
  assert.ok(changes.items.every(item => item.seq > before.durableSeq) && changes.durableSeq >= before.durableSeq, "the cursor goes on as before");
  const blindChanges = await read<{ items: { type: string }[] }>(box.call(box.op("getChanges"), { token: blind, query: `?since=${before.durableSeq}` }));
  assert.ok(!blindChanges.items.some(item => item.type === "fork"), "a view without conversation text is not told of runs");
  assert.equal((await read<V1Fork>(box.call(box.op("getFork"), { token: dee, id: box.forks.loose }))).status, "stuck", "and it says so");
});
