/**
 * A comment on a delivered file, on the real stack (INV-3346): the scripted agent delivers a report; the person comments
 * on line 3 and sends it; the agent's next turn is that comment, with where it points and what it quotes; the agent
 * answers in the thread and resolves it, and the thread the page reads says so.
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureAdmission } from "../testing/admission.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { CommentDelivery } from "./comment-delivery.ts";
import { CommentLedger, parseAnchor, type CommentAnchor } from "./comments.ts";
import { runEpisode, type Script } from "./scenario.ts";
import { SurfaceLedger } from "./show-ui.ts";
import { TaskStore } from "./tasks.ts";

useTempDirCleanup();

const PATH = "/home/box/work/review.md";
const REVIEW = "# Q1 competitor review\n\n竞品 B 定价 299 元/年\n竞品 C 定价 199 元/年\n";

test("a person's comment on line 3 of a delivered file reaches the agent, which answers and resolves it in the thread", async () => {
  const dir = tempDir("agentbox-comments-ep-");
  const tasks = new TaskStore(join(dir, "tasks.jsonl")), comments = new CommentLedger(join(dir, "comments.jsonl"));
  let commentTurn = "";
  const script: Script = ({ messages }) => {
    // The comment is a person's message in the same conversation: what follows it is this turn's work.
    const at = messages.findIndex(m => m.role === "user" && typeof m.content === "string" && m.content.includes("条评论"));
    const results = (list: unknown[]) => JSON.stringify(list).split('"tool_result"').length - 1;
    if (at >= 0) {
      commentTurn = messages[at]!.content as string;
      const thread = /(c-[0-9a-f]{8}) · 第 3 行/.exec(commentTurn)![1];
      const steps = [
        { call: "write_file", input: { path: PATH, content: REVIEW.replace("299", "329") } },
        { call: "UseMcpTool", input: { tool: "Comments", arguments: { action: "reply", id: thread, text: "已按 12 月官网价改为 329" } } },
        { call: "UseMcpTool", input: { tool: "Comments", arguments: { action: "resolve", id: thread } } },
      ];
      return steps[results(messages.slice(at + 1))] ?? { say: "第 3 行的价格已更新。" };
    }
    const steps = [
      { call: "write_file", input: { path: PATH, content: REVIEW } },
      { call: "DeliverFile", input: { path: PATH, note: "Q1 竞品分析" } },
    ];
    return steps[results(messages)] ?? { say: "竞品分析已交付。" };
  };
  const episode = await runEpisode({
    team: [{ name: "Mia" }], says: [], tasks, comments, script,
    drive: async ({ bus, frontId }) => {
      tasks.create({ title: "Q1 竞品分析", requester: "p-lily", conversation: "main", assigneeId: frontId });
      bus.sendFromUser(frontId, "请写 Q1 竞品分析并交付。", fixtureAdmission({ conversation: "main", messageId: "ask", principalId: "p-lily", taskBinding: { taskId: "t1", role: "executor" } }));
      await bus.wake(frontId); await bus.idle();

      const file = tasks.get("t1")!.deliverables![0]!;
      const target = { kind: "deliverable" as const, taskId: "t1", deliveryId: file.id, name: file.name };
      const thread = comments.open(target, parseAnchor({ kind: "lines", from: 3, to: 3, quote: "竞品 B 定价 299 元/年" }) as CommentAnchor, "p-lily", "价格是旧的，用 12 月新价");
      const delivery = new CommentDelivery({
        comments, tasks, surfaces: new SurfaceLedger(null), has: id => id === frontId, nameOf: by => by === "p-lily" ? "Lily" : by, log: () => {},
        mayReadTask: () => true, mayDrive: () => true,
        submit: async input => { bus.sendFromUser(input.agentId, input.text, fixtureAdmission({ conversation: input.conversation, messageId: input.messageId, principalId: input.principal })); return {}; },
      });
      assert.equal((await delivery.send([thread.id], "p-lily")).outcome, "sent");
      await bus.wake(frontId); await bus.idle();
    },
  });
  try {
    assert.match(commentTurn, /^\[对《review\.md》的 1 条评论，来自 Lily，/);
    assert.match(commentTurn, /第 3 行 · 引文 "竞品 B 定价 299 元\/年"\n   Lily: 价格是旧的，用 12 月新价/);
    const [thread] = comments.list();
    assert.equal(thread!.status, "resolved", episode.score.trail.join(" "));
    assert.deepEqual(thread!.entries.map(entry => [entry.by.startsWith("agent:") ? "agent" : entry.by, entry.text]),
      [["p-lily", "价格是旧的，用 12 月新价"], ["agent", "已按 12 月官网价改为 329"]]);
    assert.equal(episode.files.get(PATH), REVIEW.replace("299", "329"), "the line the comment pointed at, changed");
  } finally { episode.cleanup(); }
});
