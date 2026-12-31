import { workHistoryConversation } from "../agents/work-attention.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { precheck, type HistorySource } from "./history-precheck.ts";
import type { TranscriptEntry } from "./turn.ts";

const at = "2026-01-01T00:00:00Z";
const note = (text: string, id: string, person = "reader"): TranscriptEntry =>
  ({ role: "user", fromPerson: true, by: [person], causedBy: [id], text, at });
const summary = (covers: number): TranscriptEntry => ({ role: "user", kind: "summary", covers, text: "Earlier conversation", at });
const source = (entries: TranscriptEntry[]): HistorySource => ({
  person: "reader", load: () => entries, allowed: () => true, held: () => new Map(),
});

test("a Chinese follow-up gets the latest signed reference, never a different person's correction", () => {
  const entries = [note("INV-701 原定周一", "old"), note("更正 INV-701 改到周三", "current"), note("INV-701 周五", "other", "visitor"), summary(3)];
  const hint = precheck("之前 INV-701 定的哪天？", source(entries), "Earlier conversation");
  assert.match(hint!.text, /周三/);
  assert.match(hint!.text, /prior:current/);
  assert.match(hint!.text, /2026-01-01/);
  assert.doesNotMatch(hint!.text, /周一|周五/);
  assert.equal(precheck("新建 INV-701 的草稿", source(entries), ""), undefined);
  assert.equal(precheck("还记得吗", source(entries), ""), undefined);
});

test("reading a pointer checks current access and record identity and never returns neighbours", () => {
  const entries = [note("参考 /alpha/spec.md 的版本", "file"), note("参考 /beta/spec.md 的版本", "foreign"), summary(2)];
  const context = source(entries);
  const hint = precheck("之前 /alpha/spec.md 的内容？", context, "")!;
  assert.equal(hint.read("prior:file"), "参考 /alpha/spec.md 的版本");
  assert.equal(hint.read("prior:foreign"), undefined);
  context.allowed = () => false;
  assert.equal(hint.read("prior:file"), undefined);
  context.allowed = () => true;
  entries[0] = note("替换后的 /alpha/spec.md", "file");
  assert.equal(hint.read("prior:file"), undefined);
  entries.splice(0, 1);
  assert.equal(hint.read("prior:file"), undefined);
});

test("visible, ambiguous, overly frequent and unavailable history stays out of the prompt", () => {
  const ask = "还记得《青松》吗";
  const line = note("青松确认了", "n");
  assert.equal(precheck(ask, source([line]), ""), undefined);
  assert.equal(precheck(ask, source([line, summary(1)]), "青松确认了"), undefined);
  assert.equal(precheck(ask, { ...source([]), load() { throw Error("unavailable"); } }, ""), undefined);
  assert.equal(precheck(ask, source([...Array.from({ length: 6 }, (_, i) => note("青松", String(i))), summary(6)]), ""), undefined);
  assert.equal(precheck("之前 INV-701 的方案", source([note("INV-7012", "a"), summary(1)]), ""), undefined);
  assert.equal(precheck("之前 INV-701extra", source([note("INV-701", "a"), summary(1)]), ""), undefined);
  assert.equal(precheck("之前 INV-701", source([note("INV-701extra", "a"), summary(1)]), ""), undefined);
  assert.equal(precheck(ask, source([note("青松 一期", "a"), note("青松 二期", "b"), summary(2)]), ""), undefined);
  assert.equal(precheck("上次 INV-701", source([note("INV-701 A", "same"), note("INV-701 B", "same"), summary(2)]), ""), undefined);
  const terms = ["AAA", "BBB", "CCC", "DDD", "EEE"];
  const hints = precheck(`上次 ${terms.join(" ")}`, source([...terms.map(t => note(t, t)), summary(terms.length)]), "")!;
  assert.equal(hints.text.match(/prior:/g)?.length, 3);
  assert.ok(Buffer.byteLength(hints.text) <= 400);
});

test("the real turn exposes an ephemeral pointer only when enabled and resolves it through ReadHistory", async () => {
  const { runEpisode } = await import("./scenario.ts");
  for (const enabled of [false, true]) {
    let first = "";
    let calls = 0;
    let answer = "";
    let thread = "";
    let seed: (thread: string) => void;
    const ep = await runEpisode({
      team: [{ name: "Reader" }], says: [], principalId: "reader",
      historyPrecheck: enabled ? ({ person }) => person === "reader" : undefined,
      turnOpening: async (id, inbound) => {
        thread = workHistoryConversation(inbound[0]?.work, id, "main");
        seed(thread);
      },
      drive: async ({ registry, frontId, say }) => {
        seed = conversation => {
          registry.appendTranscript(frontId, note(`INV-701 周三${" ".repeat(140)}说明附后`, "record"), conversation);
          registry.appendTranscript(frontId, summary(1), conversation);
        };
        await say("上次 INV-701 定的哪天？");
      },
      script: ({ messages }) => {
        if (!calls++) {
          first = JSON.stringify(messages);
          if (first.includes("prior:record")) return { call: "ReadHistory", input: { around: "prior:record" } };
        }
        answer = JSON.stringify(messages.at(-1));
        return { say: "Acknowledged." };
      },
    });
    try {
      assert.equal(first.includes("prior:record"), enabled);
      assert.equal(first.includes("说明附后"), false);
      assert.equal(answer.includes("说明附后"), enabled);
      assert.equal(ep.score.rounds, enabled ? 2 : 1);
      const entries = ep.registry.readTranscript(ep.registry.list()[0]!.id, thread) as TranscriptEntry[];
      assert.ok(entries.every(entry => "kind" in entry || !entry.text.includes("prior:record")));
    } finally {
      ep.cleanup();
    }
  }
});

test("another principal cannot steer a turn that has a live pointer", async () => {
  const { runEpisode } = await import("./scenario.ts");
  const { personRoot } = await import("../agents/principal-root.ts");
  const opened: (string | undefined)[][] = [];
  let prepare: (thread: string) => void;
  let interrupt: () => void;
  let sent = false;
  let duringRead = "";
  let following = "";
  const episode = await runEpisode({
    team: [{ name: "Reader" }], says: [], principalId: "reader",
    historyPrecheck: scope => scope.person === "reader",
    turnOpening: async (id, batch) => {
      opened.push(batch.map(m => m.principalId));
      if (opened.length === 1) prepare(workHistoryConversation(batch[0]?.work, id, "main"));
    },
    drive: async ({ registry, frontId, bus, say }) => {
      prepare = thread => {
        registry.appendTranscript(frontId, note("INV-701 周三", "first"), thread);
        registry.appendTranscript(frontId, summary(1), thread);
      };
      interrupt = () => bus.sendFromUser(frontId, "Another request", {
        principalId: "visitor", execution: personRoot("visitor"), workRelation: "continue",
      });
      await say("上次 INV-701 定的哪天？");
    },
    script: ({ messages }) => {
      if (!sent && JSON.stringify(messages).includes("prior:first")) {
        sent = true;
        interrupt();
        return { call: "ReadHistory", input: { around: "prior:first" } };
      }
      if (opened.length === 1) duringRead = JSON.stringify(messages);
      else following = JSON.stringify(messages);
      return { say: "Acknowledged." };
    },
  });
  try {
    assert.ok(sent);
    assert.match(duringRead, /周三/);
    assert.doesNotMatch(duringRead, /Another request/);
    assert.deepEqual(opened, [["reader"], ["visitor"]]);
    assert.doesNotMatch(following, /周三/);
  } finally {
    episode.cleanup();
  }
});

test("personal recall uses the admitted choice and stops at revocation, even before the next model call", async () => {
  const { runEpisode } = await import("./scenario.ts");
  const { PersonalLabs } = await import("./personal-labs.ts");
  const { tempDir } = await import("../testing/temp-dir.ts");
  const { rmSync } = await import("node:fs");
  const home = tempDir("history-choice-");
  try {
    const labs = new PersonalLabs(home);
    for (const mode of ["off", "on", "disable", "revoke", "denied"]) {
      labs.set("reader", mode !== "off");
      let allowed = mode !== "denied";
      const sent: string[] = [], stats: unknown[] = [], events: unknown[] = [];
      let prepare: (conversation: string) => void;
      const ep = await runEpisode({
        team: [{ name: "Reader" }], says: [], principalId: "reader",
        onEvent: event => events.push(event),
        personalHistory: {
          historyPin: person => labs.pin(person),
          mayRecall: (_agent, id) => allowed && id === "reader",
          observeHistory: row => stats.push(row),
        },
        turnOpening: async (agent, batch) => prepare(workHistoryConversation(batch[0]?.work, agent, "main")),
        drive: async ({ registry, frontId, say }) => {
          prepare = thread => {
            registry.appendTranscript(frontId, note("INV-818 海棠" + " ".repeat(150) + "原文尾部", "source"), thread);
            registry.appendTranscript(frontId, note("INV-818 不可见", "other", "someone"), thread);
            registry.appendTranscript(frontId, summary(2), thread);
          };
          await say("上次 INV-818 怎么定的？");
        },
        script: ({ messages }) => {
          sent.push(JSON.stringify(messages));
          if (sent.length === 1 && sent[0]!.includes("prior:source")) {
            if (mode === "disable") labs.set("reader", false);
            if (mode === "revoke") allowed = false;
            return { call: "ReadHistory", input: { around: "prior:source" } };
          }
          return { say: "Received." };
        },
      });
      try {
        const hit = !["off", "denied"].includes(mode);
        assert.equal(sent[0]!.includes("海棠"), hit, mode);
        assert.equal(sent.length, hit ? 2 : 1, mode);
        assert.equal(sent.join("").includes("原文尾部"), mode === "on", mode);
        if (mode !== "on") assert.doesNotMatch(sent[1] ?? "", /海棠/);
        assert.doesNotMatch(sent.join(""), /不可见/);
        if (hit) assert.ok(stats.length > 0);
        assert.doesNotMatch(JSON.stringify(events), /海棠|原文尾部/);
        assert.doesNotMatch(JSON.stringify(stats), /海棠|原文尾部|INV-818/);
      } finally { ep.cleanup(); }
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a conversation reset invalidates a pending read even when the isolated thread still exists", async () => {
  const { AgentRegistry } = await import("../agents/registry.ts");
  const { historyRequest } = await import("./history-request.ts");
  const { tempDir } = await import("../testing/temp-dir.ts");
  const { rmSync } = await import("node:fs");
  const root = tempDir("recall-reset-");
  try {
    const registry = new AgentRegistry(root);
    const agent = registry.create({ name: "Nova", boxId: registry.box.id }).id;
    const work = { owner: agent, generation: 1, conversation: "main", epoch: 0, id: "w1" };
    const thread = workHistoryConversation(work, agent, "main");
    const query = "上次 INV-701 定在哪天？";
    for (const entry of [note("INV-701 周三", "m1"), summary(1), note(query, "now")]) registry.appendTranscript(agent, entry, thread);
    const request = historyRequest({ allow: () => true, held: () => new Map() }, registry, agent, thread, work, "reader", "now", query);
    const raw = [{ role: "user" as const, content: query }];
    assert.match(JSON.stringify(request.request(raw, true)), /周三/);
    assert.equal(raw[0]!.content, query);
    assert.ok(request.reader("read")("prior:m1"));
    const result = { role: "user" as const, content: [{ type: "tool_result" as const, tool_use_id: "read", content: [
      { type: "text" as const, text: "[Read earlier message]\n\n[PostToolUse hook] stop" },
      { type: "text" as const, text: "budget warning" },
    ] }] };
    const steer = { role: "user" as const, content: "and a follow-up" };
    const fresh = JSON.stringify(request.request([result, steer], false));
    for (const phrase of ["周三", "budget warning", "[PostToolUse hook] stop", steer.content]) assert.ok(fresh.includes(phrase), phrase);
    assert.doesNotMatch(JSON.stringify(result), /周三/);
    request.answered();
    assert.doesNotMatch(JSON.stringify(request.request([result], false)), /周三/);
    assert.ok(request.reader("read")("prior:m1"));
    registry.contextStore(agent, "main").advance("reset", 0);
    const sent = request.request([result, steer], false);
    assert.doesNotMatch(JSON.stringify(sent), /周三/);
    assert.match(JSON.stringify(sent), /unavailable/);
    assert.equal(request.reader("later")("prior:m1"), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("both sources with the same credential name are masked before excerpts and reads", () => {
  const first = "demo secret alpha", second = "example secret bravo";
  const forms = [first, second, Buffer.from(first).toString("base64"), encodeURIComponent(second)];
  const context = source([note("INV-71 " + forms.join(" "), "doc"), summary(1)]);
  context.held = () => [["TOKEN", first], ["TOKEN", second]] as const;
  const hint = precheck("之前 INV-71", context, "")!;
  assert.ok(hint);
  const read = hint.read("prior:doc")!;
  assert.ok(read);
  for (const value of forms) assert.ok(!(hint.text + read).includes(value));
});
