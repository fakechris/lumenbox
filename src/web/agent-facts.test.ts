/** A row's four facts, folded per agent, and the marker order blocked > unread > working (INV-1625); what waits is the person's own list (INV-2350). */

import type { ExceptionEntry } from "../host/exceptions.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ConversationState } from "../host/conversation-state.ts";
import { AgentFacts, agentFactsRoute, agentWaits } from "./agent-facts.ts";
import { isDecision, listedItem } from "../host/attention.ts";
import type { Draft } from "../host/outbox-drafts.ts";
import type { PendingApproval } from "../host/policy.ts";
import type { WatchedQuestion } from "../host/question-expiry.ts";
import type { Task } from "../host/tasks.ts";
import { type DecisionWorld, decisionNames, decisionsFor, type Viewer, viewerOf } from "./decisions.ts";
import { Principals } from "../host/principals.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function harness() {
  const working = new Set<string>();
  const state = new ConversationState();
  const facts = new AgentFacts(state, { working: id => working.has(id) });
  return { working, state, facts };
}

test("a turn's prose counts once per conversation until the turn ends; the person's own words and a teammate's add nothing", () => {
  const { facts, working } = harness();
  working.add("vic");
  facts.noteTurnEvent({ type: "turn_started", agentId: "vic" });
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "main" });
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "main" });
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "goal-3" });
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "fork/main-mw8okccx-1" }); // a fork's own thread, which nobody opens
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "peer-dfa44d7423a287c53170a4c3a40e8980" }); // a peer thread, hidden from the UI
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "work-0123456789abcdef0123456789abcdef" });
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "audit-0123456789abcdef0123456789abcdef" });
  assert.equal(facts.state.summary("vic", "peer-dfa44d7423a287c53170a4c3a40e8980").unreadCount, 0, "hidden threads do not record unread activity");
  // Even a legacy unread record already persisted in conversation-state.jsonl for a hidden thread is ignored.
  facts.state.note({ kind: "agentSaid", agentId: "vic", conversation: "peer-dfa44d7423a287c53170a4c3a40e8980" });
  assert.equal(facts.forAgent("vic").unreadCount, 2);
  assert.deepEqual(facts.forAgent("vic").unreadIn, [{ conversation: "main", count: 1 }, { conversation: "goal-3", count: 1 }], "and the row says where, so a count is never one the page cannot lead to: hidden threads are not counted");
  assert.equal(facts.forAgent("vic").marker, "unread", "unread outranks working");
  // INV-2398: the step it is on, as the working line says it, for a page opened mid-turn; gone with the turn.
  facts.noteTurnEvent({ type: "tool_start", agentId: "vic", tool: "bash", input: { command: "python report.py" } });
  assert.deepEqual(facts.forAgent("vic").doing, { conversation: "main", phrase: { en: "running a command (python)", zh: "运行命令(python)" } });
  facts.noteTurnEvent({ type: "turn_ended", agentId: "vic", conversation: "main" }); // the turn in main ended: the one terminal event (INV-2850)
  assert.equal(facts.forAgent("vic").doing, undefined);
  working.delete("vic");
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "main" });
  assert.equal(facts.forAgent("vic").unreadCount, 3);
  facts.noteInbound("vic", "main", { fromId: "user" });
  facts.noteInbound("vic", "main", { fromId: "bob-id" });
  facts.noteInbound("vic", "main", { fromId: "user", origin: "host:jobs" });
  assert.equal(facts.forAgent("vic").unreadCount, 3, "nothing the person or the host or a teammate sends is unread");
  facts.noteTurnEvent({ type: "message_sent" } as { type: string });
  assert.equal(facts.forAgent("vic").unreadCount, 3);
});

test("waiting on the person is their own list: an outbox draft, stale authority and a held routine wait on the row as in the inbox, and one person's item is not another's (INV-2350)", async () => {
  const { facts, state } = harness();
  const drafts: Draft[] = [], tasks: Task[] = [], held: { slug: string; name: string; at: string; by: string; code: string; reason: string; agentId?: string }[] = [];
  const questions: WatchedQuestion[] = [], approvals: PendingApproval[] = [], stalled: ExceptionEntry[] = [];
  const handovers: { id: string; agentId: string; agentName: string; instruction: string; reason: string; conversation?: string }[] = [];
  const dir = tempDir("agentbox-agent-facts-");
  const roster = new Principals(join(dir, "principals.json"));
  roster.save([{ id: "ann", name: "Ann", role: "driver", identities: ["feishu:ou_ann"] }, { id: "bea", name: "Bea", role: "driver", identities: [] }]);
  const world = { tasks: () => tasks, questions: () => questions, approvals: () => approvals, drafts: () => drafts, paused: () => [], exceptions: () => stalled, routinesHeld: async () => held, handovers: () => handovers,
    undeliverable: () => [], unanswered: () => [], nameOf: decisionNames(() => undefined, roster), holderName: (account: string) => roster.signedIn(account)?.name, personIds: () => new Set(["ann", "bea"]), agentIds: () => new Set(["ada", "vic"]),
    chatKeyOf: () => undefined, active: () => false, checkPending: () => false, workOf: () => "/work", defaultBoxId: () => "default" } as unknown as DecisionWorld;
  const sees = { agent: () => true, box: () => true, task: () => true };
  const ann: Viewer = { principalId: "ann", identities: ["feishu:ou_ann"], all: false, sees }, bea: Viewer = { principalId: "bea", identities: [], all: false, sees };
  const operator: Viewer = { principalId: "", identities: [], all: true, sees };
  // The row agrees with the inbox: every agent the person's decisions are with is waiting, and no other.
  const agree = async (viewer: Viewer) => {
    const waits = await agentWaits(world, viewer);
    const inbox = new Set((await decisionsFor(world, viewer)).mine.filter(item => isDecision(item)).map(item => item.agentId));
    for (const id of ["ada", "vic"]) assert.equal(facts.forAgent(id, waits).awaiting !== undefined, inbox.has(id), `${viewer.principalId || "operator"} on ${id}`);
    return waits;
  };

  drafts.push({ id: "d1", agentId: "ada", agentName: "Ada", conversation: "main", kind: "message", target: "feishu:oc_team", body: "The report is ready", why: "you asked", approvalId: "ap1", createdAt: "2026-11-29T01:00:00.000Z", status: "waiting" } as Draft);
  let waits = await agree(ann);
  assert.equal(facts.forAgent("ada", waits).awaiting?.kind, "outbox", "a draft the agent wants to send waits on whoever reaches it");
  assert.equal(facts.forAgent("ada", waits).marker, "blocked");
  drafts.length = 0;

  // A close proposal closes by itself: to read, so it waits on nobody's row (docs/121 §8a row 8).
  const base = { title: "Old thread", status: "doing", requester: "ann", assigneeId: "vic", history: [], createdAt: "2026-11-28T00:00:00.000Z", updatedAt: "2026-11-28T00:00:00.000Z" };
  tasks.push({ ...base, id: "t1", closeProposal: { by: "vic", at: "2026-11-29T00:00:00.000Z", reason: "superseded", decideBy: "2026-11-30T00:00:00.000Z" } } as Task);
  assert.equal(facts.forAgent("vic", await agree(ann)).awaiting, undefined, "a close proposal asks nothing of Ann");
  tasks.length = 0;
  // Work whose authority went stale waits on the person whose word it was.
  tasks.push({ ...base, id: "t1", mandate: { by: "ann", strength: "explicit", grantedAt: "2026-11-28T00:00:00.000Z", stale: { at: "2026-11-29T00:00:00.000Z", reasons: ["requester-cannot-drive"] } } } as Task);
  waits = await agree(ann);
  assert.equal(facts.forAgent("vic", waits).awaiting?.kind, "reauthorize", "Ann's work: hers to re-authorise or stop");
  waits = await agree(bea);
  assert.equal(facts.forAgent("vic", waits).awaiting, undefined, "Bea shares the sandbox; Ann's re-authorising does not wait on her");
  assert.deepEqual(facts.forAgent("vic", waits).waitingOn, { kind: "reauthorize", name: "Ann" }, "she is told whom it waits on instead");
  assert.equal(facts.forAgent("vic", waits).marker, undefined);
  tasks.length = 0;

  held.push({ slug: "daily", name: "Daily digest", at: "2026-11-29T02:00:00.000Z", by: "host", code: "failing", reason: "failed 3 times", agentId: "ada" });
  waits = await agree(bea);
  assert.equal(facts.forAgent("ada", waits).awaiting?.kind, "routine-paused", "a routine the host held waits until somebody resumes it");
  held.length = 0;

  // A desktop an agent handed over, and the credentials a task was stopped for, wait on the row as in the inbox and the pill (INV-2880): they were the
  // conversation's own card, so the row and the sidebar said nothing while the pill said 1.
  handovers.push({ id: "h1", agentId: "ada", agentName: "Ada", instruction: "Sign in to the bank", reason: "it needs your login", conversation: "main" });
  assert.equal(facts.forAgent("ada", await agree(bea)).awaiting?.kind, "handover", "a desktop handed over waits on whoever reaches the agent, as a secret does");
  handovers.length = 0;
  tasks.push({ title: "Charge the card", status: "blocked", requester: "ann", assigneeId: "vic", createdAt: "2026-11-28T00:00:00.000Z", updatedAt: "2026-11-29T00:00:00.000Z", id: "t1", waitingOn: "credentials: STRIPE_KEY (to charge)",
    history: [{ at: "2026-11-29T00:00:00.000Z", by: "host", status: "blocked", note: "before this can start: STRIPE_KEY" }] } as Task);
  waits = await agree(ann);
  assert.equal(facts.forAgent("vic", waits).awaiting?.kind, "credentials", "work stopped for credentials waits on the person whose work it is");
  assert.equal(facts.forAgent("vic", await agree(bea)).awaiting, undefined, "and not on Bea, who only shares the sandbox");
  tasks.length = 0;

  // A routine whose windows keep being skipped is one decision, in the inbox and on its agent's row, with nobody handing it over (INV-2646).
  const skipped = (code: string): ExceptionEntry => ({ id: `x-${code}`, kind: "routine", subject: `watch-${code}`, agent: "ada", reason: "", attempt: 4, firstAt: "2026-12-03T04:00:00.000Z", at: "2026-12-03T04:30:00.000Z",
    skip: { name: "Watch", code, count: 4, since: "2026-12-03T04:00:00.000Z", reason: "Ada is paused" } });
  stalled.push(skipped("host_down"));
  assert.equal(facts.forAgent("ada", await agree(bea)).awaiting, undefined, "windows the host was down for are on the exception list and ask nobody for anything");
  stalled.push(skipped("member_paused"));
  assert.equal(facts.forAgent("ada", await agree(bea)).awaiting?.kind, "exception", "an agent paused under its routine waits on a person");
  assert.deepEqual((await decisionsFor(world, bea)).mine.map(item => [item.ref, item.stall?.count]), [["x-member_paused", 4]]);
  held.push({ slug: "watch-member_paused", name: "Watch", at: "2026-12-03T04:00:00.000Z", by: "host", code: "missing_credentials", reason: "its key is not in the vault", agentId: "ada" });
  assert.deepEqual((await decisionsFor(world, bea)).mine.map(item => item.kind), ["routine-paused"], "one the host also paused is the paused item alone");
  held.length = 0; stalled.length = 0;

  // A question put to Ann, asked in her chat: hers on the row as in the inbox; for Bea, the agent waits on somebody else.
  questions.push({ id: "q1", agentId: "ada", agentName: "Ada", conversation: "feishu-1", question: "Which account?", askedAt: 0, expiresAt: Date.now() + 60_000, forPerson: "ann" } as WatchedQuestion);
  assert.equal(facts.forAgent("ada", await agree(ann)).awaiting?.reason, "Which account?");
  assert.deepEqual(facts.forAgent("ada", await agree(bea)).waitingOn, { kind: "question", name: "Ann" });
  // Asked in a chat by Ann's own linked account: the record holds the chat identity, and Bea still reads Ann's name (INV-2360).
  questions[0] = { ...questions[0]!, forPerson: undefined, asker: "feishu:ou_ann" } as WatchedQuestion;
  assert.deepEqual(facts.forAgent("ada", await agree(bea)).waitingOn, { kind: "question", name: "Ann" });
  // Asked in a chat by an account nobody on the roster answers to: Bea is told it waits on somebody else, never the account id.
  questions[0] = { ...questions[0]!, forPerson: undefined, asker: "feishu:ou_stranger" } as WatchedQuestion;
  waits = await agree(bea);
  assert.deepEqual(facts.forAgent("ada", waits).waitingOn, { kind: "question" });
  assert.ok(!JSON.stringify(facts.forAgent("ada", waits)).includes("ou_stranger"), "the account id appears nowhere on the row");
  questions.length = 0;

  // Nobody signed in, the desktop on its own: the operator is waited on for everything, as before.
  approvals.push({ id: "ap2", agentId: "vic", agentName: "Vic", description: "bash — cp report.md outbox/", requestedAt: "2026-11-29T03:00:00.000Z" } as PendingApproval);
  waits = await agree(operator);
  assert.equal(facts.forAgent("vic", waits).awaiting?.kind, "approval");
  state.viewed("vic", "main");
  assert.equal(facts.forAgent("vic", waits).marker, "blocked", "looking does not answer the approval");
  approvals.length = 0;
  // An agent at its spend line resumes by itself tomorrow: to read, so its row waits on nobody (docs/121 §8a row 25).
  waits = await agentWaits({ ...world, listed: () => listedItem.spendLimits([{ agentId: "ada", day: "2026-11-29" }], world.nameOf) }, operator);
  assert.equal(facts.forAgent("ada", waits).awaiting, undefined);
  assert.equal(facts.forAgent("ada").awaiting, undefined, "and a row read with no person's list waits on nobody");
  rmSync(dir, { recursive: true, force: true });
});

test("the page's writes: viewed clears, unread restores, each for the person looking alone; a stranger is refused, an unknown agent is 404 (INV-2708)", async () => {
  const { facts } = harness();
  facts.soleAdmin = () => "pat";
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "main" });
  const call = (route: string, body: Record<string, unknown>, reader = "", refused = false) => agentFactsRoute(route, facts, { readJson: async () => body, refused: () => refused, hasAgent: id => id === "vic", reader });
  const rowFor = (reader: string) => facts.forAgent("vic", { awaiting: new Map(), waitingOn: new Map(), reader });
  assert.equal(await call("GET /api/agents", {}), undefined);
  assert.equal((await call("POST /api/agents/viewed", { id: "vic" }, "", true))?.status, 0);
  assert.equal((await call("POST /api/agents/viewed", { id: "nobody" }))?.status, 404);
  const viewed = await call("POST /api/agents/viewed", { id: "vic", conversation: "main" });
  assert.equal(viewed?.status, 200);
  assert.equal(rowFor("").unreadCount, 0);
  assert.equal(rowFor("pat").unreadCount, 0, "the operator and the one Admin are one reader");
  assert.equal(rowFor("dee").unreadCount, 1, "another member's look clears nothing of Dee's");
  facts.noteTurnEvent({ type: "turn_ended", agentId: "vic", conversation: "main" }); // the turn in main ended: the one terminal event (INV-2850)
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "main" });
  assert.deepEqual([rowFor("pat").unreadCount, rowFor("dee").unreadCount], [1, 2], "what arrives after counts for every reader");
  await call("POST /api/agents/viewed", { id: "vic" }, "dee");
  assert.deepEqual([rowFor("pat").unreadCount, rowFor("dee").unreadCount], [1, 0], "Dee's look is hers");
  const again = await call("POST /api/agents/unread", { id: "vic" });
  assert.equal((again!.body as { unreadCount: number }).unreadCount, 1);
  assert.equal(rowFor("").marker, "unread");
  assert.equal(rowFor("dee").marker, undefined, "and marking unread is the marker's own too");
});

test("in an organisation a row moves for whose exchange it is: another member's lifts nothing, a turn that is nobody's lifts it for all; one person's own installation is as before (INV-3381)", () => {
  let clock = Date.parse("2026-12-06T10:00:00.000Z"), answering: string | undefined;
  const state = new ConversationState(undefined, () => { clock += 1000; return new Date(clock); });
  const facts = new AgentFacts(state, { working: () => false, person: () => answering });
  const mine = (reader: string) => facts.forAgent("mia", { awaiting: new Map(), waitingOn: new Map(), reader }).mine;
  const exchange = (person: string | undefined) => { answering = person; facts.noteTurnEvent({ type: "text", agentId: "mia", conversation: "main" }); facts.noteTurnEvent({ type: "turn_ended", agentId: "mia", conversation: "main" }); };
  facts.noteInbound("mia", "main", { fromId: "user" }, "bo");
  exchange("bo");
  assert.equal(mine("ada"), undefined, "one person's own: the row's facts order it");
  facts.organisation = () => true;
  assert.deepEqual(mine("ada"), { unread: false });
  assert.deepEqual(mine("bo"), { at: "2026-12-06T10:00:02.000Z", unread: true });
  assert.equal(facts.forAgent("mia", { awaiting: new Map(), waitingOn: new Map(), reader: "ada" }).unreadCount, 1, "Ada's row still counts it");
  facts.soleAdmin = () => "ada";
  exchange("ada");
  assert.deepEqual(mine("ada"), { at: "2026-12-06T10:00:03.000Z", unread: true });
  facts.state.viewed("mia", "main", undefined, facts.readerOf("ada"));
  assert.equal(mine("ada")?.unread, false, "the one Admin's look is kept as the operator's, and counts");
  exchange(undefined);
  assert.deepEqual([mine("ada"), mine("bo")], [{ at: "2026-12-06T10:00:05.000Z", unread: true }, { at: "2026-12-06T10:00:05.000Z", unread: true }]);
  assert.equal(mine(""), undefined, "the operator's list is nobody's own");
});

test("one conversation's turn ending clears neither another conversation's reply nor what the agent is doing there (01-F2)", () => {
  const { facts, working } = harness();
  working.add("vic");
  // A turn in main is streaming its reply and running a command; a chat thread's turn of the same agent starts and ends beside it.
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "main" });
  facts.noteTurnEvent({ type: "tool_start", agentId: "vic", conversation: "main", tool: "bash", input: { command: "python report.py" } });
  facts.noteTurnEvent({ type: "tool_start", agentId: "vic", conversation: "chat/room", tool: "bash", input: { command: "ls" } });
  assert.equal(facts.forAgent("vic").doing?.conversation, "chat/room", "the row says the newest step");
  // A request to interrupt, and the older events made from the ending, are not endings.
  for (const type of ["turn_interrupted", "turn_finished", "turn_failed"]) facts.noteTurnEvent({ type, agentId: "vic", conversation: "chat/room" });
  assert.equal(facts.forAgent("vic").doing?.conversation, "chat/room");
  facts.noteTurnEvent({ type: "turn_ended", agentId: "vic", conversation: "chat/room" });
  assert.deepEqual(facts.forAgent("vic").doing, { conversation: "main", phrase: { en: "running a command (python)", zh: "运行命令(python)" } }, "main's step is still what it is doing");
  facts.noteTurnEvent({ type: "text", agentId: "vic", conversation: "main" });
  assert.equal(facts.forAgent("vic").unreadCount, 1, "the reply still streaming in main is counted once, not again");
  facts.noteTurnEvent({ type: "turn_ended", agentId: "vic", conversation: "main" });
  assert.equal(facts.forAgent("vic").doing, undefined);
});

test("a viewer is known by the ids the roster folded into them, as by their sign-ins (INV-3422)", () => {
  const reach = { agent: () => true, box: () => true, task: () => true };
  assert.deepEqual(viewerOf({ id: "p-ada", identities: ["web:ada"], aliases: ["p-ada-before"] }, reach).identities, ["web:ada", "p-ada-before"]);
  assert.deepEqual(viewerOf(undefined, reach).identities, []);
});
