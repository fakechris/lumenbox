/**
 * What a chat was shown for an approval or a question, and what becomes of it when the wait ends (INV-2931).
 *
 * Driven through the channel manager, a real gate and the gate's one settlement, with the door scripted: the claim is
 * that every ending reaches the card that is already in the chat, whichever door answered and whatever the door can do.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Unallowed } from "../host/approval-ending.ts";
import { Notifier } from "../host/notifier.ts";
import { PersonWaits, type WaitEnding } from "../host/person-waits.ts";
import { PolicyGate } from "../host/policy.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { answerFromChat } from "../web/approval-answer.ts";
import { ChannelManager, type ChannelAdapter, type InboundMessage } from "./manager.ts";
import { CONSENT_GONE } from "./strings.ts";
import { endingMark, type EndedWaitCard, type SentWaitCard } from "./wait-cards.ts";

useTempDirCleanup();

const tick = () => new Promise(resolve => setImmediate(resolve));

interface Door extends ChannelAdapter {
  inject(message: InboundMessage): Promise<string | undefined>;
  press(approvalId: string, reply: "once" | "always" | "deny", identity: string): Promise<string | undefined>;
  /** Plain lines sent, to a person or a chat. */
  said: { to: string; text: string }[];
  /** Cards posted, by the handle the door gave. */
  posted: { handle: string; kind: "approval" | "question" }[];
  /** Redraws asked of the door. */
  redrawn: { handle: string; ended: EndedWaitCard }[];
}

/** A door as the manager sees one. `cards`: it has buttons and returns a handle. `edits`: it can rewrite a card it sent. */
function door(can: { cards: boolean; edits: boolean; refusesEdit?: string }): Door {
  let handler: ((message: InboundMessage) => Promise<string | undefined>) | undefined;
  let pressed: ((press: { approvalId: string; reply: "once" | "always" | "session" | "deny"; identity: string }) => Promise<string | undefined>) | undefined;
  const said: Door["said"] = [], posted: Door["posted"] = [], redrawn: Door["redrawn"] = [];
  const post = (kind: "approval" | "question") => {
    const handle = `om_${posted.length + 1}`;
    posted.push({ handle, kind });
    return Promise.resolve(handle);
  };
  const adapter: Door = {
    name: "feishu", said, posted, redrawn,
    start(onMessage) { handler = onMessage; return Promise.resolve(); },
    stop() {},
    send(identity, text) { said.push({ to: identity, text }); return Promise.resolve(undefined); },
    sendToChat(chatKey, text) { said.push({ to: chatKey, text }); return Promise.resolve(); },
    inject(message) { return handler!(message); },
    press(approvalId, reply, identity) { return pressed!({ approvalId, reply, identity }); },
    onApprovalAction(handle) { pressed = handle; },
  };
  if (can.cards) {
    adapter.postApprovalCard = () => post("approval");
    adapter.postQuestionCard = () => post("question");
  }
  if (can.edits) {
    adapter.endWaitCard = (handle, ended) => {
      if (can.refusesEdit !== undefined) return Promise.reject(new Error(can.refusesEdit));
      redrawn.push({ handle, ended });
      return Promise.resolve();
    };
  }
  return adapter;
}

/** A host: the gate, a manager following its settlements, one door, and one approval pushed to the driver's chat. */
async function host(can: Parameters<typeof door>[0], ledgerPath: string | null = null) {
  const gate = new PolicyGate({
    path: join(tempDir("agentbox-wait-cards-"), "policy.jsonl"),
    limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["bash"], approvalRequiredCommands: [] },
    spentSince: () => 0,
  });
  const logged: string[] = [];
  const questions = new Notifier<{ question: { id: string }; ending: WaitEnding }>(() => {});
  const answers = {
    policy: gate, parked: () => false, broadcast: () => {}, deliverSystem: () => {},
    personOf: (identity: string) => (identity === "feishu:driver" ? { id: "p-ada" } : undefined), mayAnswer: () => true, mayDrive: () => true,
  };
  const manage = (adapter: Door) => {
    const manager = new ChannelManager({
      mayDrive: () => true, ask: async () => "x", log: line => logged.push(line),
      answerApproval: (approvalId, reply, identity) => answerFromChat(answers, { approvalId, reply, identity }),
      approvalWaiting: id => gate.pending().some(item => item.id === id),
      sentWaitCards: new PersonWaits<SentWaitCard>(ledgerPath, line => logged.push(line)),
      personName: id => (id === "p-ada" ? "Ada Lovelace" : undefined),
    });
    manager.waitCards.follow(gate.settlements, questions);
    manager.register(adapter, true, "test");
    manager.start();
    return manager;
  };
  const adapter = door(can);
  const manager = manage(adapter);
  await tick();
  const ask = async (command: string, on: ChannelManager = manager, direct?: "room" | "identity"): Promise<string> => {
    const decision = gate.check({ kind: "tool", agentId: "agent-1", agentName: "Bob", tool: "bash", input: { command } });
    const id = (!decision.allow && decision.approval?.id) as string;
    on.remember("agent-1", "feishu", "feishu:driver", "feishu:oc_room");
    on.notifyApproval("agent-1", id, "Bob", command, undefined, undefined,
      direct === undefined ? undefined : { adapterName: "feishu", identity: "feishu:driver", chatKey: direct === "room" ? "feishu:oc_direct" : "feishu:driver", known: true });
    await tick();
    return id;
  };
  return { gate, manager, adapter, logged, questions, ask, manage };
}

test("owner-directed approval keeps the direct door's buttons or its identity-only reply path", async () => {
  const cards = await host({ cards: true, edits: true });
  await cards.ask("check the list", cards.manager, "room");
  assert.deepEqual(cards.adapter.posted, [{ handle: "om_1", kind: "approval" }]);
  const plain = await host({ cards: false, edits: false });
  delete plain.adapter.sendToChat;
  const id = await plain.ask("check the list", plain.manager, "identity");
  assert.equal(plain.adapter.said[0]?.to, "feishu:driver");
  assert.ok(plain.adapter.said[0]?.text.includes("/consent " + id));
  await plain.adapter.inject({ identity: "feishu:driver", privateChat: true, senderLabel: "Ada", text: "/consent " + id + " deny" });
  assert.equal(plain.gate.pending().some(wait => wait.id === id), false);
});

const ELSEWHERE: [string, (gate: PolicyGate, id: string) => boolean, EndedWaitCard["how"], RegExp][] = [
  ["allowed in the app", (gate, id) => gate.grant(id, "user:p-ada"), "allowed", /^已允许 · Ada Lovelace · 在应用里$/],
  ["refused in the app", (gate, id) => gate.deny(id, "user:p-ada"), "refused", /^已拒绝 · Ada Lovelace · 在应用里$/],
  ["expired", (gate, id) => gate.end(id, { how: "expired", by: "host" }), "expired", /^已过期.*没有人拒绝/],
  ["withdrawn: the turn was stopped", (gate, id) => gate.end(id, { how: "withdrawn", why: "turn-stopped", by: "host" }), "withdrawn", /^已撤回.*停止/],
  ["withdrawn: the work was cancelled", (gate, id) => gate.end(id, { how: "withdrawn", why: "work-cancelled", by: "user:p-ada" }), "withdrawn", /^已撤回.*取消/],
  ["withdrawn: the agent was removed", (gate, id) => gate.end(id, { how: "withdrawn", why: "agent-removed", by: "host" }), "withdrawn", /^已撤回.*移除/],
];

for (const [name, end, how, mark] of ELSEWHERE) {
  test(`a card a door can rewrite is redrawn as ended when its approval is ${name}`, async () => {
    const { gate, adapter, ask } = await host({ cards: true, edits: true });
    const id = await ask("rm -rf build");
    assert.deepEqual(adapter.posted, [{ handle: "om_1", kind: "approval" }]);
    assert.equal(end(gate, id), true);
    await tick();
    assert.equal(adapter.redrawn.length, 1, "one redraw, of the card that was sent");
    const [{ handle, ended }] = adapter.redrawn as [Door["redrawn"][number]];
    assert.equal(handle, "om_1");
    assert.equal(ended.how, how);
    assert.match(ended.mark, mark);
    assert.equal(ended.kind === "approval" && ended.card.description, "rm -rf build", "the request as it was asked");
    if (how !== "refused") assert.doesNotMatch(ended.mark, /已拒绝|Refused/, "only a refusal is called one");
    assert.deepEqual(adapter.said, [], "the mark is on the card, not in a second message");
    // The buttons that were live answer plainly, and decide nothing.
    assert.equal(await adapter.press(id, "once", "feishu:driver"), CONSENT_GONE);
  });

  test(`a door without edits only echoes human decisions when the approval was ${name}`, async () => {
    const { gate, adapter, ask } = await host({ cards: true, edits: false });
    const id = await ask("rm -rf build");
    end(gate, id);
    await tick();
    if (how === "expired" || how === "withdrawn") {
      assert.deepEqual(adapter.said, []);
      assert.equal(await adapter.press(id, "once", "feishu:driver"), CONSENT_GONE);
      return;
    }
    assert.equal(adapter.said.length, 1, "one line, once");
    assert.equal(adapter.said[0]!.to, "feishu:oc_room", "in the chat the card went to");
    assert.match(adapter.said[0]!.text, /rm -rf build/);
    assert.match(adapter.said[0]!.text, new RegExp(mark.source.replace(/^\^|\$$/g, "")));
    if (how !== "refused") assert.doesNotMatch(adapter.said[0]!.text, /已拒绝|Refused/);
  });
}

test("a press in the chat redraws the card too, saying it was answered there", async () => {
  const { adapter, ask } = await host({ cards: true, edits: true });
  const id = await ask("npm publish");
  assert.match((await adapter.press(id, "deny", "feishu:driver")) ?? "", /已拒绝/);
  await tick();
  assert.equal(adapter.redrawn.length, 1);
  assert.equal(adapter.redrawn[0]!.ended.mark, "已拒绝 · Ada Lovelace · 在这个聊天里");
});

test("answered in the chat by a door that cannot rewrite: the reply said it, so no second line follows", async () => {
  const { adapter, ask, gate } = await host({ cards: false, edits: false });
  const id = await ask("npm publish");
  assert.equal(adapter.said.length, 1, "the request went out as words");
  const reply = await adapter.inject({ identity: "feishu:driver", chatKey: "feishu:oc_room", senderLabel: "Ada", text: "/consent " + id + " 允许" });
  assert.match(reply ?? "", /已允许/);
  await tick();
  assert.equal(gate.pending().some(item => item.id === id), false);
  assert.equal(adapter.said.length, 1, "nothing after the reply");
});

test("text-only channels receive no follow-up for expiry or withdrawal, but still hear a person's decision", async () => {
  const { adapter, ask, gate } = await host({ cards: false, edits: false });
  for (let i = 0; i < 8; ++i) {
    const id = await ask("step " + i);
    gate.end(id, i % 2 ? { how: "expired", by: "host" } : { how: "withdrawn", why: "work-cancelled", by: "host" });
    assert.equal(gate.grant(id, "user:p-ada"), false);
  }
  await tick();
  assert.equal(adapter.said.length, 8);
  const live = await ask("npm publish");
  gate.grant(live, "user:p-ada");
  await tick();
  assert.equal(adapter.said.length, 10);
  assert.match(adapter.said[9]!.text, /npm publish/);
});

test("a redraw the vendor refuses is logged, changes nothing about the ending, and the old card answers plainly", async () => {
  const { adapter, ask, gate, logged } = await host({ cards: true, edits: true, refusesEdit: "230031 message too old to update" });
  const id = await ask("rm -rf build");
  assert.equal(gate.grant(id, "user:p-ada"), true, "the settlement stands");
  await tick();
  assert.equal(gate.settlements.endingOf(id)?.how, "allowed");
  assert.ok(logged.some(line => line.includes(id) && /could not be redrawn/.test(line) && line.includes("230031")), `the refusal is in the log: ${logged.join(" | ")}`);
  assert.deepEqual(adapter.said, [], "no second message is made up for it");
  assert.equal(await adapter.press(id, "once", "feishu:driver"), CONSENT_GONE);
});

test("an approval that ends after a restart still finds its card, from the ledger on disk", async () => {
  const path = join(tempDir("agentbox-wait-cards-ledger-"), "chat-wait-cards.jsonl");
  const first = await host({ cards: true, edits: true }, path);
  const id = await first.ask("rm -rf build");
  first.manager.stop();

  // A new process: a new manager and a new door object over the same ledger; the gate still has the approval.
  const again = door({ cards: true, edits: true });
  first.manage(again);
  await tick();
  assert.equal(again.redrawn.length, 0, "still waiting: nothing to redraw at start");
  first.gate.end(id, { how: "expired", by: "host" });
  await tick();
  assert.equal(again.redrawn.length, 1);
  assert.equal(again.redrawn[0]!.handle, "om_1", "the handle the first process was given");
  assert.match(again.redrawn[0]!.ended.mark, /已过期/);

  // And a third start finds nothing left to do for it.
  const third = door({ cards: true, edits: true });
  first.manage(third);
  await tick();
  assert.deepEqual(third.redrawn, []);
});

test("a refused button press leaves the original targeted answer usable", async () => {
  const { adapter, ask, gate, manager } = await host({ cards: true, edits: true });
  const id = await ask("check the list");
  assert.equal(await adapter.press(id, "always", "feishu:unlinked"), CONSENT_GONE);
  assert.equal(gate.pending()[0]?.id, id);
  const reply = await adapter.inject({ identity: "feishu:driver", chatKey: "feishu:oc_room", senderLabel: "Ada", text: "/consent " + id + " 允许" });
  assert.match(reply ?? "", /已允许/);
  assert.equal(gate.pending().length, 0);
  manager.stop();
});

test("an explicit consent reply reaches only the card's recipient and original chat, even across restart", async () => {
  const path = join(tempDir("agentbox-wait-card-reply-"), "chat-wait-cards.jsonl");
  const first = await host({ cards: true, edits: true }, path);
  const older = await first.ask("check the list");
  const newer = await first.ask("read the report");
  for (const text of ["好", "yes", "always", "拒绝"]) {
    const line = await first.adapter.inject({ identity: "feishu:driver", chatKey: "feishu:oc_room", senderLabel: "Ada", text });
    assert.match(line ?? "", /consent/);
    assert.ok(first.gate.pending().some(item => item.id === older));
    assert.ok(first.gate.pending().some(item => item.id === newer));
  }
  const olderReply = { identity: "feishu:driver", chatKey: "feishu:oc_room", senderLabel: "Ada", text: `/consent ${older} 拒绝` };
  // Somebody else is told the truth, that it waits for another person, not that it ended (INV-2977).
  assert.match(await first.adapter.inject({ ...olderReply, identity: "feishu:someone-else" }) ?? "", /只能由\s*收到这张卡的人\s*回答/);
  assert.equal(await first.adapter.inject({ ...olderReply, chatKey: "feishu:other_room" }), CONSENT_GONE);
  assert.match(await first.adapter.inject(olderReply) ?? "", /已拒绝/);
  assert.deepEqual(first.gate.pending().map(wait => wait.id), [newer]);
  first.manager.stop();

  const restarted = door({ cards: true, edits: true });
  const manager = first.manage(restarted);
  await tick();
  assert.equal(await restarted.inject(olderReply), CONSENT_GONE, "an ended ID must not fall through to the remaining wait");
  assert.equal(await restarted.inject({ ...olderReply, identity: "feishu:someone-else" }), CONSENT_GONE, "one that ended has ended, whoever asks");
  assert.match(await restarted.inject({ ...olderReply, text: `/consent ${newer} 允许` }) ?? "", /已允许/);
  assert.deepEqual(first.gate.pending(), []);
  manager.stop();
});

test("a wait that ended while the host was down is redrawn when its door connects, without guessing how", async () => {
  const path = join(tempDir("agentbox-wait-cards-ledger-"), "chat-wait-cards.jsonl");
  const first = await host({ cards: true, edits: true }, path);
  const id = await first.ask("rm -rf build");
  first.manager.stop();
  // Ended where no manager was listening: a second host over the same ledger whose gate has nothing waiting.
  const second = await host({ cards: true, edits: true }, path);
  await tick();
  assert.equal(second.adapter.redrawn.length, 1);
  assert.equal(second.adapter.redrawn[0]!.handle, "om_1");
  assert.equal(second.adapter.redrawn[0]!.ended.how, "gone");
  assert.equal(second.adapter.redrawn[0]!.ended.mark, "已结束,不再等待回复");
  assert.equal(id.length > 0, true);
});

test("an approval that ends before the door has answered the post is redrawn once the handle is known", async () => {
  const { gate, adapter, manager } = await host({ cards: true, edits: true });
  let deliver!: (handle: string) => void;
  adapter.postApprovalCard = () => new Promise<string>(resolve => { deliver = resolve; });
  const decision = gate.check({ kind: "tool", agentId: "agent-1", agentName: "Bob", tool: "bash", input: { command: "slow" } });
  const id = (!decision.allow && decision.approval?.id) as string;
  manager.remember("agent-1", "feishu", "feishu:driver", "feishu:oc_room");
  manager.notifyApproval("agent-1", id, "Bob", "slow");
  gate.deny(id, "user:p-ada");
  await tick();
  assert.equal(adapter.redrawn.length, 0);
  deliver("om_late");
  await tick();
  assert.equal(adapter.redrawn[0]?.handle, "om_late");
  assert.match(adapter.redrawn[0]!.ended.mark, /^已拒绝/);
});

test("an approval never pushed to a chat ends without the door hearing of it", async () => {
  const { gate, adapter } = await host({ cards: true, edits: true });
  const decision = gate.check({ kind: "tool", agentId: "agent-9", agentName: "Cy", tool: "bash", input: { command: "ls" } });
  gate.deny((!decision.allow && decision.approval?.id) as string, "user:p-ada");
  await tick();
  assert.deepEqual([adapter.posted, adapter.redrawn, adapter.said], [[], [], []]);
});

test("a question card is redrawn by the question's own ending: answered, expired or withdrawn", async () => {
  const endings: [WaitEnding, RegExp][] = [
    [{ how: "answered", by: "p-ada" }, /^已回答 · Ada Lovelace$/],
    [{ how: "expired", by: "host" }, /^已过期.*没有人拒绝/],
    [{ how: "withdrawn", why: "work-cancelled", by: "user:p-ada" } satisfies Unallowed, /^已撤回.*取消/],
  ];
  for (const [ending, mark] of endings) {
    const { adapter, manager, questions } = await host({ cards: true, edits: true });
    manager.remember("agent-1", "feishu", "feishu:driver", "feishu:oc_room");
    manager.askQuestion({ questionId: "q-1", agentId: "agent-1", agentName: "Bob", question: "发给全组还是只发你？", options: ["全组", "只发我"] });
    await tick();
    assert.deepEqual(adapter.posted, [{ handle: "om_1", kind: "question" }]);
    questions.notify({ question: { id: "q-1" }, ending });
    await tick();
    assert.equal(adapter.redrawn.length, 1, ending.how);
    assert.equal(adapter.redrawn[0]!.ended.kind, "question");
    assert.match(adapter.redrawn[0]!.ended.mark, mark);
    questions.notify({ question: { id: "q-1" }, ending });
    await tick();
    assert.equal(adapter.redrawn.length, 1, "an ending told twice redraws once");
  }
});

test("the mark names who and where for an answer, and nobody for an expiry or a withdrawal", () => {
  const personName = (id: string) => (id === "p-ada" ? "Ada" : undefined);
  assert.equal(endingMark({ how: "allowed", by: "user:p-ada channel:feishu", scope: "once" }, { personName }), "已允许 · Ada · 在聊天里");
  assert.equal(endingMark({ how: "allowed", by: "user:p-ada device:d1", scope: "always" }, { personName }), "已允许 · Ada · 在应用里");
  assert.equal(endingMark({ how: "refused", by: "channel:telegram:7" }, { personName }), "已拒绝 · 在聊天里");
  assert.equal(endingMark({ how: "refused", by: "user" }), "已拒绝 · 在应用里");
  assert.equal(endingMark({ how: "expired", by: "user:p-ada" }, { personName }), "已过期:没有人在时限内回复(没有人拒绝)");
  assert.equal(endingMark({ how: "withdrawn", why: "asker-withdrew", by: "agent:a1" }, { personName }), "已撤回:提出它的智能体收回了");
  assert.equal(endingMark({ how: "expired", by: "host" }, {}, "en"), "Expired: nobody answered in time (nobody refused it)");
});

test("an organisation's approval with no direct door goes to the chat its answerer drove the agent from, and to nobody else (INV-2976)", async () => {
  const { gate, manager, adapter } = await host({ cards: true, edits: true });
  const raise = (command: string) => {
    const decision = gate.check({ kind: "tool", agentId: "agent-1", agentName: "Bob", tool: "bash", input: { command } });
    return (!decision.allow && decision.approval?.id) as string;
  };
  manager.remember("agent-1", "feishu", "feishu:driver", "feishu:oc_room");
  // The one who may answer last drove the agent from the room: the card goes there, though the bot cannot write to them directly.
  assert.equal(manager.notifyApproval("agent-1", raise("theirs"), "Bob", "theirs", undefined, undefined, null, identity => identity === "feishu:driver"), true);
  await tick();
  assert.equal(adapter.posted.length, 1);
  // The last asker may not answer it, and nobody who may has a door: no card in the room, and the caller is told so (it logs it).
  assert.equal(manager.notifyApproval("agent-1", raise("nobody's"), "Bob", "nobody's", undefined, undefined, null, () => false), false);
  await tick();
  assert.equal(adapter.posted.length, 1);
});
