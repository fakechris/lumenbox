/** Scripted comparison. These are observations about what reaches the first request, not model quality. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { workHistoryConversation } from "../agents/work-attention.ts";
import { runEpisode } from "../host/scenario.ts";

const cases = [
  { id: "corrected", question: "上次 INV-701 是哪天？", expected: "周三", hit: true },
  { id: "different-project", question: "之前 /beta/index.md 定的哪天？", expected: "unknown", hit: false },
  { id: "new", question: "新建 INV-701 目录", expected: "unknown", hit: false },
  { id: "other-reader", question: "上次 INV-702 是哪天？", expected: "unknown", hit: false },
  { id: "denied", question: "还记得 INV-701 吗？", expected: "unknown", hit: false },
  { id: "visible", question: "之前 INV-703 定的哪天？", expected: "周四", hit: false },
];

async function measure(item: typeof cases[number], enabled: boolean) {
  let setup: (thread: string) => void;
  let started = 0;
  let firstMs = 0;
  let request = "";
  let answer = "";
  const episode = await runEpisode({
    team: [{ name: "Reporter" }], principalId: "local", says: [],
    historyPrecheck: enabled ? scope => scope.person === "local" && item.id !== "denied" : undefined,
    drive: async ({ say, registry, frontId }) => {
      setup = thread => {
        const at = "2026-01-01T00:00:00.000Z";
        function user(id: string, text: string, by = "local") {
          registry.appendTranscript(frontId, { role: "user", fromPerson: true, text, at, causedBy: [id], by: [by] }, thread);
        }
        user("old", "INV-701 周一");
        user("change", "更正 INV-701 周三");
        user("private", "INV-702 周五", "visitor");
        user("alpha", "/alpha/index.md 周二");
        registry.appendTranscript(frontId, { kind: "summary", role: "user", covers: 4, text: "Archive", at }, thread);
        if (item.id === "visible") user("visible", "INV-703 周四");
      };
      started = performance.now();
      await say(item.question);
    },
    turnOpening: async (agent, inbound) => setup(workHistoryConversation(inbound[0]?.work, agent, "main")),
    script: ({ messages }) => {
      firstMs = performance.now() - started;
      request = JSON.stringify(messages);
      answer = request.match(/周[一二三四五]/)?.[0] ?? "unknown";
      return { say: answer };
    },
  });
  try {
    const hit = request.includes("prior:");
    assert.equal(hit, enabled && item.hit, item.id);
    assert.doesNotMatch(request, /周一|周二|周五/);
    assert.equal(episode.score.rounds, 1);
    return {
      hit, falseRecall: hit && !item.hit, firstCorrect: answer === item.expected,
      followUpReads: episode.observations.filter(o => o.kind === "call" && o.name === "ReadHistory").length,
      messageBytes: Buffer.byteLength(request), firstMs, cacheReadTokens: null, extraModelCalls: episode.score.rounds - 1,
    };
  } finally {
    episode.cleanup();
  }
}

test("compare history hints against the disabled path on identical synthetic turns", async () => {
  for (const [index, item] of cases.entries()) {
    const [a, b] = [await measure(item, index % 2 === 1), await measure(item, index % 2 === 0)];
    const [baseline, candidate] = index % 2 === 0 ? [a, b] : [b, a];
    assert.equal(candidate.firstCorrect, true, item.id);
    assert.equal(baseline.firstCorrect, !item.hit, item.id);
    console.log("history-pair", JSON.stringify({ id: item.id, baseline, candidate }));
  }
});
