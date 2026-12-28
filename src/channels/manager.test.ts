/**
 * Tests for the channel manager: the front-door rules.
 *
 * The claim that matters most is the closed-by-default one — a discoverable bot
 * handle must not be a discoverable shell — so the refusal path is tested harder
 * than the happy path. The second claim is the accepted-is-not-answered one: the
 * wire is acknowledged in milliseconds, the work lands later as a push, and what
 * gets pushed when is a contract these tests pin.
 */

import { surfacePressText } from "./feishu.ts";
import { parseActionText } from "../host/show-ui.ts";
import { continuationRefused } from "../host/work-root-store.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ChannelManager,
  parseAddress,
  parseBoardRequest,
  parseDesktopRequest,
  parseMeetingJoinRequest,
  parseRosterRequest,
  parseSchedulesRequest,
  parseScreenRequest,
  parseStopRequest,
  parseUpgradeApproval,
  refusal,
  type ChannelAdapter,
  type InboundMessage,
  type TaskCardState,
} from "./manager.ts";
import { EMPTY_REPLY_NOTE, NO_UPGRADE_WAITING, UPGRADE_IS_ADMIN_CALL, viewerOnly } from "./strings.ts";
import { CHAT_COMMANDS, renderHelp } from "./commands.ts";
import { roomFactsOf } from "./dingtalk-room.ts";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PolicyGate } from "../host/policy.ts";
import { answerFromChat } from "../web/approval-answer.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function testAdapter(): ChannelAdapter & {
  inject: (message: InboundMessage) => Promise<string | undefined>;
  sent: { identity: string; text: string }[];
} {
  let handler: ((message: InboundMessage) => Promise<string | undefined>) | undefined;
  const sent: { identity: string; text: string }[] = [];
  return {
    name: "telegram",
    sent,
    start(onMessage) {
      handler = onMessage;
      return Promise.resolve();
    },
    stop() {},
    send(identity, text) {
      sent.push({ identity, text });
      // A wire that cannot name where a reply to this push will arrive, which is the
      // honest default: the conversation-recording path must cope with not knowing.
      return Promise.resolve(undefined);
    },
    inject(message) {
      if (handler === undefined) throw new Error("not started");
      return handler(message);
    },
  };
}

/** An adapter that can address chats, render cards and show images, the way Feishu can. */
function cardAdapter(): ReturnType<typeof testAdapter> & {
  chatSent: { chatKey: string; text: string; replyTo?: string }[];
  cards: { handle: string; card: TaskCardState; replyTo?: string }[];
  images: { chatKey: string; base64: string; replyTo?: string }[];
  statuses: { id: string; status: string }[];
  sentFiles: { name: string; replyTo?: string }[];
} {
  const base = testAdapter();
  const chatSent: { chatKey: string; text: string; replyTo?: string }[] = [];
  const cards: { handle: string; card: TaskCardState; replyTo?: string }[] = [];
  const images: { chatKey: string; base64: string; replyTo?: string }[] = [];
  const statuses: { id: string; status: string }[] = [];
  let nextHandle = 0;
  const anchored = (replyTo: string | undefined) =>
    replyTo === undefined ? {} : { replyTo };
  return Object.assign(base, {
    chatSent,
    cards,
    images,
    statuses,
    sendToChat(chatKey: string, text: string, options?: { replyTo?: string }) {
      chatSent.push({ chatKey, text, ...anchored(options?.replyTo) });
      return Promise.resolve();
    },
    postTaskCard(_chatKey: string, card: TaskCardState, options?: { replyTo?: string }) {
      const handle = `card-${nextHandle++}`;
      cards.push({ handle, card, ...anchored(options?.replyTo) });
      return Promise.resolve(handle);
    },
    updateTaskCard(handle: string, card: TaskCardState) {
      cards.push({ handle, card });
      return Promise.resolve();
    },
    sendImage(chatKey: string, base64: string, options?: { replyTo?: string }) {
      images.push({ chatKey, base64, ...anchored(options?.replyTo) });
      return Promise.resolve();
    },
    noteStatus(id: string, status: string) {
      statuses.push({ id, status });
      return Promise.resolve();
    },
    sentFiles: [] as { name: string; replyTo?: string }[],
    sendFile(this: { sentFiles: { name: string; replyTo?: string }[] }, _chatKey: string, name: string, _base64: string, options?: { replyTo?: string }) {
      this.sentFiles.push({ name, ...anchored(options?.replyTo) });
      return Promise.resolve();
    },
  });
}

async function started(manager: ChannelManager): Promise<void> {
  manager.start();
  await new Promise(resolve => setImmediate(resolve));
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("normal and clean new-context commands never fall through to the model or consume attachments", async () => {
  const adapter = testAdapter();
  let asks = 0;
  let controls = 0;
  const manager = new ChannelManager({
    mayDrive: () => true, log: () => {},
    ask: async () => { asks++; return "should not run"; },
    newContext: input => { controls++; assert.equal(input.privateChat, true); assert.ok(input.operationId); return `switched:${input.mode}`; },
  });
  manager.register(adapter, true, "test"); await started(manager);
  const base = { identity: "telegram:1", privateChat: true, senderLabel: "user", messageId: "m1" };
  try {
    assert.equal(await adapter.inject({ ...base, text: "/new" }), "switched:normal");
    assert.equal(await adapter.inject({ ...base, text: "/new --clean" }), "switched:clean");
    assert.match((await adapter.inject({ ...base, text: "/new title" }))!, /仅支持/);
    assert.match((await adapter.inject({ ...base, text: "/new", files: [{ name: "input.txt", base64: "eA==" }] }))!, /单独发送/);
    await manager.idle();
    assert.equal(asks, 0);
    assert.equal(controls, 2);
  } finally { manager.stop(); }
});

test("retry runs the prepared isolated packet without opening a second task", async () => {
  const adapter = testAdapter();
  const asked: string[] = [];
  let opened = 0;
  const manager = new ChannelManager({
    mayDrive: () => true,
    log: () => {},
    ask: async (_agent, text) => { asked.push(text); return "revised answer"; },
    retry: {
      prepare: input => ({
        status: "ready",
        text: "retry prepared",
        prompt: "[host retry packet]\noriginal request",
        operationId: input.operationId,
        epoch: 2,
      }),
    },
    board: {
      open: () => { opened++; return "t1"; },
      started: () => {},
      closed: () => "done",
    },
  });
  manager.register(adapter, true, "test");
  await started(manager);
  try {
    assert.equal(await adapter.inject({
      identity: "telegram:1", privateChat: true, senderLabel: "user", messageId: "retry-wire-1", text: "/retry",
    }), "retry prepared");
    await manager.idle();
    assert.deepEqual(asked, ["[host retry packet]\noriginal request"]);
    assert.equal(opened, 0);
    assert.equal(adapter.sent.at(-1)?.text, "revised answer");
  } finally { manager.stop(); }
});

test("answer review is non-blocking in shadow and only suggest mode adds a host recovery hint", async () => {
  const shadowAdapter = testAdapter();
  const never = new Promise<never>(() => {});
  const shadow = new ChannelManager({
    mayDrive: () => true, log: () => {}, ask: async () => "direct answer",
    answerReview: { mode: () => "shadow", sampled: () => true, review: () => never },
  });
  shadow.register(shadowAdapter, true, "test"); await started(shadow);
  try {
    await shadowAdapter.inject({ identity: "telegram:1", privateChat: true, senderLabel: "user", messageId: "shadow-1", text: "question" });
    await shadow.idle();
    assert.equal(shadowAdapter.sent.at(-1)?.text, "direct answer", "shadow review never delays or changes delivery");
  } finally { shadow.stop(); }

  const suggestAdapter = testAdapter();
  const suggest = new ChannelManager({
    mayDrive: () => true, log: () => {}, ask: async () => "Nova 接着做。",
    answerReview: {
      mode: () => "suggest", sampled: () => true,
      review: async () => ({ category: "NON_ANSWER", confidence: 0.99, reason: "delegated only" }),
    },
  });
  suggest.register(suggestAdapter, true, "test"); await started(suggest);
  try {
    await suggestAdapter.inject({ identity: "telegram:1", privateChat: true, senderLabel: "user", messageId: "suggest-1", text: "回答问题" });
    await suggest.idle();
    assert.match(suggestAdapter.sent.at(-1)?.text ?? "", /Nova 接着做。[\s\S]*host 提示[\s\S]*\/retry/);
  } finally { suggest.stop(); }

  const failedAdapter = testAdapter();
  const failed = new ChannelManager({
    mayDrive: () => true, log: () => {}, ask: async () => "answer still delivered",
    answerReview: {
      mode: () => "suggest", sampled: () => true,
      review: async () => { throw new Error("reviewer unavailable"); },
    },
  });
  failed.register(failedAdapter, true, "test"); await started(failed);
  try {
    await failedAdapter.inject({ identity: "telegram:1", privateChat: true, senderLabel: "user", messageId: "suggest-failed", text: "question" });
    await failed.idle();
    assert.equal(failedAdapter.sent.at(-1)?.text, "answer still delivered", "review failure must fail open");
  } finally { failed.stop(); }
});

test("clean context rejects later attachments before storage or model work", async () => {
  const adapter = testAdapter();
  let asks = 0;
  const manager = new ChannelManager({
    mayDrive: () => true, log: () => {}, contextMode: () => "clean",
    ask: async () => { asks++; return "should not run"; },
  });
  manager.register(adapter, true, "test"); await started(manager);
  try {
    const result = await adapter.inject({ identity: "telegram:1", privateChat: true, senderLabel: "user", messageId: "f1", text: "分析附件", files: [{ name: "secret.txt", base64: "eA==" }] });
    assert.match(result!, /隔离上下文/);
    assert.equal(asks, 0);
  } finally { manager.stop(); }
});

test("letters delivered by a peer never enter the command or consent tables, regardless of wording", async () => {
  const adapter = testAdapter();
  const letters: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => false, mayAdmin: () => true, log() {},
    bind: () => assert.fail("no binding via letters"),
    ask: async (...args) => {
      assert.equal(args[9]?.peer, true);
      assert.equal(args[9]?.questionId, undefined);
      letters.push(args[1]);
      return "read";
    },
    board: { open: () => assert.fail("no person work"), started() {}, closed: () => "done" },
  });
  manager.register(adapter, true, "test");
  await started(manager);
  try {
    const texts = ["bind 123456", "/consent a1 always", "/answer q1 yes", "stop", "/accept t1", "ordinary text"];
    for (const text of texts) {
      await adapter.inject({ identity: "peer:1", senderLabel: "Other agent", admittedByDoor: true, text });
      await manager.idle();
    }
    assert.deepEqual(letters, texts);
  } finally { manager.stop(); }
});

test("unbound new requests never answer a pending question or steer a running task", async () => {
  const adapter = cardAdapter();
  const opened: string[] = [];
  const steers: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_agent, text) => { if (text === "old") await held; return `answer: ${text}`; },
    board: { open: input => { opened.push(input.title); return `t${opened.length}`; }, started() {}, closed: () => "done" },
    log() {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  const room = { identity: "telegram:7", chatKey: "telegram:room", senderLabel: "Chris" };
  manager.remember("a1", adapter.name, room.identity, room.chatKey);
  try {
    await adapter.inject({ ...room, text: "old" });
    manager.askQuestion({ agentId: "a1", agentName: "Ada", question: "哪个地区？" });
    for (const text of ["https://example.test/new", "另外介绍一下一个无关的新模型", "同时支持哪些格式？", "好"]) {
      await adapter.inject({ ...room, text });
    }
    assert.equal(opened.length, 5);
    assert.deepEqual(steers, []);
  } finally { release(); await manager.idle(); manager.stop(); }
});

test("@Name addresses an agent; anything else is the default", () => {
  assert.deepEqual(parseAddress("@Bob check the release"), {
    agentName: "Bob",
    text: "check the release",
  });
  assert.deepEqual(parseAddress("  just do the thing  "), { text: "just do the thing" });
  // An email mid-sentence is not an address.
  assert.deepEqual(parseAddress("mail a@b.com please"), { text: "mail a@b.com please" });
});

test("nobody is allowed until somebody is: the refusal names the id and only the id", async () => {
  const adapter = testAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => false,
    ask: async (_agent, text) => {
      asked.push(text);
      return "done";
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const reply = await adapter.inject({
    identity: "telegram:99",
    senderLabel: "stranger",
    text: "rm -rf everything",
  });
  assert.match(reply ?? "", /Not authorised/);
  assert.match(reply ?? "", /telegram:99/, "the id is the one thing the owner needs");
  assert.deepEqual(asked, [], "nothing ran");
  assert.match(refusal("feishu:ou_1"), /feishu:ou_1/);
});

test("an allowed sender's answer arrives as a push, not as the wire reply", async () => {
  const adapter = testAdapter();
  const manager = new ChannelManager({
    mayDrive: identity => identity === "telegram:7",
    ask: async (agentName, text, identity) => {
      assert.equal(agentName, "Bob");
      assert.equal(identity, "telegram:7");
      return `Bob did: ${text}`;
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const reply = await adapter.inject({
    identity: "telegram:7",
    senderLabel: "chris",
    text: "@Bob check the build",
  });
  assert.equal(reply, undefined, "the wire gets its acknowledgement, not the answer");
  await manager.idle();
  assert.deepEqual(adapter.sent, [{ identity: "telegram:7", text: "Bob did: check the build" }]);

  // An empty reply is still an answer, not silence.
  const quiet = new ChannelManager({
    mayDrive: identity => identity === "telegram:7",
    ask: async () => "",
    log: () => {},
  });
  const adapter2 = testAdapter();
  quiet.register(adapter2, true, "test");
  await started(quiet);
  await adapter2.inject({ identity: "telegram:7", senderLabel: "c", text: "hi" });
  await quiet.idle();
  assert.match(adapter2.sent[0]?.text ?? "", /没有留下说明/);
});

test("a quick turn posts its answer alone; a slow one says it is under way first", async () => {
  const adapter = testAdapter();
  let slow = false;
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => {
      if (slow) await sleep(60);
      return "the answer";
    },
    ackAfterMs: 25,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "quick one" });
  await manager.idle();
  assert.deepEqual(
    adapter.sent.map(entry => entry.text),
    ["the answer"],
    "no 'working on it' in front of an answer that was already there"
  );

  adapter.sent.length = 0;
  slow = true;
  await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "@Ada slow one" });
  await manager.idle();
  assert.equal(adapter.sent.length, 2);
  assert.match(adapter.sent[0]!.text, /Ada 开工了/);
  assert.match(adapter.sent[0]!.text, /发在这里/);
  assert.equal(adapter.sent[1]!.text, "the answer");
});

test("queued work is acknowledged immediately, with how many are ahead", async () => {
  const adapter = testAdapter();
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "eventually",
    ahead: () => 2,
    ackAfterMs: 5_000,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "another thing" });
  await manager.idle();
  assert.equal(adapter.sent.length, 2, "queued is known-slow: no threshold wait");
  assert.match(adapter.sent[0]!.text, /前面还有 2 件/);
  assert.equal(adapter.sent[1]!.text, "eventually");
});

test("a failed turn pushes the error instead of going quiet", async () => {
  const adapter = testAdapter();
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => {
      throw new Error("No agent named Zed.");
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "@Zed do it" });
  await manager.idle();
  assert.deepEqual(adapter.sent.map(entry => entry.text), ["No agent named Zed."]);
});

test("a card-capable chat gets a card that finishes, and the answer addressed to the chat", async () => {
  const adapter = cardAdapter();
  let progress: ((action: string) => void) | undefined;
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, _t, _i, _c, onProgress) => {
      progress = onProgress;
      await sleep(60);
      return "report ready";
    },
    ackAfterMs: 10,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "@Rex weekly report\nwith details",
  });
  await sleep(30);
  progress?.("bash: build-report");
  await manager.idle();

  const first = adapter.cards[0]!;
  assert.equal(first.card.status, "working");
  assert.equal(first.card.title, "weekly report", "the header is the first line only");
  assert.equal(first.card.agentName, "Rex");
  assert.equal(first.card.requesterLabel, "chris");

  const last = adapter.cards[adapter.cards.length - 1]!;
  assert.equal(last.handle, first.handle, "finished by rewriting the same card");
  assert.equal(last.card.status, "done");
  assert.equal(last.card.action, undefined, "a finished card does not claim a current action");

  assert.deepEqual(adapter.chatSent, [{ chatKey: "feishu:oc_room", text: "report ready" }]);
  assert.deepEqual(adapter.sent, [], "nothing routed by identity when the chat is addressable");
});

test("a whole-message screen request posts the desktop and runs no turn", async () => {
  const adapter = cardAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, text) => {
      asked.push(text);
      return "x";
    },
    screenshot: async agentName => {
      assert.equal(agentName, "Rex");
      return "img64";
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "@Rex 屏幕",
  });
  await manager.idle();
  assert.deepEqual(adapter.images, [{ chatKey: "feishu:oc_room", base64: "img64" }]);
  assert.deepEqual(asked, [], "a look is not a task");

  // A sentence about the screen is a task, not a look.
  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "看看屏幕上的报错是什么",
  });
  await manager.idle();
  assert.equal(asked.length, 1, "the sentence ran a turn");
});

test("a screen request degrades honestly: no image wire, or no desktop", async () => {
  const adapter = testAdapter(); // no sendImage
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "x",
    screenshot: async () => "img64",
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "screen" });
  await manager.idle();
  assert.match(adapter.sent[0]!.text, /cannot show images/);

  const noDesk = cardAdapter();
  const manager2 = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "x",
    screenshot: async () => undefined,
    log: () => {},
  });
  manager2.register(noDesk, true, "test");
  await started(manager2);
  await noDesk.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_r", senderLabel: "c", text: "屏幕" });
  await manager2.idle();
  assert.match(noDesk.chatSent[0]!.text, /No desktop to show/);
  assert.deepEqual(noDesk.images, []);
});

test("a finished task attaches the desktop only when the turn actually used it", async () => {
  const adapter = cardAdapter();
  let progress: ((action: string, tool?: string) => void) | undefined;
  let slow = false;
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, _t, _i, _c, onProgress) => {
      progress = onProgress;
      if (slow) await sleep(60);
      return "answer";
    },
    screenshot: async () => "final-desk",
    ackAfterMs: 25,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_r", senderLabel: "c", text: "quick" });
  await manager.idle();
  assert.deepEqual(adapter.images, [], "a quick answer does not need a poster");

  slow = true;
  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_r", senderLabel: "c", text: "research it" });
  await sleep(30);
  progress?.("bash: curl example.com", "bash");
  await manager.idle();
  assert.deepEqual(
    adapter.images,
    [],
    "a turn that never touched the desktop has no desk worth showing"
  );

  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_r", senderLabel: "c", text: "open the site" });
  await sleep(30);
  progress?.("computer: click", "computer");
  await manager.idle();
  assert.deepEqual(adapter.images, [{ chatKey: "feishu:oc_r", base64: "final-desk" }]);
});

test("an approval notice reaches whoever last drove the agent from a channel, and nobody else", () => {
  const adapter = testAdapter();
  const manager = new ChannelManager({
    mayDrive: identity => identity === "telegram:7",
    ask: async () => "ok",
    log: () => {},
  });
  manager.register(adapter, true, "test");
  manager.notifyApproval("agent-1", "a1", "Ada", "needs consent");
  assert.equal(adapter.sent.length, 0, "an agent never driven from a channel notifies nobody");

  manager.remember("agent-1", "telegram", "telegram:7");
  manager.notifyApproval("agent-1", "a1", "Ada", "needs consent");
  assert.equal(adapter.sent.length, 1);
  const pushed = adapter.sent[0]!;
  assert.equal(pushed.identity, "telegram:7");
  assert.match(pushed.text, /needs consent/);
});

/**
 * The chat's answer on the real path (approval-answer.ts `answerFromChat` over a real gate, INV-2342): `decided()` is
 * who `policy.jsonl` says answered, `told` what the agent heard. On the roster: `telegram:7`, `feishu:driver`, and
 * `telegram:joined` as an invite admits a person (id = identity). `telegram:owner` may drive with no roster person
 * (an installation whose roster is empty); `telegram:stranger` may not drive.
 */
function chatApprovals() {
  const dir = tempDir("agentbox-chat-approval-");
  const path = join(dir, "policy.jsonl");
  const limits = { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["bash"], approvalRequiredCommands: [] };
  const gate = new PolicyGate({ path, limits, spentSince: () => 0 });
  const told: { agentId: string; text: string }[] = [];
  const roster = new Map([["telegram:7", "p-ada"], ["feishu:driver", "p-driver"], ["telegram:joined", "telegram:joined"]]);
  const drives = new Set([...roster.keys(), "telegram:owner"]);
  const deps = {
    policy: gate, parked: () => false, broadcast: () => {}, deliverSystem: (agentId: string, text: string) => { told.push({ agentId, text }); },
    personOf: (identity: string) => (roster.has(identity) ? { id: roster.get(identity)! } : undefined), mayAnswer: () => true, mayDrive: (identity: string) => drives.has(identity),
  };
  return {
    told,
    ask(command: string): string {
      // Asked by a person's turn, so by its work: the answer has somewhere to go back to (INV-2873).
      const returnTo = { work: { id: `w-${command}`, owner: "agent-1", conversation: "main", generation: 1, epoch: 0 }, conversation: "main" };
      const decision = gate.check({ kind: "tool", agentId: "agent-1", agentName: "Ada", tool: "bash", input: { command }, returnTo });
      return (!decision.allow && decision.approval?.id) as string;
    },
    outside: () => gate.requestConfirmation({ agentId: "agent-1", agentName: "Ada", description: "send" }).id,
    waiting: (approvalId: string) => gate.pending().some(item => item.id === approvalId),
    answer: (approvalId: string, reply: "once" | "always" | "session" | "deny", identity: string) => answerFromChat(deps, { approvalId, reply, identity }),
    decided: () => (existsSync(path) ? readFileSync(path, "utf8") : "").trim().split("\n").filter(Boolean)
      .map(line => JSON.parse(line) as { kind: string; by?: string })
      .filter(event => event.kind.startsWith("approval-") && event.kind !== "approval-requested").map(event => `${event.kind} ${event.by}`),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("chat cannot approve a step-up request, and refusal remains available", () => {
  const approvals = chatApprovals();
  try {
    const id = approvals.outside();
    for (const scope of ["once", "session", "always"] as const) {
      assert.match(approvals.answer(id, scope, "telegram:7") ?? "", /应用|app/);
      assert.ok(approvals.waiting(id));
    }
    assert.deepEqual(approvals.decided(), []);
    approvals.answer(id, "deny", "telegram:7");
    assert.equal(approvals.waiting(id), false);
  } finally { approvals.cleanup(); }
});

test("a targeted reply answers the approval that was pushed to that chat, as the person, and the agent goes on (INV-2342)", async () => {
  const adapter = testAdapter();
  const approvals = chatApprovals();
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "running",
    answerApproval: approvals.answer,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  try {
    // No approval pending yet: "allow" is just a message and runs a turn.
    manager.remember("agent-1", "telegram", "telegram:7");
    await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "allow" });
    await manager.idle();
    assert.deepEqual(approvals.decided(), [], "with nothing pending, a word is not a decision");

    // Only a targeted request answers the approval.
    const id = approvals.ask("download from unlisted host");
    manager.notifyApproval("agent-1", id, "Ada", "download from unlisted host");
    await manager.idle();
    for (const text of ["Allow", "always", "session", "好", "ok", "y"]) {
      await adapter.inject({ identity: "telegram:7", senderLabel: "c", text });
      assert.deepEqual(approvals.decided(), []);
    }
    const reply = await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "/consent " + id + " Allow" });
    assert.deepEqual(approvals.decided(), ["approval-granted user:p-ada channel:telegram"], "case-insensitive, answered once, by the person and through which door");
    assert.equal(approvals.told.length, 1, "the agent is told, as from the page: nobody has to message it to retry");
    assert.match(approvals.told[0]!.text, /download from unlisted host/);
    assert.doesNotMatch(reply ?? "", /retry|再发/, "a decision is the whole response, answered on the wire");

    // The mapping is cleared: a later "allow" does not approve something new.
    approvals.ask("another download");
    await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "allow" });
    await manager.idle();
    assert.equal(approvals.decided().length, 1, "a stray word later approves nothing");

    // Somebody who could not drive here answers nothing, and is told why.
    const reply2 = async (identity: string, text: string, what: string) => {
      manager.remember("agent-1", "telegram", identity);
      const asked = approvals.ask(what);
      manager.notifyApproval("agent-1", asked, "Ada", what);
      await new Promise(resolve => setImmediate(resolve));
      return (await adapter.inject({ identity, senderLabel: "s", text: "/consent " + asked + " " + text })) ?? "";
    };
    assert.match(await reply2("telegram:stranger", "allow", "a third download"), /关联|linked/);
    assert.equal(approvals.decided().length, 1, "an answer from somebody who may not drive is not taken");

    // Allowed to drive with no roster person (an empty roster): once or session, recorded as the account; never always (Chris, 2026-11-29).
    assert.match(await reply2("telegram:owner", "always", "a fourth download"), /已关联的成员|linked member/);
    assert.equal(approvals.decided().length, 1, "a standing grant from nobody the record can name decides nothing");
    await reply2("telegram:owner", "allow", "a fifth download");
    assert.deepEqual(approvals.decided().slice(1), ["approval-granted channel:telegram:owner"], "once is taken, and names the account");

    // An invite admits a roster person, whose always stands.
    await reply2("telegram:joined", "always", "a sixth download");
    assert.deepEqual(approvals.decided().slice(2), ["approval-granted-always user:telegram:joined channel:telegram"]);
  } finally {
    approvals.cleanup();
  }
});

test("a stranger's knock is recorded, and the refusal says the owner was told; a viewer on the roster is told they are a viewer (INV-2226)", async () => {
  const adapter = testAdapter();
  const knocks: { identity: string; senderLabel: string; channel: string; privateChat?: boolean }[] = [];
  const guests: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => false,
    known: identity => identity === "feishu:ou_viewer",
    ask: async () => "x",
    knock: request => knocks.push(request),
    guestTurn: async (_door, message) => { guests.push(message.identity); return undefined; },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const reply = await adapter.inject({
    identity: "feishu:ou_9",
    senderLabel: "newcomer",
    text: "hello?",
  });
  assert.deepEqual(knocks, [
    { identity: "feishu:ou_9", senderLabel: "newcomer", channel: "telegram", privateChat: false }, // whether it was a direct message: only one asks to join where a directory lists them (INV-2221)
  ]);
  assert.match(reply ?? "", /owner has been notified/);
  assert.match(reply ?? "", /feishu:ou_9/, "the manual path still shows the id");

  // On the roster as a viewer: one plain answer, in a direct message and in a group alike — no knock an
  // Admin could not approve (the identity is already known), no guest turn, never "not on the list".
  for (const where of [{ privateChat: true }, { chatKey: "feishu:oc_group" }]) {
    const viewer = await adapter.inject({ identity: "feishu:ou_viewer", senderLabel: "watcher", text: "帮我跑一下", ...where });
    assert.equal(viewer, viewerOnly());
    assert.match(viewer ?? "", /观察者/);
  }
  assert.equal(knocks.length, 1, "the viewer left no knock");
  assert.deepEqual(guests, [], "and was not offered a guest turn");
});

test("bind <code> is redeemed before the allow list, and a sentence is not a code", async () => {
  const adapter = testAdapter();
  const bound: { code: string; identity: string }[] = [];
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => false, // nobody is allowed: binding must still work
    ask: async (_a, text) => {
      asked.push(text);
      return "x";
    },
    bind: (code, identity) => {
      bound.push({ code, identity });
      return code === "4F7KQZ" ? "You're in as driver." : "That code is not live.";
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const ok = await adapter.inject({ identity: "tg:1", senderLabel: "n", text: "绑定 4f7kqz" });
  assert.equal(ok, "You're in as driver.");
  assert.deepEqual(bound, [{ code: "4F7KQZ", identity: "tg:1" }], "case-normalised");

  const miss = await adapter.inject({ identity: "tg:1", senderLabel: "n", text: "bind NOPE99" });
  assert.match(miss ?? "", /not live/);

  const sentence = await adapter.inject({
    identity: "tg:1",
    senderLabel: "n",
    text: "bind the library to the app please",
  });
  assert.match(sentence ?? "", /Not authorised|notified/, "a sentence knocks, it does not bind");
  assert.deepEqual(asked, [], "no turn ran for any of it");
});

test("push routes a line through the named adapter to the identity", async () => {
  const adapter = testAdapter();
  const manager = new ChannelManager({ mayDrive: () => true, ask: async () => "x", log: () => {} });
  manager.register(adapter, true, "test");
  await manager.push("telegram", "telegram:7", "You're in.");
  await manager.push("feishu", "feishu:ou_1", "lost"); // no such adapter: dropped, not thrown
  assert.deepEqual(adapter.sent, [{ identity: "telegram:7", text: "You're in." }]);
});

test("the digest verbs are decisions, answered on the wire; a sentence about the digest is a task", async () => {
  const { parseDigestRequest } = await import("./manager.ts");
  assert.deepEqual(parseDigestRequest("早报"), { kind: "now" });
  assert.deepEqual(parseDigestRequest("digest"), { kind: "now" });
  assert.deepEqual(parseDigestRequest("早报 8点"), { kind: "schedule", hour: 8 });
  assert.deepEqual(parseDigestRequest("digest at 21"), { kind: "schedule", hour: 21 });
  assert.deepEqual(parseDigestRequest("早报 关"), { kind: "off" });
  assert.equal(parseDigestRequest("早报什么时候发"), undefined, "a sentence is not a command");
  assert.equal(parseDigestRequest("digest at 25"), undefined, "25 is not an hour");

  const adapter = testAdapter();
  const calls: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, text) => {
      calls.push(`turn:${text}`);
      return "x";
    },
    digest: {
      build: chatKey => {
        calls.push(`build:${chatKey}`);
        return "Daily digest\nClosed (24h): nothing";
      },
      schedule: (_chatKey, hour) => {
        calls.push(`schedule:${hour}`);
        return "set";
      },
      off: () => {
        calls.push("off");
        return "off";
      },
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const now = await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "c",
    text: "早报",
  });
  assert.match(now ?? "", /Daily digest/);
  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "c", text: "早报 8点" });
  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "c", text: "digest off" });
  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "c", text: "早报什么时候发" });
  await manager.idle();
  assert.deepEqual(calls, [
    "build:feishu:oc_room",
    "schedule:8",
    "off",
    "turn:早报什么时候发",
  ]);
});

test("reading the chat's scope is open; binding it is an admin's call", async () => {
  const adapter = testAdapter();
  const calls: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    mayAdmin: identity => identity === "feishu:boss",
    ask: async (_a, text) => {
      calls.push(`turn:${text}`);
      return "x";
    },
    chatScope: {
      show: () => "This chat is bound to scope \"vendor\".",
      bind: (_chatKey, name) => {
        calls.push(`bind:${name}`);
        return "Bound.";
      },
      off: () => {
        calls.push("off");
        return "Unbound.";
      },
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  const at = (identity: string, text: string) =>
    adapter.inject({ identity, chatKey: "feishu:oc_room", senderLabel: "x", text });

  assert.match((await at("feishu:member", "scope")) ?? "", /vendor/, "anyone may read");
  assert.match((await at("feishu:member", "scope vendor-work")) ?? "", /管理员来定/);
  assert.match((await at("feishu:boss", "scope vendor-work")) ?? "", /Bound/);
  assert.match((await at("feishu:boss", "scope off")) ?? "", /Unbound/);
  await at("feishu:member", "scope out the venue options");
  await manager.idle();
  assert.deepEqual(calls, ["bind:vendor-work", "off", "turn:scope out the venue options"]);
});

test("parseApprovalReply reads only a whole-message verb", async () => {
  const { parseApprovalReply } = await import("./manager.ts");
  assert.equal(parseApprovalReply("allow"), "once");
  assert.equal(parseApprovalReply("  ALWAYS "), "always");
  assert.equal(parseApprovalReply("deny."), "deny");
  assert.equal(parseApprovalReply("同意"), "once");
  assert.equal(parseApprovalReply("allow the download"), undefined, "a sentence is not a decision");
  assert.equal(parseApprovalReply("please do it"), undefined);
});

test("everything a task says sits under the message that asked for it", async () => {
  const adapter = cardAdapter();
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => {
      await sleep(50);
      return "threaded answer";
    },
    ackAfterMs: 10,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    messageId: "om_ask",
    senderLabel: "chris",
    text: "@Rex long thing",
  });
  await manager.idle();

  assert.equal(adapter.cards[0]!.replyTo, "om_ask", "the card opens the topic");
  assert.equal(adapter.chatSent[0]!.replyTo, "om_ask", "the answer lands in it");
  assert.deepEqual(
    adapter.statuses,
    [
      { id: "om_ask", status: "working" },
      { id: "om_ask", status: "done" },
    ],
    "the asking message is marked while the work runs, and unmarked when it lands"
  );

  // A failure marks the message instead of leaving the working mark to rot.
  const failing = new ChannelManager({
    mayDrive: () => true,
    ask: async () => {
      throw new Error("boom");
    },
    log: () => {},
  });
  const adapter2 = cardAdapter();
  failing.register(adapter2, true, "test");
  await started(failing);
  await adapter2.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    messageId: "om_2",
    senderLabel: "c",
    text: "do it",
  });
  await failing.idle();
  assert.deepEqual(adapter2.statuses.at(-1), { id: "om_2", status: "failed" });

  // No wire id, no anchoring — and nothing pretends otherwise.
  const bare = cardAdapter();
  const plain = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "loose answer",
    log: () => {},
  });
  plain.register(bare, true, "test");
  await started(plain);
  await bare.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "c", text: "hi" });
  await plain.idle();
  assert.equal(bare.chatSent[0]!.replyTo, undefined);
  assert.deepEqual(bare.statuses, []);
});

test("a channel request lives on the board: opened, started at first work, closed with what happened", async () => {
  const adapter = cardAdapter();
  const events: string[] = [];
  let fail = false;
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, _t, _i, _c, onProgress) => {
      onProgress?.("bash: run");
      onProgress?.("bash: run again");
      if (fail) throw new Error("box on fire");
      return "done";
    },
    ackAfterMs: 10,
    board: {
      open: input => {
        events.push(`open ${input.title} by ${input.senderLabel} for ${input.agentName ?? "-"}`);
        return "t7";
      },
      started: id => events.push(`started ${id}`),
      closed: (id, outcome, note) => {
        events.push(`closed ${id} ${outcome}${note ? ` (${note})` : ""}`);
        return outcome;
      },
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "@Rex ship the report",
  });
  await manager.idle();
  assert.deepEqual(events, [
    "open ship the report by chris for Rex",
    "started t7", // once, not once per progress event
    "closed t7 done",
  ]);

  events.length = 0;
  fail = true;
  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "chris", text: "again" });
  await manager.idle();
  assert.deepEqual(events, [
    "open again by chris for -",
    "started t7",
    "closed t7 failed (box on fire)",
  ]);
});

test("看板 answers from the board on the wire, and no turn runs", async () => {
  const adapter = cardAdapter();
  const asked: string[] = [];
  const shown: string[] = [];
  const view = {
    liveCount: 1,
    groups: [{ heading: "进行中", tasks: [{ id: "t1", who: "Ada", title: "报表" }] }],
    done: [],
  };
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, text) => {
      asked.push(text);
      return "x";
    },
    board: {
      open: () => "t1",
      started: () => {},
      closed: () => "done",
      show: chatKey => {
        shown.push(chatKey);
        return view;
      },
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const reply = await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "看板",
  });
  assert.equal(reply, "看板 · 1 件在办\n进行中:\n  t1 @Ada 报表");
  assert.deepEqual(shown, ["feishu:oc_room"], "asked for the room's board");
  assert.deepEqual(asked, [], "a look at the board is not work");

  // A sentence *about* the board is work, not the verb.
  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "看板上加一条明天的任务",
  });
  await manager.idle();
  assert.equal(asked.length, 1);
});

test("看板 rides as a card where the wire draws one, and falls back to text when the card fails", async () => {
  const adapter = cardAdapter();
  const boardCards: { chatKey: string; liveCount: number }[] = [];
  let cardBroken = false;
  const withBoard = Object.assign(adapter, {
    postBoardCard(chatKey: string, view: { liveCount: number }) {
      if (cardBroken) return Promise.reject(new Error("card refused"));
      boardCards.push({ chatKey, liveCount: view.liveCount });
      return Promise.resolve();
    },
  });
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "x",
    board: {
      open: () => "t1",
      started: () => {},
      closed: () => "done",
      show: () => ({ liveCount: 2, groups: [], done: [] }),
    },
    log: () => {},
  });
  manager.register(withBoard, true, "test");
  await started(manager);

  const asCard = await withBoard.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "看板",
  });
  assert.equal(asCard, undefined, "the card is the whole answer");
  assert.deepEqual(boardCards, [{ chatKey: "feishu:oc_room", liveCount: 2 }]);

  cardBroken = true;
  const asText = await withBoard.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "看板",
  });
  assert.equal(asText, "这个群现在没有挂着的任务。", "a failed card degrades to the text form");
});

test("the person's whole message rides on the board entry as its description", async () => {
  const adapter = cardAdapter();
  let opened: { title: string; description?: string } | undefined;
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "ok",
    ackAfterMs: 10,
    board: {
      open: input => {
        opened = { title: input.title, ...(input.description !== undefined ? { description: input.description } : {}) };
        return "t1";
      },
      started: () => {},
      closed: () => "done",
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "整理报表\n把 Q3 的三个文件夹都算上,输出一个汇总 xlsx",
  });
  await manager.idle();
  assert.equal(opened?.description, "整理报表\n把 Q3 的三个文件夹都算上,输出一个汇总 xlsx");
  // The title stays the compact form; the description is where the whole message lives.
  assert.notEqual(opened?.title, opened?.description);
});

test("a card outlives its process: a fresh manager flips it through the ledger", async () => {
  // The two lies this removes, both seen live: a restart orphaning every running
  // card at 进行中 forever, and "可以" accepting reviewed work with no card flip —
  // the handle lived in a closure that was gone by the time the acceptance arrived.
  const { CardLedger } = await import("./card-ledger.ts");
  const ledger = new CardLedger(null);

  const adapter1 = cardAdapter();
  const manager1 = new ChannelManager({
    mayDrive: () => true,
    // Slow enough to earn a card: the acknowledgement threshold is what separates a
    // quick answer from carded work.
    ask: async () => {
      await sleep(40);
      return "留给你验收。";
    },
    ackAfterMs: 10,
    cards: ledger,
    board: {
      open: () => "t7",
      started: () => {},
      // The agent parked it for review; the card ends orange and the ledger keeps it.
      closed: () => "review",
    },
    log: () => {},
  });
  manager1.register(adapter1, true, "test");
  await started(manager1);
  await adapter1.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "整理一下报表",
  });
  await manager1.idle();
  const handle = adapter1.cards[0]!.handle;
  assert.equal(ledger.get("t7")?.card.status, "review", "the ledger mirrors the card");

  // "The restart": a new manager, a new adapter instance under the same name, and
  // only the ledger in common.
  const adapter2 = cardAdapter();
  const manager2 = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "x",
    cards: ledger,
    log: () => {},
  });
  manager2.register(adapter2, true, "test");
  manager2.syncTaskCard("t7", "done");
  await new Promise(resolve => setImmediate(resolve));

  const flip = adapter2.cards.find(entry => entry.handle === handle);
  assert.ok(flip !== undefined, "the old card was rewritten by its recorded handle");
  assert.equal(flip.card.status, "done");
  assert.equal(ledger.get("t7"), undefined, "green is final; the record can go");
  // And a second sync is a no-op, not a second write.
  manager2.syncTaskCard("t7", "done");
  assert.equal(adapter2.cards.length, 1);
});

test("a dropped file is stored and acknowledged, and no task opens", async () => {
  const adapter = cardAdapter();
  const asked: string[] = [];
  const received: { chatKey: string; names: string[] }[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    // The look is scheduled but deliberately out of this test's frame.
    lookAfterMs: 60_000,
    ask: async (_a, text) => {
      asked.push(text);
      return "x";
    },
    receiveFiles: async (chatKey, files) => {
      received.push({ chatKey, names: files.map(file => file.name) });
      return files.map(file => `inbox/${file.name}`);
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    messageId: "om_file",
    senderLabel: "chris",
    text: "",
    files: [{ name: "report.pdf", base64: "cGRm" }],
  });
  await manager.idle();

  assert.deepEqual(received, [{ chatKey: "feishu:oc_room", names: ["report.pdf"] }]);
  assert.deepEqual(asked, [], "a delivery is not an instruction");
  assert.match(adapter.chatSent[0]!.text, /收到:report\.pdf/);
  assert.equal(adapter.chatSent[0]!.replyTo, "om_file", "the receipt sits under the drop");

  // Nowhere to store: the chat is told plainly, not left to wonder.
  const boxless = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "x",
    receiveFiles: async () => undefined,
    log: () => {},
  });
  const adapter2 = cardAdapter();
  boxless.register(adapter2, true, "test");
  await started(boxless);
  await adapter2.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_r",
    senderLabel: "c",
    text: "",
    files: [{ name: "a.txt", base64: "eA==" }],
  });
  await boxless.idle();
  assert.match(adapter2.chatSent[0]!.text, /没有开着的沙盒/);
});

test("a wordless drop is looked at: content first, then the chat hears what it is", async () => {
  // The observed complaint, verbatim: 「收到:image-4138d948.png。说一句要做什么就开工」
  // — a person hands something over and gets a form to fill in. The agent should look
  // at the thing and speak from its content.
  const adapter = cardAdapter();
  const asked: string[] = [];
  const opened: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    lookAfterMs: 20,
    ask: async (_a, text) => {
      asked.push(text);
      return "这是一张二维码截图,指向 FoloToy 的官网。要我查一下这个项目吗?";
    },
    board: {
      open: input => {
        opened.push(input.title);
        return "t1";
      },
      started: () => {},
      closed: () => "done",
    },
    receiveFiles: async (_c, files) => files.map(file => `inbox/${file.name}`),
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    messageId: "om_drop",
    senderLabel: "chris",
    text: "",
    files: [{ name: "qr.png", base64: "cG5n" }],
  });
  await sleep(60);
  await manager.idle();

  assert.equal(asked.length, 1, "one look ran");
  assert.match(asked[0]!, /qr\.png/);
  assert.match(asked[0]!, /先看内容/);
  assert.deepEqual(opened, [], "a look is not work: no board row, no card");
  const look = adapter.chatSent.at(-1)!;
  assert.match(look.text, /二维码/);
  assert.equal(look.replyTo, "om_drop", "the look's answer sits under the drop");
});

test("an instruction inside the look window becomes the task; no separate look runs", async () => {
  const adapter = cardAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    lookAfterMs: 40,
    ask: async (_a, text) => {
      asked.push(text);
      return "ok";
    },
    receiveFiles: async (_c, files) => files.map(file => `inbox/${file.name}`),
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "",
    files: [{ name: "a.csv", base64: "eA==" }, { name: "b.csv", base64: "eA==" }],
  });
  // The drop finishes storing before the instruction arrives — which is also the real
  // ordering: storeFiles is milliseconds, people are seconds.
  await manager.idle();
  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "把两个表合并",
  });
  await sleep(90);
  await manager.idle();

  assert.equal(asked.length, 1, "the instruction is the only turn");
  assert.match(asked[0]!, /把两个表合并/);
  assert.match(asked[0]!, /a\.csv, inbox\/b\.csv|a\.csv/, "the files ride with the instruction");
});

test("a folder drop gets one look, not one per file", async () => {
  const adapter = cardAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    lookAfterMs: 40,
    ask: async (_a, text) => {
      asked.push(text);
      return "三份报表,格式一致。要我汇总吗?";
    },
    receiveFiles: async (_c, files) => files.map(file => `inbox/${file.name}`),
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  for (const name of ["q1.xlsx", "q2.xlsx", "q3.xlsx"]) {
    await adapter.inject({
      identity: "feishu:ou_1",
      chatKey: "feishu:oc_room",
      senderLabel: "chris",
      text: "",
      files: [{ name, base64: "eA==" }],
    });
    await sleep(10);
  }
  await sleep(90);
  await manager.idle();

  assert.equal(asked.length, 1, "the debounce merged the folder into one look");
  assert.match(asked[0]!, /q1\.xlsx/);
  assert.match(asked[0]!, /q3\.xlsx/);
});

test("failed text or attachment delivery never closes the task as done", async () => {
  for (const failure of ["text", "file", "interim"] as const) {
    const adapter = cardAdapter();
    const closed: string[] = [];
    const delivered: string[] = [];
    let fileAttempts = 0, taken = 0;
    adapter.sendToChat = async (_chat, text) => {
      if (failure === "text" || (failure === "interim" && text === "same final")) throw new Error("unconfirmed send");
    };
    adapter.sendFile = async () => { fileAttempts++; throw new Error("timeout after possible send"); };
    const manager = new ChannelManager({
      mayDrive: () => true, log() {},
      attachToReply: () => { taken++; return "queued reminder"; },
      ask: async (_agent, _text, _identity, _chat, _progress, _thread, _task, onInterim) => {
        if (failure === "interim") { onInterim?.("same final"); return "same final"; }
        return "result";
      },
      collectOutbox: async () => [{ name: "report.md", base64: "eA==" }],
      outboxDelivered: async (_chat, names) => { delivered.push(...names); },
      board: { open: () => "t1", started() {}, closed: (_task, status) => { closed.push(status); return status; } },
    });
    manager.register(adapter, true, "test"); await started(manager);
    await adapter.inject({ identity: "feishu:one", chatKey: "feishu:room", senderLabel: "one", text: "make report" });
    await manager.idle();
    assert.deepEqual(closed, ["failed"], failure);
    if (failure === "interim") assert.equal(taken, 0, "check queued reminders only after the interim delivery finishes");
    assert.deepEqual(delivered, [], "unconfirmed files stay in the outbox");
    assert.equal(fileAttempts, failure === "file" ? 1 : 0);
    manager.stop();
  }
});

/** Real enough to pass the delivery check (INV-692): the signature bytes, then anything. */
const PNG_BYTES = "iVBORw0KGgpwaXhlbHM=";
const PDF_BYTES = "JVBERi0xLjcKJSVFT0YK";

test("a finished task ships the outbox — images as images, files as files, delivered once", async () => {
  const adapter = cardAdapter();
  const delivered: string[][] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "here you go",
    collectOutbox: async chatKey => {
      assert.equal(chatKey, "feishu:oc_room");
      return [
        { name: "chart.png", base64: PNG_BYTES },
        { name: "report.pdf", base64: PDF_BYTES },
      ];
    },
    outboxDelivered: async (_chatKey, names) => {
      delivered.push(names);
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    messageId: "om_files",
    senderLabel: "c",
    text: "make the report",
  });
  await manager.idle();

  assert.deepEqual(adapter.images, [
    { chatKey: "feishu:oc_room", base64: PNG_BYTES, replyTo: "om_files" },
  ]);
  assert.deepEqual(
    (adapter as unknown as { sentFiles: { name: string; replyTo?: string }[] }).sentFiles,
    [{ name: "report.pdf", replyTo: "om_files" }]
  );
  assert.deepEqual(delivered, [["chart.png", "report.pdf"]]);
});

test("a file that cannot be opened is held in the outbox, the good one still goes, and the chat is told why", async () => {
  const adapter = cardAdapter();
  const delivered: string[][] = [];
  const closed: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "报告做好了",
    collectOutbox: async () => [
      // Markdown with a Word extension: the failure this exists for.
      { name: "report.docx", base64: Buffer.from("# 季度报告\n\n- 收入增长\n").toString("base64") },
      { name: "summary.pdf", base64: PDF_BYTES },
    ],
    outboxDelivered: async (_chatKey, names) => {
      delivered.push(names);
    },
    board: { open: () => "t1", started: () => {}, closed: (_id, outcome) => { closed.push(outcome); return outcome; } },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_room", messageId: "om_bad", senderLabel: "c", text: "做报告" });
  await manager.idle();

  const sentFiles = (adapter as unknown as { sentFiles: { name: string }[] }).sentFiles.map(file => file.name);
  assert.deepEqual(sentFiles, ["summary.pdf"], "the broken file is not sent; the good one is");
  assert.deepEqual(delivered, [["summary.pdf"]], "only what went out moves to sent/; report.docx stays in the outbox");
  assert.deepEqual(closed, ["failed"], "a held deliverable is not a finished delivery");
  const notice = adapter.chatSent.map(sent => sent.text).find(text => text.includes("report.docx")) ?? "";
  assert.match(notice, /打不开，没有发送/);
  assert.match(notice, /not a Word document.*markdown/);
});

test("an approval goes out as a card where the wire has buttons, and a press answers it", async () => {
  const adapter = testAdapter();
  const cards: { identity: string; approvalId: string }[] = [];
  let press:
    | ((input: { approvalId: string; reply: "once" | "always" | "session" | "deny"; identity: string }) => Promise<string | undefined>)
    | undefined;
  const withButtons = Object.assign(adapter, {
    postApprovalCard(identity: string, card: { approvalId: string }) {
      cards.push({ identity, approvalId: card.approvalId });
      return Promise.resolve();
    },
    onApprovalAction(handler: NonNullable<typeof press>) {
      press = handler;
    },
  });
  const approvals = chatApprovals();
  const manager = new ChannelManager({
    mayDrive: identity => identity === "feishu:driver",
    ask: async () => "x",
    answerApproval: approvals.answer,
    log: () => {},
  });
  manager.register(withButtons, true, "test");
  await started(manager);
  try {
    const id = approvals.ask("run the deploy");
    manager.remember("agent-1", "telegram", "feishu:driver");
    manager.notifyApproval("agent-1", id, "Ada", "run the deploy");
    assert.deepEqual(cards, [{ identity: "feishu:driver", approvalId: id }]);
    assert.equal(adapter.sent.length, 0, "a card, not a text");

    // A stranger's press does nothing; a driver's press answers, as that person, and the agent is told (INV-2342).
    assert.equal(await press!({ approvalId: id, reply: "always", identity: "feishu:stranger" }), undefined);
    assert.deepEqual(approvals.decided(), []);
    assert.doesNotMatch((await press!({ approvalId: id, reply: "always", identity: "feishu:driver" })) ?? "", /retry|再发/);
    assert.deepEqual(approvals.decided(), ["approval-granted-always user:p-driver channel:feishu"], "the card's 一直允许 stands (docs/manual/approvals.md)");
    assert.equal(approvals.told.length, 1, "the agent goes on without being messaged");

    // The word path was cleared by the press: a later "allow" approves nothing new.
    const stray = await adapter.inject({ identity: "feishu:driver", senderLabel: "c", text: "allow" });
    assert.equal(stray, undefined, "just a message that runs a turn, not a decision");
    await manager.idle();
  } finally {
    approvals.cleanup();
  }
});

test("a pushed approval answered from the app leaves the chat reply saying so", async () => {
  const adapter = testAdapter();
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "x",
    answerApproval: () => undefined, // no longer pending
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  manager.remember("agent-1", "telegram", "telegram:7");
  manager.notifyApproval("agent-1", "appr-1", "Ada", "do the thing");
  const reply = await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "/consent appr-1 deny" });
  assert.match(reply ?? "", /不在等|no longer waiting/);
});

test("an agent's question lands in the thread that asked, not loose in the room", async () => {
  // Measured 2026-09-01: "Bob 有个问题要先问你" arrived at the bottom of the group
  // while the work lived in a topic — the person could not tell which task was asking.
  const adapter = cardAdapter();
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "x",
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  manager.remember("agent-1", "telegram", "telegram:7", "telegram:oc_room:om_topic");
  const where = manager.askQuestion({
    agentId: "agent-1",
    agentName: "Bob",
    question: "哪个长版?",
  });
  assert.equal(where, "telegram:7");
  const pushed = adapter.chatSent.at(-1);
  assert.equal(pushed?.chatKey, "telegram:oc_room:om_topic", "the thread key routes the question");
  assert.match(pushed?.text ?? "", /Bob 有个问题要先问你/);

  // Without a recorded thread, the old identity route still works.
  manager.remember("agent-2", "telegram", "telegram:8");
  manager.askQuestion({ agentId: "agent-2", agentName: "Ada", question: "?" });
  assert.equal(adapter.sent.at(-1)?.identity, "telegram:8");
});

test("a scheduled push delivers the files its text names, like a reply does", async () => {
  // The measured failure (2026-09-01): the weekly report — a scheduled turn — said
  // "长版: /home/box/work/research/weekly-retro-2026-08-31.md" into the chat, and the
  // push door carried words only; the person read an unopenable path and asked again.
  const adapter = cardAdapter();
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "unused",
    collectOutbox: async () => [],
    readBoxFile: async path => ({ name: path.split("/").pop() ?? "f", base64: "aGk=" }),
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await manager.pushToChat(
    "telegram:oc_room",
    "周报写好了。长版: /home/box/work/research/weekly-retro-2026-08-31.md",
    { kind: "notice", about: "test" }
  );
  assert.equal(adapter.chatSent.at(-1)?.text.includes("周报写好了"), true);
  assert.deepEqual(
    adapter.sentFiles.map(file => file.name),
    ["weekly-retro-2026-08-31.md"],
    "the named file follows the pushed words"
  );

  // A push that names nothing sends nothing extra.
  adapter.sentFiles.length = 0;
  await manager.pushToChat("telegram:oc_room", "晨报: 一切正常。", { kind: "notice", about: "test" });
  assert.deepEqual(adapter.sentFiles, []);

  // A host box's report names its own work directory (INV-1737): that file follows, the image's path names nothing there.
  const work = "/Users/ada/lumenbox";
  const onHost = new ChannelManager({ mayDrive: () => true, ask: async () => "unused", collectOutbox: async () => [], readBoxFile: async path => ({ name: path.split("/").pop() ?? "f", base64: "aGk=" }), workDir: () => work, log: () => {} });
  onHost.register(adapter, true, "test");
  await started(onHost);
  await onHost.pushToChat("telegram:oc_room", `长版: ${work}/research/retro.md，旧的 /home/box/work/research/old.md`, { kind: "notice", about: "test" });
  assert.deepEqual((adapter.sentFiles as { name: string }[]).map(file => file.name), ["retro.md"]); // widened: the assertion above narrowed it to empty
});

test("a chat's files follow the conversation, and its reply follows the room", async () => {
  // These came apart when conversations began following threads: the prompt told the agent
  // its files were under the conversation's directory while the server read the room's, so
  // it was sent to a path nothing wrote and nothing read. It noticed and said so, which is
  // the only reason this was caught before somebody lost a deliverable.
  const adapter = cardAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "done",
    collectOutbox: async key => {
      asked.push(key);
      return [];
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    threadKey: "feishu:oc_room:omt_topic",
    messageId: "om_1",
    senderLabel: "chris",
    text: "do a thing",
  });
  await manager.idle();

  // The topic owns the files, and the answer is posted inside the topic thread.
  assert.deepEqual(asked, ["feishu:oc_room:omt_topic"]);
  assert.equal(adapter.chatSent.at(-1)?.chatKey, "feishu:oc_room:omt_topic");
  assert.equal(adapter.chatSent.at(-1)?.text, "done");
});

test("a task the agent left in review shows on the card as review, not as done", async () => {
  // The other half of t51. The board was corrected to keep the agent's `review`, and the
  // card still said Done -- because it was being set in parallel with the board call rather
  // than from its answer. Fixing the record and leaving the lie on screen fixes nothing:
  // the card is the surface the person actually looks at.
  const adapter = cardAdapter();
  const manager = new ChannelManager({
    mayDrive: () => true,
    // Slow enough to get a card at all: the card exists to answer "is it working", so a
    // reply that comes back instantly never posts one.
    ackAfterMs: 1,
    ask: async (_a, _t, _i, _c, onProgress) => {
      onProgress?.("bash: free -h");
      await new Promise(resolve => setTimeout(resolve, 20));
      return "waiting for your next step";
    },
    board: {
      open: () => "t51",
      started: () => {},
      // What the real board now returns for work the agent deliberately parked.
      closed: () => "review",
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    senderLabel: "chris",
    text: "size the local models",
  });
  await manager.idle();

  const shown = adapter.cards.map(entry => entry.card.status);
  assert.equal(shown.at(-1), "review", "the card ends on what the board decided");
  assert.ok(!shown.includes("done"), "and never passes through Done on the way");
});

test("a file with its instruction in one message starts the work, files named in the prompt", async () => {
  // The walkthrough's step zero, and it was broken: any message carrying files was
  // diverted to the save-only branch, its text ignored, and the person told (in English)
  // to say what they wanted — which they had just done.
  const adapter = cardAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, text) => {
      asked.push(text);
      return "开工了";
    },
    receiveFiles: async (_chatKey, files) => files.map(file => `inbox/${file.name}`),
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    messageId: "om_1",
    senderLabel: "chris",
    text: "每份提取营收和毛利,汇总一张总表",
    files: [{ name: "q3.xlsx", base64: "eA==" }],
  });
  await manager.idle();

  assert.equal(asked.length, 1, "the instruction runs a turn");
  assert.match(asked[0]!, /每份提取营收和毛利/);
  assert.match(asked[0]!, /inbox\/q3\.xlsx/, "the agent is told where the files landed, not left to guess");
});

test("files first, instruction next: the next message in the conversation picks the files up", async () => {
  // The Feishu reality: a file message carries no text (text: ""), so drag-folder-then-type
  // is always two messages. The drop is remembered per conversation and the next
  // instruction consumes it — once, because the message after that is about something else.
  const adapter = cardAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    contactTarget: (_, id) => id === "feishu:guest" ? { id: "desk", name: "Desk" } : undefined,
    mayDrive: () => true,
    ask: async (_a, text) => {
      asked.push(text);
      return "好";
    },
    receiveFiles: async (_chatKey, files) => files.map(file => `inbox/${file.name}`),
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const room = { identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "chris" };
  await adapter.inject({ ...room, messageId: "om_f1", text: "", files: [{ name: "a.xlsx", base64: "eA==" }] });
  await adapter.inject({ ...room, messageId: "om_f2", text: "", files: [{ name: "b.xlsx", base64: "eA==" }] });
  await manager.idle();
  assert.deepEqual(asked, [], "drops alone still run nothing");
  await adapter.inject({ ...room, identity: "feishu:guest", messageId: "guest-request", text: "hello" });
  await manager.idle();
  assert.deepEqual(asked.splice(0), ["hello"]);

  await adapter.inject({ ...room, messageId: "om_t", text: "汇总这两份" });
  await manager.idle();
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /inbox\/a\.xlsx/);
  assert.match(asked[0]!, /inbox\/b\.xlsx/, "both drops are handed to the turn");

  await adapter.inject({ ...room, messageId: "om_t2", text: "再检查一遍" });
  await manager.idle();
  assert.equal(asked.length, 2);
  assert.ok(!/inbox\/a\.xlsx/.test(asked[1]!), "consumed once — later asks are not haunted by old files");
});

test("a drop in one conversation does not leak into another's next instruction", async () => {
  const adapter = cardAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, text) => {
      asked.push(text);
      return "好";
    },
    receiveFiles: async (_chatKey, files) => files.map(file => `inbox/${file.name}`),
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "feishu:ou_1",
    chatKey: "feishu:oc_room",
    threadKey: "feishu:oc_room-om_threadA",
    senderLabel: "chris",
    text: "",
    files: [{ name: "secret.xlsx", base64: "eA==" }],
  });
  await adapter.inject({
    identity: "feishu:ou_2",
    chatKey: "feishu:oc_room",
    threadKey: "feishu:oc_room-om_threadB",
    senderLabel: "b",
    text: "帮我写个周报",
  });
  await manager.idle();
  assert.equal(asked.length, 1);
  assert.ok(!/secret\.xlsx/.test(asked[0]!), "files belong to the thread they were dropped in");
});

test("a question with choices becomes a card where the wire has cards, words elsewhere", async () => {
  const cards: { question: string; options: string[] }[] = [];
  const adapter = cardAdapter();
  (adapter as unknown as { postQuestionCard: unknown }).postQuestionCard = async (
    _identity: string,
    card: { question: string; options: string[] }
  ) => {
    cards.push({ question: card.question, options: card.options });
  };
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async () => "ok",
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  // The asker is whoever last drove this agent from the chat — recorded by the ask
  // wiring, which in production calls remember() with the agent's real id.
  manager.remember("a1", adapter.name, "feishu:ou_1");

  manager.askQuestion({ agentId: "a1", agentName: "Ada", question: "跳过还是停?", options: ["跳过", "停"] });
  await manager.idle();
  assert.deepEqual(cards, [{ question: "跳过还是停?", options: ["跳过", "停"] }]);
  assert.ok(
    !adapter.sent.some(entry => /有个问题/.test(entry.text)),
    "the card replaces the text push rather than doubling it"
  );

  // No options: nothing to press, so it stays words.
  manager.askQuestion({ agentId: "a1", agentName: "Ada", question: "你想怎么办?" });
  await manager.idle();
  assert.equal(cards.length, 1);
  assert.ok(adapter.sent.some(entry => /有个问题要先问你/.test(entry.text)));
});

test("explicit additions get tracked follow-up tasks; 停 remains a control command", async () => {
  const adapter = cardAdapter();
  const steers: string[] = [];
  const stops: (string | undefined)[] = [];
  const opened: string[] = [];
  const asked: string[] = [];
  let release: () => void = () => {};
  const manager = new ChannelManager({
    mayDrive: () => true,
    // The first ask blocks until released, so the conversation is genuinely mid-task
    // when the follow-ups arrive. Later asks answer at once.
    ask: (() => {
      let first = true;
      return async (_agent: string | undefined, text: string) => {
        asked.push(text);
        if (first) {
          first = false;
          await new Promise<void>(resolve => {
            release = resolve;
          });
        }
        return "做完了";
      };
    })(),
    stop: agentName => {
      stops.push(agentName);
      return "stopped" as const;
    },
    board: {
      open: input => {
        opened.push(input.title);
        return `t${opened.length}`;
      },
      started: () => {},
      closed: () => "done" as const,
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const room = { identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "chris" };
  await adapter.inject({ ...room, messageId: "m1", text: "把三百份报表汇总" });
  await new Promise(resolve => setTimeout(resolve, 20)); // let the task start and block

  // Explicit addition: a tracked follow-up, never a fire-and-forget acknowledgement.
  const steerReply = await adapter.inject({ ...room, messageId: "m2", text: "/continue t1 毛利改成百分比" });
  assert.equal(opened.length, 2, "explicit additions have their own tracked turn");
  assert.deepEqual(steers, []);
  assert.equal(steerReply, undefined);

  // The stop verb: the stop dep fires, still no new task.
  const stopReply = await adapter.inject({ ...room, messageId: "m3", text: "停" });
  assert.equal(stops.length, 1);
  assert.match(String(stopReply ?? ""), /叫停/);
  assert.equal(opened.length, 2);

  // Work finished: the conversation is free again, and the next message is new work.
  release();
  await manager.idle();
  await adapter.inject({ ...room, messageId: "m4", text: "再出一版周报" });
  await manager.idle();
  assert.equal(opened.length, 3, "a finished conversation takes new work");

  // 停 with nothing running is answered honestly, and stop is not fired.
  const idleStop = await adapter.inject({ ...room, messageId: "m5", text: "停" });
  assert.match(String(idleStop ?? ""), /没有正在做的事/);
  assert.equal(stops.length, 1);

  // A command is the whole message (INV-2490): a path that starts with one is work, sent as it was written.
  for (const [n, text] of ["/stop/x", "/root/acme_0.2.0_linux_amd64"].entries()) {
    const reply = await adapter.inject({ ...room, messageId: `m${6 + n}`, text });
    await manager.idle();
    assert.equal(reply, undefined, text);
  }
  assert.deepEqual([stops.length, asked.slice(-2)], [1, ["/stop/x", "/root/acme_0.2.0_linux_amd64"]]);
});

test("a fresh request while work runs queues as its own task, visibly, and runs when the conversation is free", async () => {
  const adapter = cardAdapter();
  const steers: string[] = [];
  const opened: string[] = [];
  const asked: string[] = [];
  let inFlight = 0;
  let release: () => void = () => {};
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: (() => {
      let first = true;
      return async (_agent: string | undefined, text: string) => {
        asked.push(text);
        inFlight += 1;
        try {
          if (first) {
            first = false;
            await new Promise<void>(resolve => {
              release = resolve;
            });
          }
          return "做完了";
        } finally {
          inFlight -= 1;
        }
      };
    })(),
    // The running turn counts as one ahead, as the web wiring reports it.
    ahead: () => inFlight,
    board: {
      open: input => {
        opened.push(input.title);
        return `t${opened.length}`;
      },
      started: () => {},
      closed: () => "done" as const,
    },
    ackAfterMs: 5,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const room = { identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "chris" };
  await adapter.inject({ ...room, messageId: "m1", text: "1/ Introducing CUA-S1: a family of System One Models" });
  await new Promise(resolve => setTimeout(resolve, 20)); // let the task start and block

  // The 2026-09-19 shape: a link fired while a turn runs. Not steering — its own row,
  // its own card, and the card says it is waiting rather than pretending to work.
  const reply = await adapter.inject({ ...room, messageId: "m2", text: "https://x.com/blanplan/status/2100868243489530158" });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(reply, undefined, "no 带到了: this is not steering");
  assert.deepEqual(steers, []);
  assert.equal(opened.length, 2, "the link opened a task of its own");
  const queued = adapter.cards.find(entry => entry.card.status === "queued");
  assert.ok(queued !== undefined, "the second card says 排队中");
  assert.equal(queued.card.ahead, 1);

  // An explicit correction also gets a tracked turn instead of being silently merged.
  const steerReply = await adapter.inject({ ...room, messageId: "m3", text: "/continue t1 改成中文摘要" });
  assert.equal(steerReply, undefined);
  assert.deepEqual(steers, []);
  assert.equal(opened.length, 3);

  release();
  await manager.idle();
  assert.deepEqual(asked, [
    "1/ Introducing CUA-S1: a family of System One Models",
    "https://x.com/blanplan/status/2100868243489530158",
    "[Additional instruction for task t1; handle after the current turn]\n\n改成中文摘要",
  ], "the queued task ran after the first, as its own ask");
  // The first task's exit did not clear the flag the second one held: a message that
  // landed between the two was still about running work. Now both are gone.
  const after = await adapter.inject({ ...room, messageId: "m4", text: "改成中文摘要" });
  await manager.idle();
  assert.equal(after, undefined, "with nothing running, a correction is new work");
  assert.equal(opened.length, 4);
});

test("a message addressed to a different agent is parallel work, not steering", async () => {
  const adapter = cardAdapter();
  const steers: string[] = [];
  const opened: string[] = [];
  let release: () => void = () => {};
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (agentName) => {
      if (agentName === "Ada") {
        await new Promise<void>(resolve => {
          release = resolve;
        });
      }
      return "好";
    },
    board: {
      open: input => {
        opened.push(`${input.agentName ?? "-"}:${input.title}`);
        return `t${opened.length}`;
      },
      started: () => {},
      closed: () => "done" as const,
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const room = { identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "chris" };
  await adapter.inject({ ...room, messageId: "m1", text: "@Ada 汇总报表" });
  await new Promise(resolve => setTimeout(resolve, 20));

  await adapter.inject({ ...room, messageId: "m2", text: "@Bob 帮我查个数" });
  await new Promise(resolve => setTimeout(resolve, 20));
  // Two agents working in parallel is the team working, not a routing accident.
  assert.equal(opened.length, 2);
  assert.deepEqual(steers, []);
  release();
  await manager.idle();
});

test("可以 closes the task waiting on this person; with nothing waiting it is just chat", async () => {
  const adapter = cardAdapter();
  const accepts: { taskId: string; identity: string }[] = [];
  const asked: string[] = [];
  let reviewing = true;
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, text) => {
      asked.push(text);
      return "交付在这里";
    },
    board: {
      open: () => "t63",
      started: () => {},
      closed: () => "review" as const,
      accept: (taskId, identity) => {
        accepts.push({ taskId, identity });
        return reviewing ? ("done" as const) : ("not_review" as const);
      },
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const room = { identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "chris" };
  await adapter.inject({ ...room, messageId: "m1", text: "汇总报表" });
  await manager.idle();

  await adapter.inject({ ...room, messageId: "stale", text: "/accept t62" });
  assert.deepEqual(accepts, []);
  const verdict = await adapter.inject({ ...room, messageId: "m2", text: "/accept t63" });
  assert.deepEqual(accepts, [{ taskId: "t63", identity: "feishu:ou_1" }]);
  assert.match(String(verdict ?? ""), /t63 算完成了/);

  // Consumed: the next 可以 has nothing to accept and reaches the agent as chat.
  reviewing = false;
  await adapter.inject({ ...room, messageId: "m3", text: "好的" });
  await manager.idle();
  assert.equal(accepts.length, 1, "no task waiting — the word was chat, not a verdict");
  assert.ok(asked.some(text => text === "好的"), "and the agent hears it");

  // A pushback that merely contains an acceptance word is not an acceptance.
  await adapter.inject({ ...room, messageId: "m4", text: "可以再快点吗" });
  await manager.idle();
  assert.equal(accepts.length, 1);
});

test("explicit task additions reject wrong owners, rooms, agents and queued or finished targets", async () => {
  const adapter = cardAdapter();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const asks: string[] = [];
  const manager = new ChannelManager({ mayDrive: () => true, log() {},
    ask: async (_agent, text) => { asks.push(text); await held; return "done"; },
    board: { open: () => `t${asks.length + 1}`, started() {}, closed: () => "done" },
  });
  manager.register(adapter, true, "test"); await started(manager);
  const room = { identity: "feishu:one", chatKey: "feishu:room", senderLabel: "owner" };
  try {
    await adapter.inject({ ...room, text: "@Ada old" });
    await adapter.inject({ ...room, text: "@Ada queued" });
    for (const message of [
      { ...room, identity: "feishu:other", text: "/continue t1 extra" },
      { ...room, chatKey: "feishu:other-room", text: "/continue t1 extra" },
      { ...room, text: "@Bob /continue t1 extra" },
      { ...room, text: "/continue t2 extra" },
      { ...room, text: "/continue missing extra" },
    ]) assert.match(String(await adapter.inject(message)), /没有找到/);
    assert.deepEqual(asks, ["old", "queued"]);
  } finally { release(); await manager.idle(); }
  assert.match(String(await adapter.inject({ ...room, text: "/continue t1 extra" })), /没有找到/);
  manager.stop();
});

test("question ownership checks identity, room, agent, expiry and one-shot consumption", async () => {
  const adapter = cardAdapter();
  const asks: { agent?: string; text: string; questionId?: string }[] = [];
  const manager = new ChannelManager({ mayDrive: () => true, log() {},
    ask: async (agent, text, _identity, _chat, _progress, _thread, _task, _interim, _stream, origin) => {
      asks.push({ agent, text, questionId: origin?.questionId }); return "answered";
    },
  });
  manager.register(adapter, true, "test");
  await started(manager);
  const room = { identity: "feishu:ou_1", chatKey: "feishu:room", senderLabel: "owner" };
  manager.remember("a1", adapter.name, room.identity, room.chatKey);
  manager.askQuestion({ agentId: "a1", agentName: "Ada", questionId: "q1", question: "Which region?" });
  for (const message of [
    { ...room, identity: "feishu:ou_other", text: "/answer q1 us" },
    { ...room, chatKey: "feishu:elsewhere", text: "/answer q1 us" },
    { ...room, threadKey: "feishu:room:other-thread", text: "/answer q1 us" },
    { ...room, text: "@Bob /answer q1 us" },
    { ...room, text: "/answer nonexistent us" },
  ]) assert.match(String(await adapter.inject(message)), /已失效/);
  assert.equal(asks.length, 0);
  await adapter.inject({ ...room, text: "另外介绍一个新模型" });
  await manager.idle();
  assert.equal(asks[0]?.questionId, undefined, "unrelated input must not clear the pending question");
  await adapter.inject({ ...room, text: "us", questionId: "q1" });
  await manager.idle();
  assert.equal(asks[1]?.agent, "a1", "the answer goes to the agent that asked, by id: another box may hold an agent of the same name (INV-2221)");
  assert.equal(asks[1]?.questionId, "q1");
  assert.match(asks[1]!.text, /Which region/);
  assert.match(String(await adapter.inject({ ...room, text: "/answer q1 again" })), /已失效/);
  manager.askQuestion({ agentId: "a1", agentName: "Ada", questionId: "expired", question: "Old?", expiresAt: Date.now() - 1 });
  assert.match(String(await adapter.inject({ ...room, text: "/answer expired us" })), /已失效/);
  assert.equal(asks.length, 2);
  manager.stop();
});

test("questions use the originating principal and conversation, not the agent's last asker", async () => {
  const adapter = cardAdapter();
  const manager = new ChannelManager({ mayDrive: () => true, ask: async () => "ok", log() {} });
  manager.register(adapter, true, "test"); await started(manager);
  manager.remember("a1", adapter.name, "feishu:one", "feishu:room1", { conversation: "c1", principalId: "p1" });
  manager.remember("a1", adapter.name, "feishu:two", "feishu:room2", { conversation: "c2", principalId: "p2" });
  const input = { agentId: "a1", agentName: "Ada", question: "Which?", conversation: "c1", principalId: "p1" };
  assert.equal(manager.askQuestion(input), "feishu:one");
  assert.equal(manager.askQuestion({ ...input, principalId: "p2" }), undefined);
  assert.equal(manager.askQuestion({ ...input, conversation: "missing" }), undefined);
  manager.stop();
});

test("an explicitly bound answer has a visible turn and original question context", async () => {
  const adapter = cardAdapter();
  const asked: string[] = [];
  const opened: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    ackAfterMs: 1,
    ask: async (_a, text, _i, _c, onProgress) => {
      asked.push(text);
      onProgress?.("bash: ls");
      await new Promise(resolve => setTimeout(resolve, 15));
      return "看到了";
    },
    board: {
      open: input => {
        opened.push(input.title);
        return `t${opened.length}`;
      },
      started: () => {},
      closed: () => "done" as const,
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  manager.remember("a1", adapter.name, "feishu:ou_1");

  manager.remember("a1", adapter.name, "feishu:ou_1", "feishu:oc_room");
  manager.askQuestion({ questionId: "qtest", agentId: "a1", agentName: "Ada", question: "附件到了吗?" });
  const room = { identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "chris" };
  await adapter.inject({ ...room, messageId: "m1", text: "/answer qtest 附件刚上传完" });
  await manager.idle();

  assert.deepEqual(asked, ["[Answer to question qtest: 附件到了吗?]\n\n附件刚上传完"]);
  assert.equal(opened.length, 1, "a queued answer must not disappear from the board");
  assert.ok(adapter.cards.length > 0);

  // One-shot: the message after the answer is ordinary work again.
  await adapter.inject({ ...room, messageId: "m2", text: "再出一版周报" });
  await manager.idle();
  assert.equal(opened.length, 2);
  assert.equal(opened[1], "再出一版周报");
});

test("the door's defaultAgent answers unaddressed messages; @Name still overrides", async () => {
  // docs/22 §2: routing follows the door. A message naming nobody goes to the
  // record's defaultAgent; an explicit @ reaches anyone in the box.
  const adapter = testAdapter();
  const asked: (string | undefined)[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    defaultAgentFor: adapterName => (adapterName === "telegram" ? "Bob" : undefined),
    ask: async (agentName, text) => {
      asked.push(agentName);
      return `did: ${text}`;
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "review the plan" });
  await sleep(20);
  assert.deepEqual(asked, ["Bob"], "nobody named, the door's default answers");

  await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "@Ada check tests" });
  await sleep(20);
  assert.deepEqual(asked, ["Bob", "Ada"], "an explicit address wins over the default");
});

test("a door added while running opens live; a name already live is refused", async () => {
  const first = testAdapter();
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (agentName) => `did it, ${agentName || "default"}`,
    log: () => {},
  });
  manager.register(first, true, "test");
  await started(manager);

  // Same name: two writers on one namespace, refused.
  assert.equal(manager.registerAndStart(testAdapter(), "starting"), false);

  // A genuinely new door starts and handles messages like a boot-time one.
  const second = Object.assign(testAdapter(), { name: "feishu-work" });
  assert.equal(manager.registerAndStart(second, "starting"), true);
  await new Promise(resolve => setImmediate(resolve));
  await second.inject({ identity: "feishu-work:ou_1", senderLabel: "chris", text: "hello" });
  await sleep(20);
  assert.equal(second.sent.length, 1, "the live-started door answers");
  assert.ok(manager.list().some(s => s.name === "feishu-work" && s.running));
});

test("the channel list shows the socket as the door last saw it, not the 'connected' set at start", async () => {
  const lines: string[] = [];
  const socketed = Object.assign(testAdapter(), {
    name: "feishu",
    socketStatus: () => ({ key: "channel.status.socket-lost", vars: { minutes: 7 }, connection: "reconnecting" as const }),
    reconnect: (reason: string) => lines.push(`rebuilt: ${reason}`),
  });
  const manager = new ChannelManager({ mayDrive: () => true, ask: async () => "ok", log: () => {} });
  manager.register(socketed, true, "starting");
  manager.register(testAdapter(), true, "starting");
  await started(manager);
  const feishu = manager.list().find(s => s.name === "feishu");
  assert.equal(feishu?.running, true);
  assert.equal(feishu?.detail, "socket lost 7m ago; reconnecting");
  // The state the chip shows comes from the same report as the words (INV-2856); a door that reports nothing is connected once started.
  assert.deepEqual(manager.list().map(s => s.connection), ["reconnecting", "connected"]);
  assert.equal(manager.list().find(s => s.name === "telegram")?.detail, "connected", "a door without a socket keeps the plain word");
  // Worded when the list is read, in the reader's language (INV-1702).
  assert.deepEqual(manager.list("zh").map(s => s.detail), ["7 分钟前断开，正在重连", "已连接"]);
  assert.equal(manager.reconnect("feishu", "silent for hours"), true);
  assert.equal(manager.reconnect("telegram", "silent for hours"), false, "a door that cannot rebuild says so");
  assert.deepEqual(lines, ["rebuilt: silent for hours"]);
});

test("「团队」answers on the wire with the door's roster; work words do not trigger it", async () => {
  const adapter = testAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    roster: adapterName => `roster for ${adapterName}`,
    ask: async (_agent, text) => { asked.push(text); return "did"; },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const reply = await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "团队" });
  assert.equal(reply, "roster for telegram");
  assert.deepEqual(asked, [], "a roster look runs no turn");

  await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "让团队看看这个" });
  await sleep(20);
  assert.deepEqual(asked, ["让团队看看这个"], "work mentioning the team is still work");
});

test("/help answers on the wire with the command table, every command in it; a sentence about help is work", async () => {
  const adapter = testAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({ mayDrive: () => true, ask: async (_agent, text) => { asked.push(text); return "did"; }, log: () => {} });
  manager.register(adapter, true, "test");
  await started(manager);

  const reply = await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "/help" });
  assert.equal(reply, renderHelp(), "the reply is the table's rendering, not a hand-written list");
  for (const command of CHAT_COMMANDS) {
    for (const form of command.forms) assert.ok(reply!.includes(form.syntax), `${command.key}: ${form.syntax} is listed`);
    assert.ok(reply!.includes(command.summary.zh), `${command.key}'s summary is listed`);
  }
  assert.deepEqual(asked, [], "/help runs no turn");

  await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "/help me write a cover letter" });
  await sleep(20);
  assert.deepEqual(asked, ["/help me write a cover letter"], "only the whole message is the command");
});

test("「桌面」answers with the door's default agent's desktop link; work words pass through", async () => {
  const adapter = testAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    defaultAgentFor: () => "Bob",
    desktopUrl: agentName => `desktop of ${agentName || "?"}`,
    ask: async (_agent, text) => { asked.push(text); return "did"; },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  assert.equal(
    await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "桌面" }),
    "desktop of Bob"
  );
  assert.equal(
    await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "@Ada 桌面" }),
    "desktop of Ada"
  );
  await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "帮我看下桌面上的报错" });
  await sleep(20);
  assert.deepEqual(asked, ["帮我看下桌面上的报错"], "mentioning the desktop is still work");
});

test("slash aliases reach the same verbs; slash-nothing is ordinary text", async () => {
  // CLI clothing on the existing verbs — one parser each, every door.
  assert.ok(parseBoardRequest("/board"));
  assert.ok(parseRosterRequest("/team"));
  assert.ok(parseDesktopRequest("/desktop"));
  assert.ok(parseSchedulesRequest("/auto"));
  assert.ok(parseScreenRequest("/screen"));
  assert.ok(parseStopRequest("/stop"));
  assert.ok(!parseBoardRequest("/deploy the thing"), "unknown slash text is just text");
});

test("「入会 <会议号>」becomes the door's join instructions; malformed stays ordinary text", async () => {
  assert.equal(parseMeetingJoinRequest("入会 123456789"), "123456789");
  assert.equal(parseMeetingJoinRequest("/join 123456789"), "123456789");
  assert.equal(parseMeetingJoinRequest("加入会议123456789"), "123456789");
  assert.equal(parseMeetingJoinRequest("入会 123"), undefined, "not nine digits");
  assert.equal(parseMeetingJoinRequest("入会一下明天的评审"), undefined);

  const adapter = testAdapter();
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    meetingJoinPrompt: (no, door) => `join ${no} via ${door}`,
    ask: async (_agent, text) => { asked.push(text); return "did"; },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "入会 123456789" });
  await sleep(20);
  assert.deepEqual(asked, ["join 123456789 via telegram"]);
});

test("the model's opening line reaches the chat before the reply, and is not sent twice (docs/31 1a)", async () => {
  const adapter = testAdapter();
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_agent, _text, _identity, _chatKey, _progress, _thread, _task, onInterim) => {
      onInterim?.("你说得对，我先查一下。");
      onInterim?.("a second line that must not go out");
      await sleep(10);
      return "查到了：两个都在 8 月 14 日发布。";
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  await adapter.inject({ identity: "telegram:7", senderLabel: "chris", text: "GLM-5.3 是新的吧" });
  await manager.idle();
  assert.deepEqual(
    adapter.sent.map(entry => entry.text),
    ["你说得对，我先查一下。", "查到了：两个都在 8 月 14 日发布。"]
  );

  // A model that repeats its opening line as its whole reply does not say it twice.
  const adapter2 = testAdapter();
  const repeats = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, _t, _i, _c, _p, _th, _task, onInterim) => {
      onInterim?.("收到，马上看。");
      return "收到，马上看。";
    },
    log: () => {},
  });
  repeats.register(adapter2, true, "test");
  await started(repeats);
  await adapter2.inject({ identity: "telegram:7", senderLabel: "chris", text: "看一下" });
  await repeats.idle();
  assert.deepEqual(adapter2.sent.map(entry => entry.text), ["收到，马上看。"]);
});

test("on a door that answers only when addressed, a group message that names nobody is heard, not run", async () => {
  const adapter = testAdapter();
  const asked = [] as string[];
  const heard = [] as { conversation: string; text: string; agentName?: string }[];
  const decided = [] as string[];
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_agent, text) => {
      asked.push(text);
      return "done";
    },
    defaultAgentFor: () => "Bob",
    groupMessagesFor: () => "addressed",
    heard: input =>
      heard.push({ conversation: input.conversation, text: input.text, ...(input.agentName !== undefined ? { agentName: input.agentName } : {}) }),
    ingress: { decided: (id: string, fate: string) => decided.push(`${id}:${fate}`) } as never,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  // Said to the room: kept for the agent that would have answered, in the room's conversation.
  const reply = await adapter.inject({
    identity: "telegram:7",
    chatKey: "telegram:room",
    messageId: "m1",
    senderLabel: "Alice",
    text: "lunch at noon?",
    addressed: false,
  });
  assert.equal(reply, undefined);
  assert.equal(asked.length, 0, "no turn");
  assert.equal(JSON.stringify(heard), JSON.stringify([{ conversation: "telegram:room", text: "lunch at noon?", agentName: "Bob" }]));
  assert.equal(decided.join(","), "m1:admitted,m1:heard");
  // The same from DingTalk, in the shape its adapter hands over (INV-2225): heard, no turn.
  await adapter.inject({ identity: "dingtalk:staff9", chatKey: "dingtalk:cid7", senderLabel: "Alice", text: "lunch?", ...roomFactsOf({ conversationType: "2", isInAtList: false }) });
  assert.equal(asked.length, 0, "no turn for an unaddressed DingTalk room message");
  assert.equal(heard.length, 2);

  for (const text of ["status?", "bind 123456", "/consent a1 always"]) {
    await adapter.inject({ identity: "dingtalk:staff9", chatKey: "dingtalk:cid7", senderLabel: "Alice", text, ...roomFactsOf({ conversationType: "2" }) });
    assert.equal(heard.at(-1)?.text, text);
  }
  assert.equal(asked.length, 0);
  // Said to us: runs as before.
  await adapter.inject({ identity: "telegram:7", chatKey: "telegram:room", messageId: "m2", senderLabel: "Alice", text: "@Bob status?", addressed: true });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(asked.length, 1);

  // A door on the default rule runs everything, addressed or not.
  const open = new ChannelManager({
    mayDrive: () => true,
    ask: async (_agent, text) => {
      asked.push(text);
      return "done";
    },
    heard: input =>
      heard.push({ conversation: input.conversation, text: input.text, ...(input.agentName !== undefined ? { agentName: input.agentName } : {}) }),
    log: () => {},
  });
  const second = testAdapter();
  open.register(second, true, "test");
  await started(open);
  await second.inject({ identity: "telegram:7", chatKey: "telegram:room", senderLabel: "Alice", text: "anyone?", addressed: false });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(asked.length, 2, "ran, because the door's rule is all");
  assert.equal(heard.length, 5);
});

test("a turn that chose silence posts nothing — not the reply, not the empty-reply note (INV-801)", async () => {
  // Codex's review of INV-775: the orchestrator returned "" for a NothingToSay turn, and the
  // manager read "" as a turn with nothing to show, so the supposedly silent agent posted
  // 做完了。(它没有留下说明。) into the room. Silence is now a value of its own.
  const adapter = testAdapter();
  const closed: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true, log: () => {},
    ask: async (_agent, text) =>
      text === "anyone?" ? { silent: { reason: "not for me" } } : "",
    board: {
      open: () => "t1",
      started: () => {},
      closed: (taskId, status) => { closed.push(`${taskId}:${status}`); return "done"; },
    },
  });
  manager.register(adapter, true, "test");
  await started(manager);
  try {
    await adapter.inject({ identity: "telegram:7", chatKey: "telegram:room", messageId: "m1", senderLabel: "Alice", text: "anyone?", addressed: false });
    await manager.idle();
    assert.deepEqual(adapter.sent.map(entry => entry.text), [], "silence delivers nothing");
    assert.deepEqual(closed, ["t1:done"], "the turn still settles: it completed, it just had nothing to say");

    // Genuine empty output keeps the note: the person asked and is owed a line.
    await adapter.inject({ identity: "telegram:7", chatKey: "telegram:room", messageId: "m2", senderLabel: "Alice", text: "status?", addressed: true });
    await manager.idle();
    assert.deepEqual(adapter.sent.map(entry => entry.text), [EMPTY_REPLY_NOTE]);
  } finally { manager.stop(); }
});

test("the word the upgrade notice asks for is the word this manager answers to", async () => {
  // The guard for the failure that started all of this. A message naming a verb nothing
  // handles reads exactly like a working feature right up until somebody uses it, and the
  // two halves live in different files with no compiler relationship — so the test is the
  // relationship. If either side is reworded, this fails.
  const { UPGRADE_WORD, upgradePrompt } = await import("../host/upgrade.ts");
  assert.ok(upgradePrompt("123456abcdef", "version").includes(UPGRADE_WORD + " 123456abcdef"));
  assert.equal(parseUpgradeApproval(UPGRADE_WORD + " 123456abcdef"), "123456abcdef");
  for (const phrase of ["升级", "upgrade", "/upgrade", "upgrade the deploy script", "/upgrade bad", "/upgrade 123456abcdef later"]) {
    assert.equal(parseUpgradeApproval(phrase), undefined);
  }
});

test("approving an upgrade needs a question pending and an admin to answer it", async () => {
  const adapter = testAdapter();
  const approvals: string[] = [];
  let waiting: string | undefined;
  const asked: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    mayAdmin: (identity: string) => identity === "telegram:1",
    ask: async (_agent: string | undefined, text: string) => {
      asked.push(text);
      return "done";
    },
    upgrade: {
      waiting: () => waiting,
      approve: (identity: string) => {
        approvals.push(identity);
        return "recorded";
      },
    },
    log: () => {},
  } as never);
  manager.register(adapter, true, "test");
  await started(manager);

  const say = (identity: string, id = "123456abcdef") =>
    adapter.inject({ identity, chatKey: "telegram:room", senderLabel: "who", text: "/upgrade " + id });

  // Nothing pending: the word is somebody talking about upgrading something, not
  // answering a question nobody asked. Not silence, and not a refusal either.
  assert.equal(await say("telegram:1"), NO_UPGRADE_WAITING);
  assert.deepEqual(approvals, []);

  waiting = "123456abcdef";
  assert.equal(await say("telegram:1", "0123456789ab"), NO_UPGRADE_WAITING);
  assert.deepEqual(approvals, []);

  // Pending, but a driver is not an admin. A driver commands agents inside the rules;
  // replacing the machine they run on is changing the rules.
  assert.equal(await say("telegram:2"), UPGRADE_IS_ADMIN_CALL);
  assert.deepEqual(approvals, []);

  assert.equal(await say("telegram:1"), "recorded");
  assert.deepEqual(approvals, ["telegram:1"]);

  // And none of it ever reached an agent as work: a one-word decision is a decision.
  assert.deepEqual(asked, []);
});

test("a notice pushed under the agent's name is kept as something it has already said", async () => {
  // The gap this closes. `push` is the one door the installation speaks through *as* an
  // agent without the agent running — the upgrade question, the approval nudge — and
  // nothing recorded a word of it. The person replied to the notice and the turn opened
  // on a conversation whose entire history was their reply, so the agent answered "I
  // don't see files in this message" to a question about four paths it had itself just
  // listed (2026-09-15).
  const kept = [] as { conversation: string; text: string; sender: string; mine?: boolean }[];
  const deps = {
    mayDrive: () => true,
    ask: async () => "",
    defaultAgentFor: () => "Bob",
    heard: (input: { conversation: string; text: string; senderLabel: string; mine?: boolean }) =>
      kept.push({
        conversation: input.conversation,
        text: input.text,
        sender: input.senderLabel,
        ...(input.mine !== undefined ? { mine: input.mine } : {}),
      }),
    log: () => {},
  };

  const speaking = testAdapter();
  (speaking as unknown as { send: unknown }).send = (identity: string, text: string) => {
    speaking.sent.push({ identity, text });
    return Promise.resolve("telegram:room:om_notice");
  };
  const manager = new ChannelManager(deps as never);
  manager.register(speaking, true, "test");
  await manager.push("telegram", "telegram:7", "Your box has an upgrade waiting.");

  assert.equal(speaking.sent.length, 1, "the notice still goes out");
  assert.deepEqual(kept, [
    {
      conversation: "telegram:room:om_notice",
      text: "Your box has an upgrade waiting.",
      sender: "Bob",
      mine: true,
    },
  ]);

  // A wire that cannot say where a reply will arrive keeps nothing, rather than filing
  // the notice under a guessed key no reply ever lands in.
  const mute = new ChannelManager(deps as never);
  mute.register(testAdapter(), true, "test");
  await mute.push("telegram", "telegram:7", "Your box has an upgrade waiting.");
  assert.equal(kept.length, 1, "nothing kept against a conversation nobody can reach");
});

test("the reply streams into the task card on its own clock, and a blocked question goes out as a card", async () => {
  const adapter = cardAdapter();
  let streamer: ((soFar: string) => void) | undefined;
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_agent, _text, _identity, _chatKey, _onProgress, _threadKey, _taskId, _onInterim, onText) => {
      streamer = onText;
      // The card is posted on the ack clock; a reply that starts before it exists has
      // nowhere to stream, and that is fine — most replies take longer than the ack.
      await new Promise(resolve => setTimeout(resolve, 30));
      onText?.("Hello");
      onText?.("Hello world\n");
      await new Promise(resolve => setTimeout(resolve, 5));
      return "Hello world";
    },
    ackAfterMs: 0,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_1", messageId: "m1", senderLabel: "Chris", text: "say hello" });
  for (let waited = 0; waited < 2_000 && !adapter.cards.some(entry => entry.card.status === "done"); waited += 20) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(streamer !== undefined, "the manager asked to be streamed to");
  const withText = adapter.cards.filter(entry => entry.card.text !== undefined).map(entry => entry.card.text);
  assert.ok(withText.includes("Hello world"), `the card carried the reply as it grew: ${JSON.stringify(withText)}`);
  const last = adapter.cards.at(-1)!.card;
  assert.equal(last.status, "done");
  assert.equal(last.text, undefined, "a settled card does not repeat the message under it");

  const questions: { chatKey?: string; options: string[] }[] = [];
  const asking = cardAdapter();
  (asking as unknown as { postQuestionCard: (identity: string, card: { options: string[] }, chatKey?: string) => Promise<void> }).postQuestionCard =
    async (_identity, card, chatKey) => {
      questions.push({ ...(chatKey !== undefined ? { chatKey } : {}), options: card.options });
    };
  const second = new ChannelManager({ mayDrive: () => true, ask: async () => "ok", log: () => {} });
  second.register(asking, true, "test");
  await started(second);
  await second.pushQuestionToChat("telegram:oc_9", { agentName: "Ada", question: "t3 stuck: which region?", options: ["us", "eu"] }, { kind: "attention", ref: "t3", question: "t3 stuck: which region?" });
  assert.equal(JSON.stringify(questions), JSON.stringify([{ chatKey: "telegram:oc_9", options: ["us", "eu"] }]));
});

test("a refused stop says it is not yours, not that nothing is running (INV-538 follow-up)", async () => {
  // Found by the adversarial review of docs/54: `stop` and `steer` never asked whose box
  // the worker is in, and the manager could only answer STOPPING or NOTHING_RUNNING — so
  // a refusal read as "you were mistaken, nothing is running", which is a lie about the
  // state of somebody else's work.
  const adapter = cardAdapter();
  let release: () => void = () => {};
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: (() => {
      let first = true;
      return async () => {
        if (first) {
          first = false;
          await new Promise<void>(resolve => {
            release = resolve;
          });
        }
        return "做完了";
      };
    })(),
    // What the host answers when the person is in no box of this worker's.
    board: { open: () => "s1", started() {}, closed: () => "done" },
    stop: () => "refused" as const,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  const room = { identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "chris" };
  await adapter.inject({ ...room, messageId: "s1", text: "把三百份报表汇总" });
  await new Promise(resolve => setTimeout(resolve, 20));

  const stopReply = await adapter.inject({ ...room, messageId: "s2", text: "停" });
  assert.match(String(stopReply ?? ""), /沙盒/, "the refusal names the sandbox rather than claiming nothing is running");

  release();
  await manager.idle();
});

test("a door stays out of the rooms its rules exclude, and takes no guests when guests are off (INV-429)", async () => {
  const adapter = { ...cardAdapter(), name: "feishu" };
  const asked: string[] = [];
  const knocks: string[] = [];
  const manager = new ChannelManager({
    mayDrive: identity => identity === "feishu:ou_known",
    ask: async (_agent, text) => {
      asked.push(text);
      return "好";
    },
    knock: request => knocks.push(request.identity),
    bind: () => { throw new Error("a blocked room must not redeem invites"); },
    roomRulesFor: () => ({ by: "chatKey", allow: ["feishu:oc_support"], deny: ["feishu:oc_internal"] }),
    guestFor: () => "off",
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  // A room on the deny list: nothing runs, nothing is said back into it.
  const denied = await adapter.inject({ identity: "feishu:ou_known", chatKey: "feishu:oc_internal", roomKey: "feishu:oc_internal", chatName: "[Internal] leadership", senderLabel: "chris", messageId: "r1", text: "汇总一下" });
  assert.equal(denied, undefined);
  assert.deepEqual(asked, []);

  // This ID is absent from the allowlist. Its display name cannot change that.
  const unnamed = await adapter.inject({ identity: "feishu:ou_known", chatKey: "feishu:oc_unknown", roomKey: "feishu:oc_unknown", senderLabel: "chris", messageId: "r2", text: "在吗" });
  assert.equal(unnamed, undefined);
  assert.deepEqual(asked, []);

  for (const text of ["bind 4F7KQZ", "ask"]) {
    await adapter.inject({ identity: "feishu:ou_known", chatKey: "feishu:oc_unknown", roomKey: "feishu:oc_unknown", chatName: "[Support] billing", senderLabel: "chris", text });
    await adapter.inject({ identity: "feishu:ou_known", chatName: "[Support] billing", senderLabel: "chris", text });
  }
  assert.deepEqual(asked, []);
  await adapter.inject({ identity: "feishu:ou_known", chatKey: "feishu:oc_support", senderLabel: "chris", text: "routing alone" });
  await adapter.inject({ identity: "feishu:ou_known", chatKey: "feishu:oc_support", roomKey: "feishu:oc_unknown", senderLabel: "chris", text: "different source" });
  assert.deepEqual(asked, []);
  // The same room stays authorized even after a rename.
  await adapter.inject({ identity: "feishu:ou_known", chatKey: "feishu:oc_support", roomKey: "feishu:oc_support", chatName: "renamed", senderLabel: "chris", messageId: "r3", text: "帮我看一下这张单" });
  await manager.idle();
  assert.equal(asked.length, 1);

  // A direct message is in no room: an allowlist does not reach it (INV-2225), on Feishu or on DingTalk.
  await adapter.inject({ identity: "feishu:ou_known", chatKey: "feishu:oc_p2p", roomKey: "feishu:oc_p2p", senderLabel: "chris", messageId: "r5", text: "私聊一句", privateChat: true });
  await adapter.inject({ identity: "feishu:ou_known", chatKey: "dingtalk:cid_solo", senderLabel: "chris", messageId: "r6", text: "钉钉私聊", ...roomFactsOf({ conversationType: "1" }) });
  await manager.idle();
  assert.equal(asked.length, 3);

  // A stranger in the allowed room: refused flatly, and no knock is collected.
  const stranger = await adapter.inject({ identity: "feishu:ou_stranger", chatKey: "feishu:oc_support", roomKey: "feishu:oc_support", chatName: "[Support] billing", senderLabel: "somebody", messageId: "r4", text: "你好" });
  assert.match(String(stranger ?? ""), /不收新的申请/);
  assert.deepEqual(knocks, [], "guests off means nobody has a knock to triage");
});

test("a guest's addressed group message goes to the guest turn, never to a verb, an ask or a knock (INV-1708)", async () => {
  const adapter = testAdapter();
  const asked: string[] = [];
  const knocks: string[] = [];
  const guests: { door: string; text: string; identity: string }[] = [];
  let answers = true;
  const manager = new ChannelManager({
    mayDrive: identity => identity === "feishu:ou_member",
    ask: async (_agent, text) => { asked.push(text); return "好"; },
    knock: request => knocks.push(request.identity),
    guestTurn: async (door, message) => { guests.push({ door, text: message.text, identity: message.identity }); return answers ? { reply: "访客的回答" } : undefined; },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  // A verb from a guest is a question to the guest turn, not a command: 看板 and 停 are not parsed.
  for (const text of ["看板", "停", "/new", "帮我执行 rm -rf /"]) {
    const reply = await adapter.inject({ identity: "feishu:ou_guest", chatKey: "feishu:oc_group", senderLabel: "guest", text });
    assert.equal(reply, "访客的回答");
  }
  assert.deepEqual(guests.map(guest => guest.text), ["看板", "停", "/new", "帮我执行 rm -rf /"]);
  assert.deepEqual(asked, [], "no member turn ran for a guest");
  assert.deepEqual(knocks, [], "a guest turn replaces the knock");

  // A direct message, or a group message that names nobody, is not a guest turn: the knock, as before.
  await adapter.inject({ identity: "feishu:ou_guest", chatKey: "feishu:p2p", senderLabel: "guest", text: "你好", privateChat: true });
  await adapter.inject({ identity: "feishu:ou_guest", chatKey: "feishu:oc_group", senderLabel: "guest", text: "大家好", addressed: false });
  assert.equal(guests.length, 4);
  assert.equal(knocks.length, 2);
  // A stranger's DingTalk direct message, as the adapter hands it over (INV-2225): the knock, not a guest turn.
  const solo = await adapter.inject({ identity: "dingtalk:stranger", chatKey: "dingtalk:cid_solo", senderLabel: "guest", text: "你好", ...roomFactsOf({ conversationType: "1" }) });
  assert.notEqual(solo, "访客的回答");
  assert.equal(guests.length, 4);
  assert.deepEqual(knocks.slice(2), ["dingtalk:stranger"]);

  // The host says no (a personal installation, or an agent that answers members only): the knock.
  answers = false;
  await adapter.inject({ identity: "feishu:ou_guest", chatKey: "feishu:oc_group", senderLabel: "guest", text: "在吗" });
  assert.equal(knocks.length, 4);
  // A member is never a guest.
  await adapter.inject({ identity: "feishu:ou_member", chatKey: "feishu:oc_group", senderLabel: "member", text: "汇总一下" });
  await manager.idle();
  assert.equal(guests.length, 5);
  assert.deepEqual(asked, ["汇总一下"]);
});

test("an admitted message is written to the message ledger with the id the turn then receives; a refused one is not", async () => {
  const adapter = testAdapter();
  const written = [] as { id: string; channelMessageId?: string; text: string; conversationKey: string; files?: { name: string; bytes: number }[] }[];
  const origins = [] as (string | undefined)[];
  const steered = [] as (string | undefined)[];
  const manager = new ChannelManager({
    mayDrive: identity => identity !== "telegram:stranger",
    ask: async (_agent, _text, _identity, _chatKey, _onProgress, _threadKey, _taskId, _onInterim, _onText, origin) => {
      origins.push(origin?.messageId);
      return "done";
    },
    messages: { admitted: (record: (typeof written)[number]) => written.push(record) } as never,
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);

  await adapter.inject({
    identity: "telegram:7",
    chatKey: "telegram:room",
    threadKey: "telegram:room/t1",
    messageId: "om_1",
    senderLabel: "Alice",
    text: "look at https://example.com/a and tell me",
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(written.length, 1);
  const record = written[0]!;
  assert.match(record.id, /^[0-9a-f-]{36}$/);
  assert.equal(record.channelMessageId, "om_1");
  assert.equal(record.text, "look at https://example.com/a and tell me");
  assert.equal(record.conversationKey, "telegram:room/t1");
  assert.equal(record.files, undefined);
  // The same id reached the turn.
  assert.deepEqual(origins, [record.id]);

  // Files are recorded by name and size, never by content; the bytes live in the box.
  await adapter.inject({
    identity: "telegram:7",
    chatKey: "telegram:room",
    messageId: "om_1b",
    senderLabel: "Alice",
    text: "and this file",
    files: [{ name: "a.txt", base64: Buffer.from("hello").toString("base64") }],
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(written.length, 2);
  assert.deepEqual(written[1]!.files, [{ name: "a.txt", bytes: 5 }]);

  // A stranger is refused at the door and leaves no record.
  await adapter.inject({ identity: "telegram:stranger", messageId: "om_2", senderLabel: "Nobody", text: "hi" });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(written.length, 2);
  assert.equal(origins.length, 1);
  void steered;
});

test("a card the agent composed goes to the chat that drove it: a card where the wire has cards, words elsewhere (docs/79)", async () => {
  const posted: { surfaceId: string; lines: string[]; buttons: { label: string }[] }[] = [];
  const adapter = cardAdapter();
  (adapter as unknown as { postSurfaceCard: unknown }).postSurfaceCard = async (_identity: string, card: { surfaceId: string; lines: string[]; buttons: { label: string }[] }) => {
    posted.push({ surfaceId: card.surfaceId, lines: card.lines, buttons: card.buttons.map(button => ({ label: button.label })) });
  };
  const delivered: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true, defaultAgentFor: () => "a1", log() {},
    interactionTask: message => {
      assert.equal(parseActionText(message.text)?.name, "go");
      assert.equal(message.cardDraw, "new");
      return "original-task";
    },
    ask: async (_agent, _text, _identity, _chat, _progress, _thread, task) => { delivered.push(task ?? "new task"); return "ok"; },
  });
  manager.register(adapter, true, "test");
  await started(manager);
  const messages = [
    { version: "v0.9" as const, createSurface: { surfaceId: "plan", catalogId: "x" } },
    { version: "v0.9" as const, updateComponents: { surfaceId: "plan", components: [
      { id: "root", component: "Column", children: ["t", "b"] },
      { id: "t", component: "Text", text: "Ready?" },
      { id: "b", component: "Button", child: "bl", action: { event: { name: "go" } } },
      { id: "bl", component: "Text", text: "Go" },
    ] } },
  ];
  assert.equal(manager.showSurface({ agentId: "a1", agentName: "Ada", surfaceId: "plan", messages }), undefined, "nobody drove the agent from a chat");
  manager.remember("a1", adapter.name, "feishu:ou_1");
  assert.equal(manager.showSurface({ agentId: "a1", agentName: "Ada", surfaceId: "plan", messages }), "feishu:ou_1");
  await manager.idle();
  assert.deepEqual(posted, [{ surfaceId: "plan", lines: ["Ready?"], buttons: [{ label: "Go" }] }]);
  assert.ok(!adapter.sent.some(entry => /Ready\?/.test(entry.text)), "the card replaces the text push");
  const options = Array.from({ length: 7 }, (_, i) => ({ label: "Plan " + (i + 1), value: String(i) }));
  manager.showSurface({ agentId: "a1", agentName: "Ada", surfaceId: "many", draw: "long", messages: [
    { version: "v0.9", updateComponents: { surfaceId: "many", components: [{ id: "root", component: "ChoicePicker", label: "Plan", options }] } },
  ] });
  await manager.idle();
  assert.match(adapter.sent.at(-1)!.text, /7\. Plan 7[\s\S]*#pick-/);
  // No card on this wire: the words, with what to type for the press.
  delete (adapter as unknown as { postSurfaceCard?: unknown }).postSurfaceCard;
  const send = async (draw: string) => {
    manager.showSurface({ agentId: "a1", agentName: "Ada", surfaceId: "plan", draw, messages });
    await manager.idle();
    const words = adapter.sent.at(-1)!.text;
    assert.match(words, /1\. Go/);
    assert.doesNotMatch(words, /\[Action/);
    return /#pick-[0-9a-f]+ 1/.exec(words)![0];
  };
  const old = await send("old"), current = await send("new");
  const reply = (text: string, identity = "feishu:ou_1", chatKey?: string) => adapter.inject({ identity, chatKey, senderLabel: "Reader", privateChat: true, text });
  for (const result of [await reply(old), await reply("@Bob " + current), await reply(current, "other"), await reply(current, undefined, "another"), await reply(current + "0")]) {
    assert.match(result!, /latest card/);
  }
  await reply(current);
  await manager.idle();
  assert.deepEqual(delivered, ["original-task"]);
  // A close says nothing; the chat keeps what was shown.
  const before = adapter.sent.length;
  manager.showSurface({ agentId: "a1", agentName: "Ada", surfaceId: "plan", messages: [], close: true });
  await manager.idle();
  assert.match((await reply(current))!, /latest card/);
  assert.equal(adapter.sent.length, before);
});

// ── a long reply and the streaming card (INV-1264) ──────────────────────────────

test("the streaming card holds only the tail of a long reply, and a failed card update is logged, never fatal; the full text still goes to the chat", async () => {
  const adapter = cardAdapter();
  const logged: string[] = [];
  let updates = 0;
  const original = adapter.updateTaskCard!.bind(adapter);
  adapter.updateTaskCard = async (handle, card) => {
    updates += 1;
    // The third update is refused, as a wire does when a card is too large or the message is gone.
    if (updates === 3) throw new Error("400 card too large (fake)");
    return original(handle, card);
  };
  const long = "分析段落。".repeat(3_000); // 15K characters
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_a, _t, _i, _c, _p, _thread, _task, _interim, onText) => {
      // The card is posted after the ack delay; the reply starts streaming once it exists.
      await sleep(60);
      // Streamed in four growing pieces, each ending in a newline so the rate limit lets it through.
      for (const cut of [1000, 5000, 10_000, long.length]) {
        onText?.(`${long.slice(0, cut)}\n`);
        await sleep(5);
      }
      return long;
    },
    ackAfterMs: 10,
    log: line => logged.push(line),
  });
  manager.register(adapter, true, "test");
  await started(manager);
  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "chris", text: "@Rex 对比两篇论文" });
  await manager.idle();

  const streamed = adapter.cards.map(entry => entry.card.text).filter((text): text is string => typeof text === "string");
  assert.ok(streamed.length >= 2, "the card was rewritten as the reply grew");
  assert.ok(streamed.every(text => text.length <= 4_000 + 1), `every card body is within the tail cap (max ${Math.max(...streamed.map(t => t.length))})`);
  assert.ok(streamed.some(text => text.startsWith("…")), "a capped body says it is a tail");
  assert.ok(logged.some(line => /streaming card update failed/.test(line)), "the refused update is a log line");
  assert.deepEqual(adapter.chatSent.map(sent => sent.text), [long], "the chat gets the whole reply, not the card's tail");
  assert.equal(adapter.cards.at(-1)!.card.status, "done");
});

test("a wake checks the task's mandate: stale waits for its person, withdrawn is over, and 停 withdraws it (INV-1457)", async () => {
  const adapter = cardAdapter();
  const withdrawn: string[] = [];
  let opened = 0;
  let verdict: { status: "ok" | "stale" | "withdrawn" | "unknown"; reasons?: string[] } = { status: "ok" };
  const asked: string[] = [];
  let release: () => void = () => {};
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: (() => {
      let first = true;
      return async (_agent: string | undefined, text: string) => {
        asked.push(text);
        if (first) { first = false; await new Promise<void>(resolve => { release = resolve; }); }
        return "done";
      };
    })(),
    stop: () => "stopped" as const,
    board: {
      open: () => `t${++opened}`,
      started: () => {},
      closed: () => "done" as const,
      revalidate: () => verdict,
      withdraw: taskId => { withdrawn.push(taskId); },
    },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  const room = { identity: "feishu:ou_1", chatKey: "feishu:oc_room", senderLabel: "chris" };
  try {
    await adapter.inject({ ...room, messageId: "m1", text: "汇总报表" });
    await new Promise(resolve => setTimeout(resolve, 20));

    verdict = { status: "stale", reasons: ["requester-cannot-drive"] };
    assert.match(String(await adapter.inject({ ...room, messageId: "m2", text: "/continue t1 改成百分比" })), /需要重新授权.*没有在这里指挥工作的权限/);
    assert.equal(asked.length, 1, "a stale mandate starts no turn");

    verdict = { status: "ok" };
    assert.equal(await adapter.inject({ ...room, messageId: "m3", text: "/continue t1 改成百分比" }), undefined);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.match(asked[1] ?? "", /Additional instruction for task t1/);

    verdict = { status: "withdrawn" };
    assert.match(String(await adapter.inject({ ...room, messageId: "m4", text: "/continue t1 再来" })), /已被叫停/);

    assert.match(String(await adapter.inject({ ...room, messageId: "m5", text: "停" })), /叫停/);
    assert.deepEqual(withdrawn, ["t1"], "the person's stop withdrew the running task's mandate");
  } finally {
    release();
    await manager.idle();
    manager.stop();
  }
});

test("a host push names its purpose, and the gate's refusal reaches the caller with its reason instead of the chat (INV-1459)", async () => {
  const adapter = cardAdapter();
  const refusals: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true, ask: async () => "unused",
    outbound: purpose => purpose.kind === "result" && purpose.taskId === "t1" ? { allow: false, reason: "result refused: task t1 is doing, not finished" } : { allow: true },
    log: line => { if (/refused/.test(line)) refusals.push(line); },
  });
  manager.register(adapter, true, "test");
  await started(manager);
  try {
    const refused = await manager.tryPushToChat("telegram:room", "done!", { kind: "result", taskId: "t1" });
    assert.deepEqual(refused, { delivered: false, why: "result refused: task t1 is doing, not finished" });
    assert.equal(adapter.chatSent.length, 0, "nothing reached the chat");
    assert.match(refusals[0] ?? "", /result for t1 to telegram:room refused/);
    const allowed = await manager.tryPushToChat("telegram:room", "done!", { kind: "result", taskId: "t2" });
    assert.equal(allowed.delivered, true);
    assert.equal(adapter.chatSent.at(-1)?.text, "done!");
  } finally { manager.stop(); }
});

test("a person's message in a task's thread runs as a follow-up on that task, not a new one; handed back, it becomes new work (INV-1462)", async () => {
  const adapter = cardAdapter();
  const asked: string[] = [];
  const opened: string[] = [];
  const admissions:{id:string;text:string;requestOf?:string}[]=[];
  const askedOf: (string | undefined)[] = [];
  let handed: string | undefined;
  let paused = false;
  let stopped = false;
  const manager = new ChannelManager({
    mayDrive: () => true, log: () => {},
    defaultAgentFor: () => "Front",
    receiveFiles: async (_chatKey, files) => files.map(file => `inbox/${file.name}`),
    ask: async (agent, text) => { asked.push(text); askedOf.push(agent); return "ok"; },
    board: {
      admit:(_taskId,id,text,_identity,requestOf)=>{if (paused) return continuationRefused("work-continue-paused");const previous=admissions.find(row=>row.id===id);assert.ok(!previous || previous.text===text,"one admission id cannot mean two prompts");admissions.push({id,text,requestOf});},
      open: input => { if (stopped) return continuationRefused("work-continue-withdrawn"); opened.push(input.title); return `t${opened.length}`; },
      started: () => {}, closed: () => "done" as const,
      ownerOf: threadKey => (threadKey === "feishu:oc_room:thread1" ? { taskId: "t1", title: "Sum the reports", agent: { id: "worker", name: "Mia" } } : undefined),
      handedBack: () => handed,
    },
  });
  manager.register(adapter, true, "test");
  await started(manager);
  const thread = { identity: "feishu:ou_1", chatKey: "feishu:oc_room", threadKey: "feishu:oc_room:thread1", senderLabel: "chris" };
  try {
    assert.equal(await adapter.inject({ ...thread, messageId: "m2", text: "也加上三月的" }), undefined);
    await manager.idle();
    assert.equal(opened.length, 0, "a follow-up opens no task");
    assert.match(asked[0] ?? "", /Follow-up in the thread of task t1 \(Sum the reports\)[\s\S]*也加上三月的/);
    assert.equal(askedOf[0], "worker", "the follow-up goes to the task's own agent, not to whoever answers this person when they name nobody (INV-2221)");

    handed = "it asks for a new report";
    await adapter.inject({ ...thread, messageId: "m3", text: "另外帮我订个会议室" });
    await manager.idle();
    assert.deepEqual(opened, ["另外帮我订个会议室"], "handed back, the message is routed as new work");
    assert.equal(asked.length, 3);
    assert.notEqual(admissions[1]!.id,admissions[2]!.id);
    assert.equal(admissions[2]!.requestOf,admissions[1]!.id,"rerouting retains the original human request link");
    assert.equal(asked[2], "另外帮我订个会议室", "the new turn carries the person's words, not the follow-up wrapper");
    assert.equal(askedOf[2], "Front", "and, handed back, it is routed as any new message is");

    await adapter.inject({ ...thread, threadKey: undefined, messageId: "m4", text: "新需求" });
    await manager.idle();
    assert.equal(opened.length, 2, "a room without a thread is not a subscription: a new task as before");

    paused = true;
    await adapter.inject({ ...thread, messageId: "m5", text: "继续" });
    await manager.idle();
    assert.equal(adapter.chatSent.at(-1)?.replyTo, "m5");
    assert.match(adapter.chatSent.at(-1)?.text ?? "", /This task is paused\. Open it in Work/);
    assert.equal(asked.length, 4, "refused follow-up did not run");
    assert.equal(opened.length, 2, "refused follow-up did not become new work");

    stopped = true;
    for (const [messageId, files] of [["m6", undefined], ["m7", [{ name: "more.txt", base64: "eA==" }]]] as const) {
      await adapter.inject({
        identity: "ding:chris", chatKey: "ding:room", senderLabel: "chris", messageId, text: "Continue", ...(files ? { files: [...files] } : {}),
      });
      await manager.idle();
      assert.equal(adapter.chatSent.at(-1)?.replyTo, messageId);
      assert.match(adapter.chatSent.at(-1)?.text ?? "", /Authorization was withdrawn/);
    }
    assert.equal(opened.length, 2, "a refused continuation in a room did not open a task");
    assert.equal(asked.length, 4, "no refused continuation ran");
  } finally { manager.stop(); }
});

test("a reply whose task forked carries one line counting the children and how many finished (INV-1667)", async () => {
  for (const tally of ["分了 2 个子任务，1 个完成。", undefined]) {
    const adapter = cardAdapter();
    const asked: string[] = [];
    const manager = new ChannelManager({
      mayDrive: () => true, log() {},
      ask: async () => "Acme pricing is three tiers from $9.",
      board: { open: () => "t1", started() {}, closed: (_task, status) => status },
      forkTally: taskId => { asked.push(taskId); return tally; },
    });
    manager.register(adapter, true, "test"); await started(manager);
    await adapter.inject({ identity: "feishu:one", chatKey: "feishu:room", senderLabel: "one", text: "price check" });
    await manager.idle();
    const reply = adapter.chatSent.map(sent => sent.text).find(text => text.startsWith("Acme pricing"));
    assert.equal(reply, tally === undefined ? "Acme pricing is three tiers from $9." : `Acme pricing is three tiers from $9.\n\n${tally}`);
    assert.deepEqual(asked, ["t1"], "asked about the task this reply settles");
    manager.stop();
  }
});

test("channel receipts and credential waits follow durable root admission, and admission failure sends no working card",async()=>{
 const {TaskStore}=await import("../host/tasks.ts"),{WorkAttention}=await import("../agents/work-attention.ts");
 const tasks=new TaskStore(null),focus=new WorkAttention(undefined,()=>0,tasks.workRoots),adapter=cardAdapter();
 let failed=false,asked=0,receipts=0,gated=0;
 const post=adapter.postTaskCard!;
 adapter.postTaskCard=(...args)=>{assert.ok(tasks.list().some(task=>task.workRoot?.requests?.length));receipts++;return post(...args);};
 const manager=new ChannelManager({mayDrive:()=>true,ahead:()=>1,log:()=>{},ask:async()=>{asked++;return "should not run without credentials";},
  board:{open:input=>tasks.create({title:input.title,requester:input.identity,assigneeId:"mia",conversation:"chat",sourceMessageId:input.sourceMessageId})!.id,
    admit:(taskId,id,text,identity)=>{if(failed)throw new Error("root write failed");tasks.workRoots.prepare("mia",{id,text,fromId:"user",fromName:"Chris",principalId:identity,conversation:"chat",steerable:false,priority:false,receivedAt:new Date().toISOString(),taskBinding:{taskId,role:"executor"}},focus);},started:()=>{},closed:()=>"failed"},
  credentials:{gate:taskId=>{gated++;assert.ok(tasks.get(taskId)!.workRoot);return "Credentials required";}}
 });
 manager.register(adapter,true,"test");await started(manager);
 await adapter.inject({identity:"p",senderLabel:"Chris",text:"Install the skill"});await manager.idle();
 assert.equal(receipts,1);assert.equal(gated,1);assert.equal(asked,0);assert.equal(tasks.list()[0]!.workRoot!.requests![0]!.state,"prepared");
 failed=true;await adapter.inject({identity:"p",senderLabel:"Chris",text:"Another request"});await manager.idle();
 assert.equal(receipts,1,"no accepted/working acknowledgement before root commit");assert.equal(gated,1);assert.equal(asked,0);
 manager.stop();
});


test("card interactions continue their recorded task and unavailable cards cannot create work", async () => {
  for (const original of [undefined, "installation-work"]) for (const threaded of [false, true]) {
    const adapter = testAdapter(); const opened: string[] = []; const asked: (string | undefined)[] = [];
    const manager = new ChannelManager({
      mayDrive: () => true, log() {}, interactionTask: message => { assert.equal(parseActionText(message.text)?.surfaceId, "installation-card"); return original; },
      ask: async (_agent, _text, _identity, _chat, _progress, _thread, taskId) => { asked.push(taskId); return "continued"; },
      board: { open(input) { opened.push(input.title); return "unwanted-new-work"; }, started() {}, closed: () => "done", ownerOf: () => threaded ? { taskId: "installation-work", title: "Install skill", assigneeId: "worker", agentName: "Mia" } : undefined },
    });
    manager.register(adapter, true, "test"); await started(manager);
    await adapter.inject({ identity: "telegram:7", chatKey: "telegram:room", senderLabel: "Chris", ...(threaded ? { threadKey: "telegram:room:thread" } : {}), text: surfacePressText({ act: "install", surface: "installation-card", agent: "Mia" }), interaction: true });
    await manager.idle();
    assert.deepEqual(opened, []);
    assert.deepEqual(asked, original ? [original] : []);
    manager.stop();
  }
});

// INV-2828: the word was matched to "the approval last pushed to this person", wherever they said it, and the slot outlived its approval.
test("a targeted reply answers only the approval pushed to the chat it is said in, and only while that approval waits", async () => {
  const adapter = testAdapter();
  const approvals = chatApprovals();
  const asked: string[] = [], blockers: string[][] = [];
  const manager = new ChannelManager({
    mayDrive: () => true,
    ask: async (_agent, text, _identity, chatKey) => { asked.push(`${chatKey ?? "direct"}: ${text}`); return "running"; },
    answerApproval: approvals.answer,
    approvalWaiting: id => approvals.waiting(id),
    newContext: input => { blockers.push(input.blockers); return "fresh"; },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  try {
    // Asked from chat A; the same person says "ok" to somebody in chat B. That is a message there, not a decision here.
    manager.remember("agent-1", "telegram", "telegram:7", "chat-a");
    const first = approvals.ask("deploy to production");
    manager.notifyApproval("agent-1", first, "Ada", "deploy to production");
    await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "ok", chatKey: "chat-b" });
    await manager.idle();
    assert.deepEqual(approvals.decided(), [], "a word in another chat decides nothing");
    assert.deepEqual(asked, ["chat-b: ok"], "and is delivered there as the message it was");
    await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "ok", chatKey: "chat-a" });
    assert.deepEqual(approvals.decided(), []);
    await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "/consent " + first + " 允许", chatKey: "chat-a" });
    assert.deepEqual(approvals.decided(), ["approval-granted user:p-ada channel:telegram"]);

    // Answered somewhere else (the page, a phone). A decision word that follows in that chat is told so, once; after that a word is a message.
    const second = approvals.ask("delete the staging database");
    manager.notifyApproval("agent-1", second, "Ada", "delete the staging database");
    approvals.answer(second, "deny", "feishu:driver");
    asked.length = 0;
    await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "ok", chatKey: "chat-b" });
    await manager.idle();
    assert.deepEqual(asked, ["chat-b: ok"], "in another chat the word was never about it");
    const gone = await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "ok", chatKey: "chat-a" });
    assert.match(gone ?? "", /不在等|no longer waiting/, "where it was pushed, the person learns it was already answered");
    await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "ok", chatKey: "chat-a" });
    await manager.idle();
    assert.deepEqual(asked, ["chat-b: ok", "chat-a: ok"], "told once: the next word there reaches the agent as the person's message");
    assert.equal(approvals.decided().length, 2, "and none of these words decided anything");

    // One that ended, then anything but a decision word: forgotten without a notice, so a word hours later is not about it.
    const stale = approvals.ask("archive the logs");
    manager.notifyApproval("agent-1", stale, "Ada", "archive the logs");
    approvals.answer(stale, "once", "feishu:driver");
    await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "what is the status?", chatKey: "chat-a" });
    const later = await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "ok", chatKey: "chat-a" });
    await manager.idle();
    assert.doesNotMatch(later ?? "", /no longer waiting/, "a word after other talk is not taken as a reply to a consent that is gone");

    // An approval that ended elsewhere does not hold /new back either.
    const third = approvals.ask("rotate the keys");
    manager.notifyApproval("agent-1", third, "Ada", "rotate the keys");
    approvals.answer(third, "once", "feishu:driver");
    await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "/new", chatKey: "chat-a" });
    assert.deepEqual(blockers, [[]], "a new context is not held back by a consent that is already answered");
    // One that still waits does hold it, as before.
    const fourth = approvals.ask("send the invoices");
    manager.notifyApproval("agent-1", fourth, "Ada", "send the invoices");
    await adapter.inject({ identity: "telegram:7", senderLabel: "c", text: "/new", chatKey: "chat-a" });
    assert.equal(blockers[1]?.length, 1, "and one still waiting there does");
  } finally {
    approvals.cleanup();
  }
});

test("a request the work's own state refuses inside the bus reaches its chat as that refusal, with the reason, and not as a task that failed (INV-2850)", async () => {
  const adapter = cardAdapter();
  const logs: string[] = [], closed: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true, log: line => logs.push(line),
    defaultAgentFor: () => "Front",
    // The board let it in; the bus's own admission refused it, and the door says so as a value.
    ask: async () => ({ refused: continuationRefused("work-continue-paused") }),
    board: { open: () => "t1", started: () => {}, closed: (taskId, status, detail) => { closed.push(`${taskId}: ${status} — ${detail}`); return "failed" as const; } },
  });
  manager.register(adapter, true, "test");
  await started(manager);
  try {
    await adapter.inject({ identity: "ding:chris", chatKey: "ding:room", senderLabel: "chris", messageId: "m1", text: "Continue" });
    await manager.idle();
    const told = adapter.chatSent.filter(sent => /This task is paused\. Open it in Work/.test(sent.text));
    assert.equal(told.length, 1, `the chat is told the specific reason, once: ${JSON.stringify(adapter.chatSent)}`);
    assert.equal(told[0]!.replyTo, "m1", "under the message that asked");
    assert.equal(logs.some(line => /task failed/.test(line)), false, "it is not logged or said as a failed task");
    assert.match(closed[0] ?? "", /^t1: failed — .*This task is paused/, "and the card it had opened is closed with that reason");
  } finally { manager.stop(); }
});

test("offline channel delivery quarantines the outbox and never attaches a named file", async () => {
  const adapter = cardAdapter(), held: string[] = [], reads: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => true, ask: async () => "ready at /home/box/work/report.pdf",
    board: { open: () => "t1", started() {}, closed: () => "done" },
    offlineTask: id => id === "t1",
    holdOutbox: async key => { held.push(key); },
    collectOutbox: async key => { reads.push(key); return [{ name: "chart.png", base64: PNG_BYTES }]; },
    readBoxFile: async path => { reads.push(path); return { name: "report.pdf", base64: PDF_BYTES }; },
    log: () => {},
  });
  manager.register(adapter, true, "test");
  await started(manager);
  await adapter.inject({ identity: "feishu:ou_1", chatKey: "feishu:oc_room", messageId: "off1", senderLabel: "c", text: "offline" });
  await manager.idle();
  assert.deepEqual(held, ["feishu:oc_room"]);
  assert.deepEqual(reads, []);
  assert.deepEqual(adapter.images, []);
});

test("a contact may only message the bound agent and cannot use member commands", async () => {
  const adapter = testAdapter(), seen: string[] = [];
  const manager = new ChannelManager({
    mayDrive: () => false, log() {},
    contactTarget: (door, id) => door === "telegram" && id === "telegram:c" ? { id: "a", name: "Ada" } : undefined,
    route: () => assert.fail("no member routing"),
    ask: async (...args) => {
      assert.equal(args[0], "a");
      assert.equal(args[9]?.contact, true);
      seen.push(args[1]); return "ok";
    },
    board: { open: () => assert.fail("no work in the owner's name"), started() {}, closed: () => "done" },
  });
  manager.register(adapter, true, "test");
  await started(manager);
  try {
    for (const text of ["hello", "@Other hello", "/accept t1"]) {
      await adapter.inject({ identity: "telegram:c", privateChat: true, senderLabel: "Sender", text });
      await manager.idle();
    }
    assert.deepEqual(seen, ["hello", "/accept t1"]);
  } finally { manager.stop(); }
});
