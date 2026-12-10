/**
 * Every way a secret request, a desktop handover and a question end, against everyone who lists them (INV-2849).
 *
 * One row per kind and ending, each ended through the door a running host uses. After each: the wait is off its table,
 * it was settled once and as what it was, the page was sent `wait_settled` with its id, and it is on neither "Needs you"
 * nor the client API's inbox — while another agent's wait of the same kind (for a secret, of the same name) still is.
 * A restart ends nothing: what was asked is still listed, and still answerable.
 */

import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { inboxItems, itemIdOf } from "../web/client-api/inbox.ts";
import { type DecisionWorld, decisionsFor } from "../web/decisions.ts";
import { type Handover, handBack, handOverFor } from "../web/handover-requests.ts";
import { type SecretRequest, answerSecret, dismissSecret, withdrawSecrets } from "../web/secret-requests.ts";
import { secretAsker } from "../web/secret-routes.ts";
import { type WaitSettledEvent, agentRemoved, broadcastWaits } from "../web/wait-events.ts";
import { PersonWaits, type WaitEnding } from "./person-waits.ts";
import { PolicyGate } from "./policy.ts";
import { QuestionWatch } from "./question-expiry.ts";

useTempDirCleanup();

const WORK = { id: "w-1" } as never;
/**
 * The one clock of this file. Every read that depends on time is given it — the watch's list, "Needs you", the inbox — so
 * no row depends on when the test runs. (It used to read "Needs you" by the real clock against this fixed date, and the
 * question rows failed nine minutes after it.)
 */
const T0 = Date.parse("2026-12-10T09:00:00Z");
const AT = new Date(T0);

/** One host's tables over one home directory; `open` again over the same directory is a restart. */
function open(root: string) {
  const logs: string[] = [];
  const secrets = new PersonWaits<SecretRequest>(join(root, "secret-requests.jsonl"), line => logs.push(line));
  const handovers = new PersonWaits<Handover>(join(root, "handovers.jsonl"), line => logs.push(line));
  const questions = new QuestionWatch(join(root, "questions.jsonl"));
  const policy = new PolicyGate({ path: join(root, "policy.jsonl"), spentSince: () => 0 });
  const page: WaitSettledEvent[] = [], told: string[] = [], vault: { id: string; grants?: unknown }[] = [];
  broadcastWaits({ secrets, handovers, questions }, event => page.push(event));
  const secretDeps = { pending: secrets, vault: { setSecret: (input: { id: string; grants?: unknown }) => { vault.push(input); } }, deliverSystem: (_agent: string, text: string) => { told.push(text); }, log: (line: string) => logs.push(line) };
  const askSecret = secretAsker({ pending: secrets, broadcast: () => {}, publicUrl: () => undefined, log: line => logs.push(line) });
  const handOver = handOverFor({ waits: handovers, registry: { tryGet: () => undefined, boxOf: () => { throw new Error("no box"); }, box: { id: "box" } } as never, broadcast: () => {} });
  // "Needs you", as the page and /api/v1/inbox both read it.
  const records: DecisionWorld = {
    tasks: () => [], questions: () => questions.list(T0), approvals: () => policy.pending(), drafts: () => [], paused: () => [], exceptions: () => [], routinesHeld: async () => [],
    undeliverable: () => [], unanswered: () => [], nameOf: id => id, personIds: () => new Set(), agentIds: () => new Set(["ada", "vic"]), chatKeyOf: () => undefined,
    active: () => false, checkPending: () => false, workOf: () => "/home/box/work", defaultBoxId: () => "box",
    secrets: () => secrets.list(), handovers: () => handovers.list(),
  };
  const viewer = { principalId: "p-chris", identities: [], sees: { box: () => true, agent: () => true, task: () => true }, all: true };
  const needsYou = async () => (await decisionsFor(records, viewer, AT)).mine.map(itemIdOf).sort();
  const inbox = async () => {
    const call = {
      caller: { person: { id: "p-chris", name: "Chris", role: "admin" }, credential: { kind: "personal" } }, params: {},
      deps: {
        world: { reachOf: () => viewer.sees, tasks: () => [] },
        decisions: { inbox: async () => { const found = await decisionsFor(records, viewer, AT); return { items: [...found.mine, ...found.unread], approvals: policy.pending(), drafts: [], tasks: [], secrets: secrets.list() }; } },
      },
    };
    return (await inboxItems(call as never)).map(item => item.id).sort();
  };
  return { secrets, handovers, questions, policy, page, told, vault, logs, secretDeps, askSecret, handOver, needsYou, inbox };
}

type World = ReturnType<typeof open>;

interface Asked { id: string; listedAs: string }

const KINDS = {
  secret: {
    ask: (w: World, agentId: string): Asked => {
      w.askSecret({ agentId, agentName: agentId, group: `ask-${agentId}`, items: [{ id: "GITHUB_TOKEN", kind: "secret", description: "to push" }], work: WORK, conversation: "main" });
      const asked = w.secrets.list().find(row => row.agentId === agentId)!;
      // The first to ask for a name is listed by the name, as clients know it; a second agent's request for it by its own id.
      return { id: asked.waitId, listedAs: `secret:${asked.listedAs}` };
    },
    waiting: (w: World) => w.secrets.list().map(row => row.waitId),
  },
  handover: {
    ask: (w: World, agentId: string): Asked => {
      w.handOver({ agentId, agentName: agentId, instruction: "sign in", reason: "auth", work: WORK, conversation: "main" });
      const asked = w.handovers.list().findLast(row => row.agentId === agentId)!;
      return { id: asked.waitId, listedAs: `handover:${asked.id}` };
    },
    waiting: (w: World) => w.handovers.list().map(row => row.waitId),
  },
  question: {
    ask: (w: World, agentId: string): Asked => {
      const { question } = w.questions.ask({ agentId, agentName: agentId, conversation: "main", question: "Which account?", work: WORK, now: T0 - 60_000, ttlMs: (agentId === "ada" ? 10 : 60) * 60_000 });
      return { id: question.id, listedAs: `question:${question.id}` };
    },
    waiting: (w: World) => w.questions.list(T0).map(row => row.id),
  },
} as const;

type Kind = keyof typeof KINDS;

interface Row {
  kind: Kind;
  name: string;
  end(w: World, asked: Asked): void;
  ending: WaitEnding;
}

const cancelled = { how: "withdrawn", why: "work-cancelled", by: "work-control" } as const;
const removed = { how: "withdrawn", why: "agent-removed", by: "user:chris" } as const;

const ROWS: Row[] = [
  { kind: "secret", name: "saved", end: w => assert.equal(answerSecret(w.secretDeps, "GITHUB_TOKEN", "FAKE-VALUE", "user:chris", "ada"), "saved"), ending: { how: "answered", by: "user:chris" } },
  { kind: "secret", name: "put off (not now)", end: w => assert.equal(dismissSecret(w.secretDeps, "GITHUB_TOKEN", "user:chris", { agentId: "ada" }), true), ending: { how: "refused", by: "user:chris", reason: "not now" } },
  { kind: "secret", name: "taken back by its agent", end: w => assert.deepEqual(withdrawSecrets(w.secretDeps, "ada", "all"), ["GITHUB_TOKEN"]), ending: { how: "withdrawn", why: "asker-withdrew", by: "agent:ada" } },
  // What a cancelled work does to its waits (web/work-control-routes.ts `native.cancel`); the door itself is in work-control.test.ts.
  { kind: "secret", name: "withdrawn by a cancelled work", end: w => { w.secrets.withdraw(row => row.agentId === "ada" && row.work?.id === "w-1", "work-cancelled", "work-control"); }, ending: cancelled },
  { kind: "secret", name: "withdrawn by a removed agent", end: w => agentRemoved(w, "ada", "user:chris"), ending: removed },
  { kind: "handover", name: "handed back", end: (w, asked) => assert.equal(handBack(w.handovers, { agentId: "ada", handoverId: asked.id, by: "user:chris" }, (_agent, text) => w.told.push(text)), "returned"), ending: { how: "answered", by: "user:chris" } },
  { kind: "handover", name: "withdrawn by a cancelled work", end: w => { w.handovers.withdraw(row => row.agentId === "ada" && row.work?.id === "w-1", "work-cancelled", "work-control"); }, ending: cancelled },
  { kind: "handover", name: "withdrawn by a removed agent", end: w => agentRemoved(w, "ada", "user:chris"), ending: removed },
  { kind: "question", name: "answered", end: (w, asked) => assert.equal(w.questions.noteReply("ada", undefined, asked.id, "main", T0).length, 1), ending: { how: "answered", by: "web" } },
  { kind: "question", name: "expired", end: w => { assert.deepEqual(w.questions.sweep(() => false, T0 + 9 * 60_000 + 1).map(expiry => expiry.verdict), ["skipped"]); }, ending: { how: "expired", by: "host" } },
  {
    kind: "question", name: "asked again in its place",
    end: w => { w.questions.ask({ agentId: "ada", agentName: "ada", conversation: "main", question: "Which account, then?", now: T0 }); },
    ending: { how: "withdrawn", why: "asker-withdrew", by: "agent:ada", reason: "asked again" },
  },
  { kind: "question", name: "withdrawn by a removed agent", end: w => agentRemoved(w, "ada", "user:chris"), ending: removed },
];

for (const row of ROWS) {
  test(`a ${row.kind} wait that ends ${row.name}: off every list, told once, as what it was`, async () => {
    const w = open(tempDir("agentbox-waits-"));
    const kind = KINDS[row.kind];
    const mine = kind.ask(w, "ada");
    // Another agent's wait of the same kind — for a secret, of the same name — which must outlive it.
    const other = row.kind === "question" ? { ...KINDS.question.ask(w, "vic") } : kind.ask(w, "vic");
    const ends: { id: string; ending: WaitEnding }[] = [];
    w.secrets.on(({ wait, ending }) => ends.push({ id: wait.waitId, ending }));
    w.handovers.on(({ wait, ending }) => ends.push({ id: wait.waitId, ending }));
    w.questions.endings.on(({ question, ending }) => ends.push({ id: question.id, ending }));
    assert.deepEqual(kind.waiting(w).sort(), [mine.id, other.id].sort());
    assert.deepEqual(await w.needsYou(), [mine.listedAs, other.listedAs].sort());
    assert.deepEqual(await w.inbox(), [mine.listedAs, other.listedAs].sort());

    row.end(w, mine);

    // Off its table; the other agent's is untouched.
    assert.equal(kind.waiting(w).includes(mine.id), false);
    assert.equal(kind.waiting(w).includes(other.id), true);
    // Settled once, as what it was.
    assert.deepEqual(ends.filter(end => end.id === mine.id), [{ id: mine.id, ending: row.ending }]);
    assert.equal(ends.some(end => end.id === other.id), false);
    // The page is told, by the wait's id and conversation.
    assert.deepEqual(w.page.filter(event => event.id === mine.id).map(event => [event.type, event.kind, event.agentId, event.conversation, event.how]), [["wait_settled", row.kind, "ada", "main", row.ending.how]]);
    // Off "Needs you" and off the client API's inbox, together.
    assert.equal((await w.needsYou()).includes(mine.listedAs), false);
    assert.equal((await w.inbox()).includes(mine.listedAs), false);
    assert.equal((await w.needsYou()).some(item => item.startsWith(`${row.kind}:`)), true, "the other agent's is still listed");
    assert.equal((await w.inbox()).some(item => item.startsWith(`${row.kind}:`)), true);
  });
}

test("a restart ends nothing: what was asked is still listed and still answered, by the same ids", async () => {
  const root = tempDir("agentbox-waits-restart-");
  const before = open(root);
  const secret = KINDS.secret.ask(before, "ada"), handover = KINDS.handover.ask(before, "ada"), question = KINDS.question.ask(before, "ada");
  const listed = [secret.listedAs, handover.listedAs, question.listedAs].sort();
  assert.deepEqual(await before.needsYou(), listed);

  const after = open(root);
  assert.deepEqual(await after.needsYou(), listed);
  assert.deepEqual(await after.inbox(), listed);
  assert.equal(answerSecret(after.secretDeps, "GITHUB_TOKEN", "FAKE-VALUE", "user:chris", "ada"), "saved");
  assert.equal(handBack(after.handovers, { agentId: "ada", handoverId: handover.id, by: "user:chris" }, (_agent, text) => after.told.push(text)), "returned");
  assert.equal(after.questions.noteReply("ada", undefined, question.id, "main", T0).length, 1);
  assert.equal(after.told.length, 2, "the agent is told of the secret and of the hand-back, as it was promised before the restart");
  assert.deepEqual(await after.needsYou(), []);
  assert.deepEqual(await open(root).needsYou(), [], "and a second restart does not bring them back");
});

test("two agents asking for the same secret are two requests: each is saved for its own agent, and neither erases the other", () => {
  const w = open(tempDir("agentbox-waits-names-"));
  KINDS.secret.ask(w, "ada");
  KINDS.secret.ask(w, "vic");
  assert.equal(w.secrets.list().length, 2, "the second ask used to replace the first under the name");
  assert.equal(answerSecret(w.secretDeps, "GITHUB_TOKEN", "FAKE-VALUE", "user:chris"), "unknown", "a bare name that two agents wait on names neither");
  assert.equal(answerSecret(w.secretDeps, "GITHUB_TOKEN", "FAKE-VALUE", "user:chris", "vic"), "saved");
  assert.deepEqual(w.vault.map(saved => saved.grants), [[{ holder: "agent:vic" }]]);
  assert.deepEqual(w.secrets.list().map(row => row.agentId), ["ada"], "Ada's request still waits, and is still hers to be told about");
  assert.equal(answerSecret(w.secretDeps, "GITHUB_TOKEN", "FAKE-VALUE", "user:chris", "ada"), "saved");
  assert.equal(w.told.length, 2);
});

test("the same agent asking for a name again takes its earlier ask back, told once", () => {
  const w = open(tempDir("agentbox-waits-again-"));
  const first = KINDS.secret.ask(w, "ada");
  w.askSecret({ agentId: "ada", agentName: "ada", group: "ask-2", items: [{ id: "GITHUB_TOKEN", kind: "secret", description: "to push" }] });
  assert.deepEqual(w.secrets.list().map(row => row.group), ["ask-2"]);
  assert.deepEqual(w.page.map(event => [event.id, event.how]), [[first.id, "withdrawn"]]);
});

test("a ledger line torn by a stop costs that line, not the waits around it", () => {
  const root = tempDir("agentbox-waits-torn-");
  const before = open(root);
  KINDS.handover.ask(before, "ada");
  before.handovers.ask({ waitId: "ho-2", id: "ho-2", agentId: "vic", agentName: "vic", instruction: "x", reason: "other", at: "" });
  const path = join(root, "handovers.jsonl");
  appendFileSync(path, '{"event":"asked","wait":{"waitId":"ho-torn"\n');
  const after = open(root);
  assert.equal(after.handovers.list().length, 2);
  assert.equal(after.logs.some(line => /line 3 skipped/.test(line)), true);
});
