/**
 * Whether what the host put beside a message is still there on the next turn, and what a later turn
 * may not be shown is not (host-context.ts). Read off the request each wire sends, because that is
 * what a prefix cache compares.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import type { AgentRecord, AgentRegistry } from "../agents/registry.ts";
import { TestBus } from "../agents/testing/bus.ts";
import { useTempDirCleanup } from "../testing/temp-dir.ts";
import { estimateMessageTokens, estimateTokens, type HistoryEntry } from "./compaction.ts";
import { dropHostContexts, HostContext } from "./host-context.ts";
import { toOpenAIRequest } from "./openai-wire.ts";
import type { ProviderProfile } from "./provider.ts";
import { forgotten } from "./recap.ts";
import { fakeModelReplying } from "./testing/fake-model.ts";
import { type Capture, fixture, message, textBlock } from "./testing/turn-fixture.ts";
import { historyToMessages, runTurn, type TranscriptEntry, type TurnDeps } from "./turn.ts";

useTempDirCleanup();

const PROVIDER: ProviderProfile = {
  label: "test", model: "deepseek-test", maxTokens: 32_000, vision: true, adaptiveThinking: false,
  effort: false, promptCaching: false, auth: "bearer", keyEnv: "TEST_KEY",
};
const call = (name: string, input: unknown, id: string) =>
  message([{ type: "tool_use", id, name, input } as Anthropic.ContentBlock], "tool_use");
const answer = (text: string) => message([textBlock(text)]);

type Params = Anthropic.MessageCreateParams;
/** The messages as each wire carries them, one string per message. */
const WIRES: Record<string, (params: Params) => string[]> = {
  "Anthropic-compatible": params => params.messages.map(one => JSON.stringify(one)),
  "OpenAI-compatible": params => toOpenAIRequest(params as Anthropic.MessageCreateParamsNonStreaming).messages.map(one => JSON.stringify(one)),
};
const headOf = (params: Params) => JSON.stringify([params.system, params.tools]);
const newest = (params: Params) => String(params.messages.at(-1)!.content);
const everything = (params: Params) => JSON.stringify(params.messages);

/** One conversation driven turn by turn, keeping every request. */
function conversation(registry: AgentRegistry, ada: AgentRecord, deps: Partial<TurnDeps> = {}) {
  const requests: Params[] = [];
  let n = 0;
  return {
    requests,
    say: async (text: string, replies: Anthropic.Message[] = [answer(`answer ${n}`)], more: Partial<TurnDeps> = {}) => {
      const capture: Capture = { params: [] };
      const client = fakeModelReplying(replies, { capture, streamText: true });
      await runTurn(ada, [{ id: `m-${++n}`, fromId: "user", fromName: "user", text, priority: false, receivedAt: "" }], new AbortController().signal,
        { client, registry, bus: new TestBus(registry, async () => {}), box: undefined, resolution: undefined, provider: PROVIDER, ...deps, ...more });
      const sent = capture.params as Params[];
      requests.push(...sent);
      return sent;
    },
  };
}
const remember = (registry: AgentRegistry, id: string, text: string) =>
  registry.appendMemoryRecords(id, [{ at: "2026-12-01T00:00:00.000Z", kind: "fact", text }]);

for (const [wire, messagesOf] of Object.entries(WIRES)) {
  test(`${wire}: a request only ever adds to the one before it, across turns, while the plan, the todos and the memory change`, async () => {
    const { registry, cleanup } = fixture();
    try {
      const ada = registry.create({ name: "Ada" });
      const chat = conversation(registry, ada);
      await chat.say("look into the build");
      await chat.say("make a list", [call("SetTodos", { todos: [{ text: "read the log", status: "pending" }] }, "t1"), answer("listed")]);
      remember(registry, ada.id, "The build runs on Fridays.");
      await chat.say("go on", [call("SetPlan", { plan: "Read the log, then fix the step." }, "p1"), answer("planned")]);
      registry.writeTodos(ada.id, []);
      await chat.say("and now");
      await chat.say("last one");
      assert.equal(chat.requests.length, 7);
      for (let i = 1; i < chat.requests.length; i++) {
        const before = messagesOf(chat.requests[i - 1]!), after = messagesOf(chat.requests[i]!);
        assert.equal(headOf(chat.requests[i]!), headOf(chat.requests[i - 1]!), `request ${i}: the same system prompt and tools`);
        assert.ok(after.length > before.length, `request ${i} is longer than the one before it`);
        assert.deepEqual(after.slice(0, before.length), before, `request ${i} changed a message that was already sent`);
      }
    } finally { cleanup(); }
  });
}

test("a later turn says what changed, names what went, and says it again when it comes back", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const chat = conversation(registry, ada);
    const turn = async (text: string) => newest((await chat.say(text))[0]!);
    const first = await turn("one");
    assert.match(first, /^one\n\n<host_context>/, "the person's words come first");
    assert.match(first, /# Your memory/);

    const quiet = await turn("two");
    assert.doesNotMatch(quiet, /# Your memory|## Your closing message/, "what did not change is not said twice");
    assert.match(quiet, /# Before you answer[\s\S]*<\/host_context>/, "the recap is beside every request");
    assert.ok(quiet.length < first.length / 4, `${quiet.length} characters against ${first.length}`);

    registry.writePlan(ada.id, "Ship on Friday.");
    registry.writeTodos(ada.id, [{ text: "write the note", status: "pending" }]);
    assert.match(await turn("three"), /Ship on Friday\.[\s\S]*write the note/);
    assert.match(await turn("four"), /Ship on Friday\./, "the plan is beside every request while there is one");

    registry.writePlan(ada.id, "Ship on Monday.");
    registry.writeTodos(ada.id, []);
    const todosGone = await turn("five");
    assert.match(todosGone, /Ship on Monday\./);
    assert.match(todosGone, /No longer in force: "[^"]*[Tt]odo[^"]*"/, "part of a section that went is named, though the plan stands");

    registry.writePlan(ada.id, "Ship on Friday.");
    assert.match(await turn("six"), /Ship on Friday\./, "a value that came back is said again, not left to an earlier message");
  } finally { cleanup(); }
});

test("another person's turn, and an unattended one, are sent none of what this person's turn was shown", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const chat = conversation(registry, ada);
    const as = (userId: string) => ({ caller: { userId, personId: userId }, person: (id?: string) => `## About the person\n\nThis is ${id}, private-${id}.` }) as Partial<TurnDeps>;
    const [first] = await chat.say("hello", undefined, as("ann"));
    assert.match(everything(first!), /private-ann/);
    const [other] = await chat.say("hi, Ben here", undefined, as("ben"));
    assert.doesNotMatch(everything(other!), /private-ann/, "Ben's request holds what Ann said, not what Ann's turn was shown");
    assert.match(everything(other!), /hello[\s\S]*private-ben/);

    const [back] = await chat.say("Ann again", undefined, as("ann"));
    assert.doesNotMatch(everything(back!), /private-ben/);
    assert.equal(JSON.stringify(back!.messages[0]), JSON.stringify(first!.messages[0]), "Ann's own chain is as it was");
    assert.doesNotMatch(newest(back!), /private-ann/, "and is not said twice");
  } finally { cleanup(); }
});

test("a memory that is no longer kept is not sent again: the next turn starts over without it", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const chat = conversation(registry, ada);
    remember(registry, ada.id, "The door code is kingfisher.");
    remember(registry, ada.id, "The office is on the third floor.");
    assert.match(everything((await chat.say("what is the door code of the office"))[0]!), /kingfisher/);
    assert.match(everything((await chat.say("and the floor"))[0]!), /kingfisher/, "still kept, still where it was sent");
    registry.forgetMemoryMentioning("kingfisher");
    const [after] = await chat.say("which floor is the office on");
    assert.doesNotMatch(everything(after!), /kingfisher/);
    assert.match(newest(after!), /# Your memory[\s\S]*third floor/, "the whole tier again");
    const [then] = await chat.say("four");
    assert.deepEqual(then!.messages.slice(0, after!.messages.length), after!.messages, "and the new chain holds");
  } finally { cleanup(); }
});

test("forget removes what earlier turns were shown, and a lost or torn file costs one whole tier and no turn", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const chat = conversation(registry, ada);
    await chat.say("one");
    const path = `${registry.transcriptPathFor(ada.id)}.host-context`;
    assert.ok(existsSync(path));
    assert.doesNotMatch(readFileSync(registry.transcriptPathFor(ada.id), "utf8"), /host_context/, "the transcript keeps what was said");
    assert.deepEqual(registry.listConversations(ada.id).map(one => one.id), ["main"], "it is not a conversation");
    dropHostContexts(registry.dirFor(ada.id));
    assert.ok(!existsSync(path));
    assert.match(newest((await chat.say("two"))[0]!), /# Your memory/);
    writeFileSync(path, readFileSync(path, "utf8").slice(0, -40));
    const [torn] = await chat.say("three");
    assert.match(newest(torn!), /# Your memory/);
    assert.equal(everything(torn!).split("<host_context>").length, 2, "one whole tier, and nothing left of the torn one");
  } finally { cleanup(); }
});

test("what is sent is what is counted, and no request says an earlier context stands without holding it", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const compactAtTokens = 20_000;
    const chat = conversation(registry, ada, { provider: { ...PROVIDER, compactAtTokens } });
    const entries = () => registry.readTranscript(ada.id) as HistoryEntry[];
    let words = 0;
    for (let i = 0; i < 40 && !entries().some(entry => "kind" in entry && entry.kind === "summary"); i++) {
      words = estimateTokens(entries());
      await chat.say(`turn ${i}`, [answer(`Answer ${i}. ${"It went well. ".repeat(280)}`)]);
    }
    assert.ok(words < compactAtTokens, `the words alone had not reached the trigger: ${words}`);
    assert.ok(chat.requests.at(-1)!.messages.length < chat.requests.at(-2)!.messages.length, "the history was cut for what is sent beside them");
    for (let i = 0; i < 12; i++) await chat.say(`after ${i}`);
    for (const request of chat.requests) assert.match(everything(request), /that would otherwise be system text/);
  } finally { cleanup(); }
});

test("once a summary has replaced the whole tier, nothing of the chain is sent and the next message carries it whole", () => {
  const { registry, cleanup } = fixture();
  try {
    const transcript = registry.transcriptPathFor(registry.create({ name: "Ada" }).id);
    const turn = (n: number) => ({ role: "user" as const, text: `turn ${n}`, at: `2026-12-01T00:00:0${n}.000Z`, turnId: `t${n}` });
    const roster = { name: "team", text: "# Your teammates\n\nBob" }, open = () => new HostContext({ transcript, audience: ["ann"], kept: [], shown: [], limit: 400, triggerTokens: 60_000 });
    const history: HistoryEntry[] = [];
    for (const n of [1, 2, 3]) {
      const context = open();
      context.place(history);
      context.keep(turn(n), `\n\n${context.tail([roster], roster.text)}`);
      history.push(turn(n));
    }
    const whole = open(), sent = historyToMessages(whole.place(history) as TranscriptEntry[]);
    assert.equal(JSON.stringify(sent).split("Bob").length, 2, "one whole tier, and changes that do not repeat it");
    assert.doesNotMatch(whole.tail([roster], roster.text), /Bob/);

    const summary = { role: "user", kind: "summary", covers: 1, text: "what came before", at: "2026-12-01T00:00:09.000Z" } as HistoryEntry;
    const cut = open(), after = historyToMessages(cut.place([...history, summary]) as TranscriptEntry[]);
    assert.doesNotMatch(JSON.stringify(after), /host_context/, "a change is not sent without the tier it changes");
    assert.match(cut.tail([roster], roster.text), /Bob/);
  } finally { cleanup(); }
});

test("changes that add up past their share of the trigger are let go for one whole tier", () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const transcript = registry.transcriptPathFor(ada.id);
    const history: { role: "user"; text: string; at: string; turnId: string }[] = [];
    const sizes: number[] = [];
    for (let i = 0; i < 30; i++) {
      const context = new HostContext({ transcript, audience: ["ann"], kept: [], shown: [], limit: 400, triggerTokens: 10_000 });
      const placed = context.place(history);
      sizes.push(estimateTokens(placed as HistoryEntry[]));
      const heard = { name: "heard", text: `# Said in the room\n\n${String(i).repeat(1_000)}` };
      const after = `\n\n${context.tail([heard], heard.text)}`;
      const entry = { role: "user" as const, text: `turn ${i}`, at: `2026-12-01T00:00:${String(i).padStart(2, "0")}.000Z`, turnId: `t${i}` };
      context.keep(entry, after);
      history.push(entry);
    }
    assert.ok(Math.max(...sizes) < 5_000, `bounded: ${Math.max(...sizes)}`);
    assert.ok(sizes.some((size, i) => i > 0 && size < sizes[i - 1]!), "it started over at least once");
  } finally { cleanup(); }
});

test("what the agent wrote during a turn and somebody put back since is said again", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const chat = conversation(registry, ada);
    remember(registry, ada.id, "The office is on the third floor.");
    await chat.say("go on");
    await chat.say("go on", [call("RememberFact", { fact: "The door code is kingfisher." }, "r1"), answer("noted")]);
    assert.equal(registry.readMemoryRecords(ada.id).length, 2);
    registry.forgetMemoryMentioning("kingfisher");
    assert.match(newest((await chat.say("go on"))[0]!), /# Your memory/, "the same as before the call, and not left to it");
    assert.doesNotMatch(newest((await chat.say("go on"))[0]!), /# Your memory/);
  } finally { cleanup(); }
});

test("an organisation item that was withdrawn is not sent again, nor one this person may no longer read", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const chat = conversation(registry, ada);
    const item = (text: string) => ({ item: { at: "2026-12-01T00:00:00.000Z", kind: "fact" as const, text } });
    const knows = (...items: ReturnType<typeof item>[]) => ({ orgKnowledge: { section: () => items.length === 0 ? undefined : `## How we work\n\n${items.map(one => `- ${one.item.text}`).join("\n")}`, surfacedFor: () => items, recalledFor: () => items.map(one => one.item) } }) as unknown as Partial<TurnDeps>;
    const rate = item("The day rate is seven."), hours = item("The office opens at nine.");
    assert.match(everything((await chat.say("one", undefined, knows(rate, hours)))[0]!), /rate is seven/);
    assert.match(everything((await chat.say("two", undefined, knows(rate, hours)))[0]!), /rate is seven/);
    const [after] = await chat.say("three", undefined, knows(hours));
    assert.doesNotMatch(everything(after!), /rate is seven/);
    assert.match(newest(after!), /opens at nine/);
  } finally { cleanup(); }
});

test("a file this version cannot read costs no turn, and a turn that read memory before Forget keeps none of it", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const chat = conversation(registry, ada);
    const path = `${registry.transcriptPathFor(ada.id)}.host-context`;
    await chat.say("one");
    const line = JSON.parse(readFileSync(path, "utf8")) as { state: unknown[][] };
    writeFileSync(path, `${JSON.stringify({ ...line, state: line.state.map(section => section.slice(0, 2)) })}\n`);
    assert.match(newest((await chat.say("two"))[0]!), /# Your memory/, "a record in another shape is not a chain");

    rmSync(path);
    mkdirSync(path);
    assert.match(newest((await chat.say("three"))[0]!), /# Your memory/, "nor is what cannot be read");
    rmSync(path, { recursive: true });

    remember(registry, ada.id, "The door code is kingfisher.");
    await chat.say("the door code", undefined, { selectMemory: async () => undefined, person: () => { forgotten.times++; return undefined; } });
    assert.ok(existsSync(path), "read after it, kept");
    dropHostContexts(registry.dirFor(ada.id));
    await chat.say("the door code", undefined, { hooks: { has: (name: string) => name === "PreCompact", run: async () => { forgotten.times++; } } } as unknown as Partial<TurnDeps>);
    assert.ok(!existsSync(path));
  } finally { cleanup(); }
});

test("a heading two sections share is not put out of force by the one that dropped it", () => {
  const { registry, cleanup } = fixture();
  try {
    const transcript = registry.transcriptPathFor(registry.create({ name: "Ada" }).id);
    const open = () => new HostContext({ transcript, audience: ["ann"], kept: [], shown: [], limit: 400, triggerTokens: 60_000 });
    const team = { name: "team", text: "# Budget\n\nthe team's is nine" }, entry = { role: "user" as const, text: "one", at: "2026-12-01T00:00:01.000Z", turnId: "t1" };
    const first = open();
    first.place([]);
    first.keep(entry, first.tail([{ name: "heard", text: "# Budget\n\nfive\n\n# Dates\n\nFriday" }, team], "whole"));
    const next = open();
    next.place([entry]);
    const tail = next.tail([team], "whole");
    assert.match(tail, /No longer in force: "Dates"\./);
    assert.match(tail, /the team's is nine/);
  } finally { cleanup(); }
});

test("a whole tier too large for the trigger is not kept in the history, where no summary could make room for it", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const large = `## About the person\n\n${"abcd ".repeat(9_000)}`;
    const chat = conversation(registry, ada, { provider: { ...PROVIDER, compactAtTokens: 20_000 }, person: () => large });
    for (let i = 0; i < 12; i++) await chat.say(`turn ${i}`);
    for (const request of chat.requests) assert.equal(everything(request).split("## About the person").length, 2, "once, beside the newest message");
    assert.ok(!(registry.readTranscript(ada.id) as HistoryEntry[]).some(entry => "kind" in entry && entry.kind === "summary"));
  } finally { cleanup(); }
});

test("a partial update retires the old value and only the latest missing section crosses the next turn", () => {
  const { registry, cleanup } = fixture();
  try {
    const transcript = registry.transcriptPathFor(registry.create({ name: "Ada" }).id);
    const history: TranscriptEntry[] = [];
    // Independent reader of the rendered protocol, unaware of the stored digests.
    const latest = new Map<string, string>();
    const send = (a: string, b: string, bytes: number, who = "reader") => {
      const context = new HostContext({
        transcript, audience: [who], kept: [], shown: [], limit: 400, triggerTokens: 60_000,
        deltaBudget: { bytes, deferrable: ["tasks", "team"] },
      });
      context.place(history);
      const all = [{ name: "tasks", text: `# First\n${a}` }, { name: "team", text: `# Second\n${b}` }];
      const tail = context.tail(all, all.map(s => s.text).join("\n"));
      const entry = { role: "user" as const, turnId: `t${history.length}`, at: "now", text: "continue" };
      context.keep(entry, tail);
      history.push(entry);
      if (who === "reader") {
        if (!tail.includes("still holds")) latest.clear();
        for (const match of tail.matchAll(/No longer in force: "([^"]+)"/g)) latest.delete(match[1]!);
        for (const match of tail.matchAll(/^# (First|Second)\n([^\n]+)/gm)) latest.set(match[1]!, match[2]!);
      }
      return tail;
    };
    const snapshot = send("value-a1", "value-b1", 100);
    assert.match(snapshot, /value-a1[\s\S]*value-b1/);
    const partial = send("value-a2", "value-b2", 17);
    assert.deepEqual(Object.fromEntries(latest), { First: "value-a2" });
    assert.match(partial, /value-a2/);
    assert.doesNotMatch(partial, /value-b2/);
    assert.match(partial, /No longer in force: "Second"/);
    assert.match(send("guest-a", "guest-b", 0, "guest"), /guest-a[\s\S]*guest-b/);
    const repaired = send("value-a2", "value-b3", 100);
    assert.deepEqual(Object.fromEntries(latest), { First: "value-a2", Second: "value-b3" });
    assert.match(repaired, /value-b3/);
    assert.doesNotMatch(repaired, /value-a|value-b2|guest/);
    assert.doesNotMatch(send("value-a2", "value-b3", 100), /value-/);
    send("value-a2", "value-b4", 0);
    assert.deepEqual(Object.fromEntries(latest), { First: "value-a2" });
    const scope = { audience: ["reader"], kept: [], shown: [], limit: 400, triggerTokens: 60_000 };
    const current = [{ name: "tasks", text: "# First\nvalue-a2" }];
    const revoked = new HostContext({ ...scope, transcript });
    revoked.place(history);
    assert.doesNotMatch(revoked.tail(current, current[0]!.text), /value-/, "never send the withdrawn pending revision");
    for (const child of ["worker", "epoch-2"]) {
      const other = new HostContext({ ...scope, transcript: registry.transcriptPathFor(registry.list()[0]!.id, child) });
      assert.doesNotMatch(JSON.stringify(historyToMessages(other.place(history))), /value-/);
      assert.match(other.tail(current, current[0]!.text), /value-a2/, "independent full snapshot");
    }
  } finally { cleanup(); }
});

test("a cut tail and a late writer cannot acknowledge a change or supersede a newer saved snapshot", () => {
  const { registry, cleanup } = fixture();
  try {
    const transcript = registry.transcriptPathFor(registry.create({ name: "Ada" }).id);
    const open = () => new HostContext({ transcript, audience: ["reader"], kept: [], shown: [], limit: 400, triggerTokens: 60_000 });
    const row = (turnId: string) => ({ role: "user" as const, text: "read", turnId, at: "now" });
    const project = (c: HostContext, version: string) => {
      const text = `# Status\n${version}`;
      return c.tail([{ name: "status", text }], text);
    };
    const stale = open(), base = open();
    stale.place([]);
    project(stale, "version-zero");
    base.place([]);
    base.keep(row("base"), project(base, "version-one"));
    const failed = open();
    failed.place([row("base")]);
    const cut = project(failed, "version-two");
    failed.keep(row("cut"), cut.slice(0, cut.indexOf("version-two")));
    const retry = open();
    retry.place([row("base"), row("cut")]);
    const retried = project(retry, "version-two");
    assert.match(retried, /version-two/);
    retry.keep(row("retry"), retried);
    stale.place([]); // the same turn returns from an awaited compaction with old history
    stale.keep(row("stale"), project(stale, "version-zero"));
    const next = open();
    const placed = next.place([row("base"), row("cut"), row("retry"), row("stale")]);
    assert.doesNotMatch(JSON.stringify(historyToMessages(placed)), /version-zero/);
    assert.doesNotMatch(project(next, "version-two"), /version-two/);
    const reversed = open();
    reversed.place([row("retry"), row("base")]);
    assert.match(project(reversed, "version-two"), /version-two/);
  } finally { cleanup(); }
});

test("when the change budget recovers both wires have the same latest facts as an unrestricted conversation", async () => {
  const measure = async (limited: boolean) => {
    const { registry, cleanup } = fixture();
    try {
      const ada = registry.create({ name: "Ada" });
      let person = "revision-one";
      const chat = conversation(registry, ada, { person: () => `## About the person\n\n${person}` });
      const first = (await chat.say("show the current schedule"))[0]!;
      assert.match(newest(first), /revision-one/);
      remember(registry, ada.id, "The current schedule includes meeting-17.");
      person = "revision-two";
      const second = (await chat.say("show the current schedule", undefined, limited ?
        { contextDeltaBudget: { bytes: 0, deferrable: ["person", "memory"] } } : {}))[0]!;
      assert.match(newest(second), /meeting-17/);
      assert.equal(newest(second).includes("revision-two"), !limited);
      if (limited) assert.match(newest(second), /No longer in force: [^\n]*About the person/);
      person = "revision-three";
      const third = (await chat.say("show the current schedule"))[0]!;
      assert.match(newest(third), /revision-three/);
      assert.doesNotMatch(newest(third), /meeting-17|revision-two/);
      for (const wire of Object.values(WIRES)) {
        const previous = wire(second), now = wire(third);
        assert.deepEqual(now.slice(0, previous.length), previous);
        assert.match(now.join(" "), /meeting-17[\s\S]*revision-three/);
      }
      return {
        estimatedInput: chat.requests.map(r => estimateMessageTokens(r.messages)),
        estimatedNewTail: chat.requests.map(r => estimateMessageTokens([r.messages.at(-1)!])),
        prefixPreserved: true, providerCacheReads: null,
      };
    } finally { cleanup(); }
  };
  const baseline = await measure(false), candidate = await measure(true);
  console.log("context-delta", JSON.stringify({ baseline, candidate, recoveryTurns: 1 }));
});

test("a large directory update delays descriptions once but never the current roster or corrections", () => {
  const {registry, cleanup} = fixture();
  try {
    const transcript = registry.transcriptPathFor(registry.create({name:"Lead"}).id);
    const history: TranscriptEntry[] = [];
    function send(version: string, ok = true, canKeep = true) {
      const c = new HostContext({transcript, audience:["reader"], kept:[], shown:[], limit:400, triggerTokens:60_000,
        deltaBudget: { bytes: 40, deferrable: ["team"], descriptionsOnly: true }});
      c.place(history);
      const sections = [{name:"team", brief:() => "# Team\n- " + version + " (id: abc)", text:"# Team\n- " + version + " (id: abc) — " + "detail".repeat(20)},
        {name:"person",text:"# Correction\n" + version}];
      const tail = c.tail(sections, sections.map(s=>s.text).join("\n"), canKeep);
      const row = {role:"user" as const, at:"now", turnId:String(history.length), text:"ask"};
      history.push(row);
      if (ok) c.keep(row,tail);
      return tail;
    }
    assert.match(send("first"), /detail/);
    assert.doesNotMatch(send("next", false), /detail/);
    assert.match(send("next", false, false), /detail/);
    const retry = send("next");
    assert.match(retry, /next \(id: abc\)/);
    assert.match(retry, /Correction\nnext/);
    assert.match(retry, /detail/);
    assert.doesNotMatch(send("updated"), /detail/);
    assert.match(send("newest"), /newest \(id: abc\) — detail/);
  } finally { cleanup(); }
});

test("the opted-in model receives the new directory before its optional bios, with no repeated deferral", async () => {
  const { registry, cleanup } = fixture();
  try {
    const agent = registry.create({ name: "Ada" }), chat = conversation(registry, agent);
    const budget = {contextDeltaBudget: { bytes: 4096, deferrable: ["team"], descriptionsOnly: true }};
    await chat.say("hello", undefined, budget);
    for (let i=0; i<24; i++) registry.create({ beside: agent.id, name: "Helper"+i, description: "LONG-BIO-" + "q".repeat(108) });
    const update = (await chat.say("new team", undefined, budget))[0]!;
    const repair = (await chat.say("continue", undefined, budget))[0]!;
    for (const wire of Object.values(WIRES)) {
      assert.match(wire(update).at(-1)!, /Helper23/);
      assert.doesNotMatch(wire(update).at(-1)!, /LONG-BIO/);
      assert.match(wire(repair).at(-1)!, /LONG-BIO/);
    }
  } finally { cleanup(); }
});

for (const count of [1, 3, 5]) test(`GPT main chat preserves history across ${count} callback(s) without replaying private context`, async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const capture: Capture = { params: [] };
    const updates = Array.from({ length: count }, (_, i) => answer(("artifact " + i + " ").repeat(1200)));
    const client = fakeModelReplying([answer("research ".repeat(6000)), ...updates, answer("follow-up"), answer("next")], { capture, streamText: true });
    const send = async (fromId: string, text: string) => {
      await runTurn(ada, [{ id: text, fromId, admissionKind: fromId === "user" ? "person" : undefined, fromName: fromId, text, priority: false, receivedAt: "" }], new AbortController().signal,
        { client, registry, bus: new TestBus(registry, async () => {}), box: undefined, resolution: undefined,
          provider: { ...PROVIDER, wire: "openai", model: "gpt-6.1-terra" } });
      return toOpenAIRequest(capture.params.at(-1) as Anthropic.MessageCreateParamsNonStreaming);
    };
    const first = await send("user", "Research it");
    let notice = await send("system", "Work finished");
    for (let i = 2; i <= count; i++) {
      const previous = notice;
      notice = await send("system", "Update " + i);
      assert.deepEqual(notice.tools, previous.tools);
      assert.deepEqual(notice.messages.slice(0, previous.messages.length - 1), previous.messages.slice(0, -1));
      assert.doesNotMatch(JSON.stringify(notice.messages.slice(0, -1)), /<host_context>/);
      assert.match(JSON.stringify(notice.messages.at(-1)), /<host_context>/);
    }
    const follow = await send("user", "What changed?");
    const next = await send("user", "Go on");
    const official = capture.params.map(p => toOpenAIRequest(p as Anthropic.MessageCreateParamsNonStreaming, true));
    const names = (index: number) => {
      const choice = official[index]!.tool_choice;
      assert.ok(typeof choice === "object" && choice.type === "allowed_tools");
      return choice.allowed_tools.tools.map(t => t.function.name);
    };
    assert.deepEqual(official[count]!.tools, official[count + 1]!.tools);
    assert.ok(names(1).includes("NothingToSay") && !names(count + 1).includes("NothingToSay"));
    assert.ok(names(count + 1).includes("Tell") && !names(1).includes("Tell"));
    assert.equal(notice.tool_choice, undefined, "no unsupported choice for compatible endpoints");
    for (let i = 0; i < count - 1; i++) {
      assert.ok(notice.messages.some(m => typeof m.content === "string" && m.content.includes(("artifact " + i + " ").repeat(1200))));
    }
    assert.ok(notice.messages.some(m => typeof m.content === "string" && m.content.length >= 54000));
    assert.deepEqual(follow.tools, notice.tools);
    assert.deepEqual(first.tools, notice.tools);
    assert.deepEqual(follow.messages.slice(0, notice.messages.length - 1), notice.messages.slice(0, -1));
    assert.doesNotMatch(JSON.stringify(notice.messages.slice(0, -1)), /<host_context>/);
    assert.doesNotMatch(JSON.stringify(follow.messages.slice(0, -1)), /<host_context>/);
    assert.match(JSON.stringify(follow.messages.at(-1)), /<host_context>/);
    assert.deepEqual(next.messages.slice(0, follow.messages.length), follow.messages);
  } finally { cleanup(); }
});
