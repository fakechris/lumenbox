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
