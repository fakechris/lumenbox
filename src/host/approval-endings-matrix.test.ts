/**
 * Every way an approval ends, against everyone who keeps something about it (INV-2849).
 *
 * One row per ending. Each row ends a command's approval and an Outbox draft's through a real door, and then asks every
 * party the same questions: is it gone from the gate, was it told once and as what it was, did everyone waiting on it
 * get that same outcome, did the page hear it, is it off "Needs you" and out of the chat's table, and what became of
 * the draft.
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { PushedApprovals } from "../channels/pushed-approvals.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { answerApproval } from "../web/approval-answer.ts";
import { type ApprovalSettledEvent, broadcastSettlements } from "../web/approval-broadcast.ts";
import { type DecisionWorld, decisionsFor } from "../web/decisions.ts";
import type { ApprovalEnding, ApprovalSettlement } from "./approval-ending.ts";
import { followApprovalOwners, sweepApprovals, withdrawApprovals, withdrawApprovalsOf } from "./approval-owners.ts";
import { APPROVAL_MAX_AGE_MS } from "./approval-wait.ts";
import { awaitDelegatedConsent, type DelegatedConsent } from "./delegated-consent.ts";
import { awaitForkConsent, type ForkConsentVerdict } from "./fork-consent.ts";
import { OutboxDrafts } from "./outbox-drafts.ts";
import { type PendingApproval, PolicyGate, type PolicyRequest } from "./policy.ts";
import type { ToolContext } from "./tools.ts";

useTempDirCleanup();

const T0 = Date.parse("2026-12-09T09:00:00Z");
const CHRIS = { identity: "feishu:ou_chris", chatKey: "feishu:oc_room" };
const LIMITS = { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["bash"], approvalRequiredCommands: [] };

/** One host's worth of parties around one gate. */
function world() {
  const root = tempDir("agentbox-endings-");
  let clock = T0;
  const policy = new PolicyGate({ path: join(root, "policy.jsonl"), now: () => new Date(clock), limits: LIMITS, spentSince: () => 0 });
  const drafts = new OutboxDrafts(join(root, "outbox-drafts.jsonl"), () => new Date(clock));
  const told: string[] = [];
  drafts.connect({ chatFor: () => "feishu:oc_room", deliver: async () => ({ delivered: true }), tell: (_agent, _conversation, text) => told.push(text) });
  // The listeners a running host has: the page's broadcast, and the draft (through the orchestrator's hook).
  const settlements: ApprovalSettlement[] = [];
  const page: ApprovalSettledEvent[] = [];
  const finishing: Promise<unknown>[] = [];
  policy.settlements.on(settlement => settlements.push(settlement));
  policy.settlements.on(({ approval, ending }) => finishing.push(drafts.settled(approval.id, ending)));
  broadcastSettlements(policy, event => page.push(event));
  // The chat's table asks the gate whether an approval still waits; it is told nothing.
  const pushed = new PushedApprovals(id => policy.pending().some(item => item.id === id));
  const request = (command: string, agentId = "ada"): Extract<PolicyRequest, { kind: "tool" }> => ({ kind: "tool", agentId, agentName: "Ada", tool: "bash", input: { command } });
  const ask = (command: string, agentId = "ada"): PendingApproval => {
    const decision = policy.check(request(command, agentId));
    assert.equal(decision.allow, false);
    const approval = (decision as { approval?: PendingApproval }).approval!;
    pushed.pushed(approval.id, CHRIS.identity, CHRIS.chatKey);
    return approval;
  };
  const draft = (agentId = "ada") => {
    const id = drafts.newId();
    const approval = policy.requestConfirmation({ agentId, agentName: "Ada", description: `Outbox ${id} — message to here` });
    return drafts.record({ id, agentId, agentName: "Ada", conversation: "main", kind: "message", target: "here", body: "The report is ready.", why: "they asked for it", approvalId: approval.id });
  };
  // "Needs you" as the page and /api/v1/inbox both read it (web/decisions.ts): one projection over the gate's list and the waiting drafts.
  const records: DecisionWorld = {
    tasks: () => [], questions: () => [], approvals: () => policy.pending(), drafts: () => drafts.waiting(), paused: () => [], exceptions: () => [], routinesHeld: async () => [],
    undeliverable: () => [], unanswered: () => [], nameOf: id => id, personIds: () => new Set(), agentIds: () => new Set(["ada", "vic"]), chatKeyOf: () => undefined,
    active: () => false, checkPending: () => false, workOf: () => "/home/box/work", defaultBoxId: () => "box",
  };
  const needsYou = async () => (await decisionsFor(records, { principalId: "p-chris", identities: [], sees: { box: () => true, agent: () => true, task: () => true }, all: true }, new Date(clock))).mine;
  const answerDeps = { policy, parked: () => false, deliverSystem: () => {} };
  return {
    policy, drafts, told, settlements, page, pushed, request, ask, draft, needsYou, answerDeps,
    later: (ms: number) => { clock += ms; },
    now: () => clock,
    finish: async () => { await Promise.all(finishing); },
  };
}

type World = ReturnType<typeof world>;

interface Row {
  name: string;
  /** Asks for the command's approval, when the row's door is the caller that asked; otherwise the agent's own call asks. */
  begin?(w: World): PendingApproval;
  /** How the command's approval and the draft's are each ended, through a door a running host has. */
  end(w: World, command: PendingApproval, draftApproval: string): Promise<void> | void;
  how: ApprovalEnding["how"];
  /** The rest of the ending both must carry. */
  ending: Partial<Record<string, string>>;
  draft: { status: string; agentTold: RegExp | undefined };
}

const forkContext = (signal: AbortSignal): ToolContext => ({ agent: { id: "ada" }, conversation: "fork/1", signal, forkConsentOptions: { pollMs: 5, waitMs: 5_000 } }) as unknown as ToolContext;

const ROWS: Row[] = [
  {
    name: "allowed",
    end: (w, command, draftApproval) => {
      assert.equal(answerApproval(w.answerDeps, { id: command.id, allow: true, scope: "once", decider: "user:chris" }), true);
      assert.equal(answerApproval(w.answerDeps, { id: draftApproval, allow: true, scope: "once", decider: "user:chris" }), true);
    },
    how: "allowed",
    ending: { by: "user:chris", scope: "once" },
    draft: { status: "approved", agentTold: /approved your message, and it was delivered/ },
  },
  {
    name: "refused",
    end: (w, command, draftApproval) => {
      assert.equal(answerApproval(w.answerDeps, { id: command.id, allow: false, scope: "once", decider: "user:chris", reason: "not today" }), true);
      assert.equal(answerApproval(w.answerDeps, { id: draftApproval, allow: false, scope: "once", decider: "user:chris", reason: "not today" }), true);
    },
    how: "refused",
    ending: { by: "user:chris", reason: "not today" },
    draft: { status: "rejected", agentTold: /a person in the chat refused your message/ },
  },
  {
    name: "expired",
    end: w => {
      w.later(APPROVAL_MAX_AGE_MS - 20 * 60_000); // the two asked first are past the limit; the one asked half an hour later is not
      assert.equal(sweepApprovals(w.policy, w.now()).length, 2);
    },
    how: "expired",
    ending: { by: "host" },
    draft: { status: "expired", agentTold: /nobody answered your message .* so it expired\. Nothing was sent, and nobody refused it/ },
  },
  {
    name: "withdrawn by a stop",
    // The turn waiting on the command is stopped: its signal aborts, and its wait takes the approval back.
    end: async (w, command, draftApproval) => {
      const stop = new AbortController();
      const waiting = awaitForkConsent(w.policy, w.request("rm -rf build"), { allow: false, reason: "needs approval", approval: command }, forkContext(stop.signal));
      stop.abort();
      assert.deepEqual(await waiting, { allow: false, reason: "Work cancelled while waiting for approval.", cancelled: true });
      withdrawApprovals(w.policy, approval => approval.id === draftApproval, "turn-stopped", "fork-consent");
    },
    how: "withdrawn",
    ending: { why: "turn-stopped", by: "fork-consent" },
    draft: { status: "withdrawn", agentTold: undefined },
  },
  {
    name: "withdrawn by a cancelled work",
    // An engine asks, waits, and finds its work cancelled at its next poll.
    ...(() => {
      let cancelled = false;
      let waiting: Promise<DelegatedConsent> | undefined;
      return {
        begin: (w: World) => {
          cancelled = false;
          waiting = awaitDelegatedConsent(w.policy, { agentId: "ada", agentName: "Ada", engineTool: "bash", input: { command: "rm -rf build" } }, { cancelled: () => cancelled, pollMs: 5, by: "work-control" });
          const approval = w.policy.pending().at(-1)!;
          w.pushed.pushed(approval.id, CHRIS.identity, CHRIS.chatKey);
          return approval;
        },
        end: async (w: World, _command: PendingApproval, draftApproval: string) => {
          cancelled = true;
          assert.deepEqual(await waiting, { allow: false, reason: "Work cancelled" });
          withdrawApprovals(w.policy, approval => approval.id === draftApproval, "work-cancelled", "work-control");
        },
      };
    })(),
    how: "withdrawn",
    ending: { why: "work-cancelled", by: "work-control" },
    draft: { status: "withdrawn", agentTold: undefined },
  },
  {
    name: "withdrawn by a removed agent",
    end: w => {
      assert.equal(withdrawApprovalsOf(w.policy, "ada", "user:chris").length, 2);
    },
    how: "withdrawn",
    ending: { why: "agent-removed", by: "user:chris" },
    draft: { status: "withdrawn", agentTold: undefined },
  },
];

for (const row of ROWS) {
  test(`an approval that ends ${row.name}: every party hears it once, as what it was`, async () => {
    const w = world();
    const command = row.begin?.(w) ?? w.ask("rm -rf build");
    const drafted = w.draft();
    // Somebody else's approval, asked half an hour later, which must outlive all of it.
    w.later(30 * 60_000);
    const other = w.ask("rm -rf dist", "vic");
    // Two callers blocked on the one command.
    const first = w.policy.settlements.wait(command), second = w.policy.settlements.wait(command);
    assert.deepEqual((await w.needsYou()).map(item => [item.kind, item.ref]).sort(), [["approval", command.id], ["approval", other.id], ["outbox", drafted.id]].sort());
    assert.deepEqual(w.pushed.awaited(CHRIS), { approvalId: other.id, ended: false }, "the newest still waiting in that chat");

    await row.end(w, command, drafted.approvalId);
    await w.finish();

    // The gate no longer lists either; the other agent's is untouched.
    assert.deepEqual(w.policy.pending().map(item => item.id), [other.id]);
    // Exactly one settlement each, with the real outcome.
    const about = (id: string) => w.settlements.filter(settlement => settlement.approval.id === id);
    for (const id of [command.id, drafted.approvalId]) {
      assert.equal(about(id).length, 1, `${id === command.id ? "the command" : "the draft"} is settled once`);
      assert.equal(about(id)[0]!.ending.how, row.how);
    }
    assert.deepEqual({ ...about(command.id)[0]!.ending }, { how: row.how, ...row.ending, ...("reason" in about(command.id)[0]!.ending ? { reason: (about(command.id)[0]!.ending as { reason?: string }).reason } : {}) });
    assert.equal(w.settlements.some(settlement => settlement.approval.id === other.id), false);
    // Every waiter is released with that same outcome: nobody works it out.
    assert.deepEqual([(await first.ended).how, (await second.ended).how], [row.how, row.how]);
    assert.equal(w.policy.settlements.endingOf(command.id)?.how, row.how);
    // The page hears it, as what it was.
    assert.deepEqual(w.page.filter(event => event.id === command.id), [{ type: "approval_settled", id: command.id, agentId: "ada", how: row.how, ...(row.how === "allowed" ? { scope: "once" } : {}) }]);
    assert.equal(w.page.filter(event => event.id === drafted.approvalId).length, 1);
    // Needs you lists neither, and the chat's table no longer has it as something a word could answer.
    assert.deepEqual((await w.needsYou()).map(item => [item.kind, item.ref]), [["approval", other.id]]);
    assert.deepEqual(w.pushed.awaited(CHRIS), { approvalId: other.id, ended: false });
    w.policy.deny(other.id, "user:chris");
    assert.deepEqual(w.pushed.awaited(CHRIS)?.ended, true, "with nothing waiting there, a word is told the consent is gone");
    w.pushed.forgetEnded(CHRIS);
    assert.equal(w.pushed.awaited(CHRIS), undefined);
    // The draft attached to it is settled accordingly, and its agent told the truth or nothing.
    const settledDraft = w.drafts.get(drafted.id)!;
    assert.equal(settledDraft.status, row.draft.status);
    assert.equal(w.drafts.waiting().length, 0);
    const told = w.told.filter(text => text.includes(drafted.id));
    if (row.draft.agentTold === undefined) assert.deepEqual(told, []);
    else {
      assert.equal(told.length, 1);
      assert.match(told[0]!, row.draft.agentTold);
    }
    if (row.how !== "refused") assert.equal(/refused by|refused your/.test(told.join(" ")), false, "only a person's no is worded as one");
    // A late answer on any surface answers nothing.
    assert.equal(answerApproval(w.answerDeps, { id: command.id, allow: true, scope: "once", decider: "user:dee" }), false);
    assert.equal(about(command.id).length, 1);
  });
}

test("two devices answering one approval at once: the first wins in one step, and it is told once", () => {
  const w = world();
  const command = w.ask("rm -rf build");
  const answers = [
    answerApproval(w.answerDeps, { id: command.id, allow: true, scope: "once", decider: "user:chris device:phone" }),
    answerApproval(w.answerDeps, { id: command.id, allow: false, scope: "once", decider: "user:chris device:laptop" }),
  ];
  assert.deepEqual(answers, [true, false]);
  assert.deepEqual(w.settlements.map(settlement => settlement.ending), [{ how: "allowed", by: "user:chris device:phone", scope: "once" }]);
  assert.deepEqual(w.page.map(event => event.how), ["allowed"]);
});

test("two waiters on one approval are both let through when it is allowed, and nothing is asked again", async () => {
  const w = world();
  const waiting = (): Promise<DelegatedConsent> => awaitDelegatedConsent(w.policy, { agentId: "ada", agentName: "Ada", engineTool: "bash", input: { command: "make deploy" } }, { pollMs: 5, waitMs: 5_000 });
  const first = waiting(), second = waiting();
  assert.equal(w.policy.pending().length, 1, "the same call in the same box is one approval");
  const approval = w.policy.pending()[0]!;
  assert.equal(answerApproval(w.answerDeps, { id: approval.id, allow: true, scope: "once", decider: "user:chris" }), true);
  assert.deepEqual([await first, await second], [{ allow: true }, { allow: true }]);
  assert.deepEqual(w.policy.pending(), [], "the second waiter's repeat opens no second approval");
  assert.equal(w.settlements.length, 1);
  // The grant was for the callers that waited: the same words later are asked about again.
  assert.equal(w.policy.check(w.request("make deploy")).allow, false);
});

test("two forks waiting on one approval both go on when it is allowed", async () => {
  const w = world();
  const command = w.ask("make deploy");
  const fork = (): Promise<ForkConsentVerdict> => awaitForkConsent(w.policy, w.request("make deploy"), { allow: false, reason: "needs approval", approval: command }, forkContext(new AbortController().signal));
  const first = fork(), second = fork();
  assert.equal(w.policy.grant(command.id, "user:chris", "once"), true);
  assert.deepEqual([await first, await second], [{ allow: true }, { allow: true }]);
  assert.deepEqual(w.policy.pending(), []);
});

test("a refusal releases every waiter as refused and leaves no second card behind", async () => {
  const w = world();
  const waiting = (): Promise<DelegatedConsent> => awaitDelegatedConsent(w.policy, { agentId: "ada", agentName: "Ada", engineTool: "bash", input: { command: "make deploy" } }, { pollMs: 5, waitMs: 5_000 });
  const first = waiting(), second = waiting();
  const asked: string[] = [];
  w.policy.onApprovalRequested = approval => asked.push(approval.id);
  assert.equal(w.policy.deny(w.policy.pending()[0]!.id, "user:chris"), true);
  const refused = { allow: false, reason: "A person refused this call.", asked: true };
  assert.deepEqual([await first, await second], [refused, refused]);
  assert.deepEqual(asked, [], "finding out how it ended asks the person nothing");
  assert.deepEqual(w.policy.pending(), []);
});

test("a wait that runs out of time expires its approval: told as time, to the page too, and never as a person", async () => {
  const w = world();
  const outcome = await awaitDelegatedConsent(w.policy, { agentId: "ada", agentName: "Ada", engineTool: "bash", input: { command: "make deploy" } }, { pollMs: 5, waitMs: 20 });
  assert.deepEqual(outcome, { allow: false, reason: "Nobody answered the request for consent in time; the call is not made.", timedOut: true, asked: true });
  assert.deepEqual(w.settlements.map(settlement => settlement.ending), [{ how: "expired", by: "delegated-consent", reason: "nobody answered in time; the delegated call was not made" }]);
  assert.deepEqual(w.page.map(event => event.how), ["expired"]);
  assert.deepEqual(w.policy.pending(), []);
});

test("removing an agent withdraws what it asked for and nothing else: an approval asked under another id stays", () => {
  const w = world();
  const ada = w.ask("rm -rf build"), door = w.ask("rm -rf dist", "mcp:p-chris");
  assert.deepEqual(withdrawApprovalsOf(w.policy, "ada", "host"), [ada.id]);
  assert.deepEqual(sweepApprovals(w.policy, w.now()), [], "the sweep ends what is old, never what it cannot find on a roster");
  assert.deepEqual(w.policy.pending().map(item => item.id), [door.id]);
  assert.deepEqual(w.page, [{ type: "approval_settled", id: ada.id, agentId: "ada", how: "withdrawn" }]);
});

test("a listener that throws keeps nobody else from hearing an ending, and changes no answer", () => {
  const w = world();
  const heard: string[] = [];
  w.policy.settlements.on(() => { throw new Error("a broken surface"); });
  w.policy.settlements.on(settlement => heard.push(settlement.ending.how));
  const command = w.ask("rm -rf build");
  assert.equal(w.policy.grant(command.id, "user:chris"), true);
  assert.deepEqual(heard, ["allowed"]);
  assert.equal(w.policy.check(w.request("rm -rf build")).allow, true, "the grant stands");
});

test("only generic approvals for the answered request leave the inbox, live and on restart", async () => {
  for (const restart of [false, true]) {
    const { policy, request, page } = world();
    const work = { id: "w1", owner: "ada", conversation: "main", taskId: "t1", generation: 1, epoch: 0 };
    const returnTo = { work, conversation: "main" };
    const ask = (command: string, stamp = work) => {
      const result = policy.check({ ...request(command), returnTo: { ...returnTo, work: stamp } });
      assert.ok(!result.allow && result.approval);
      return result.approval.id;
    };
    const obsolete = ask("step one"), parked = ask("step two"), newer = ask("step three", { ...work, generation: 2 });
    const draft = policy.requestConfirmation({ returnTo, agentId: "ada", agentName: "Ada", description: "send draft" });
    const task = (status: string) => ({ status: "done", workRoot: { state: { ...work, status } } }) as unknown as import("./tasks.ts").Task;
    let changed!: (value: ReturnType<typeof task>) => void;
    followApprovalOwners(policy, {
      onWorkChange: notify => { changed = notify; },
      list: () => [task(restart ? "answered" : "running")],
    }, id => id === parked);
    if (!restart) {
      changed(task("waiting"));
      assert.equal(policy.pending().length, 4);
      changed(task("answered"));
    }
    changed(task("answered"));
    assert.deepEqual(policy.pending().map(a => a.id).sort(), [parked, newer, draft.id].sort());
    assert.equal(policy.grant(obsolete, "user:p-chris"), false);
    assert.deepEqual(page.map(e => e.how), ["withdrawn"]);
  }
});
