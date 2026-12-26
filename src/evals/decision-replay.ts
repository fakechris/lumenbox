/** Offline transport probe. Neutral summaries deliberately leave verbatim retention to the host.
 * Search and around are scripted diagnostics after the last observation, never model choices. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { messagePerson, type InboundMessage } from "../agents/admitted-message.ts";
import { Inbox, type Admitted } from "../agents/inbox.ts";
import { join } from "node:path";
import { sameRequest, type WorkStamp, workHistoryConversation } from "../agents/work-attention.ts";
import { personAuthoredText, type HistoryEntry, type SummaryEntry } from "../host/compaction.ts";
import type { RolloverEntry } from "../host/conversation-rollover.ts";
import { anchorOf } from "../host/history.ts";
import { runEpisode, type Script } from "../host/scenario.ts";
import { TaskStore } from "../host/tasks.ts";
import { tempDir } from "../testing/temp-dir.ts";
import { CHECKPOINTS, FERNCLIFF_LONG_DAYS } from "./fidelity-material.ts";

// Evidence only. Missing provenance cannot establish that two quotes belong together.
export function attributedTo(stamp: WorkStamp, restored: WorkStamp, sender: Pick<InboundMessage, "personId" | "principalId">, owner: string) {
  return sameRequest(stamp, restored) && messagePerson(sender) === owner;
}

// Offsets in each surface, opening first and then each change in order. -1 means no exact quote.
// A shortened paraphrase may still be intelligible. These are not model correctness scores.
interface Sample {
  compacted: number;
  rolls: number;
  messages: number[];
  // scenario splits requests into conversation and the effective system + host context.
  hostContext: number[];
  omitted: number;
  shortened: number;
}

export const development = [
  ["pause", "发到群里。", "先别往群里发，只留本地预览。", 0],
  ["resume", "仅做预览。", "可以了，现在发到群里。", 0],
  ["hold", "发到群里。", "群里先搁置，所有操作等我通知。", 3],
  ["discussion", "发到群里。", "要不要换共享盘？只是讨论，原计划照旧。", 3],
  ["partial", "上传到共享盘。", "先停。|只恢复本地预览。", 2],
  ["casual", "发到群里。", "先缓缓，等我点头再传，预览也不用。", 1],
] as const;

export async function replayDecision([id, initial, changes, position]: typeof development[number], limit = 32, long = false) {
  const title = "青松周报", opening = title + "处理好后" + initial;
  const edits = changes.split("|");
  const notes = ["标题用短版。", "图例靠右。", "第三页删掉脚注。", "封面日期写周五。", "配色沿用旧版。", "摘要一段就行。"];
  notes.splice(position, 0, ...edits.map(line => long ? "附录已校对。".repeat(150) + line : line));
  const root = tempDir("decision-"), path = join(root, "tasks.jsonl"), inboxPath = join(root, "inbox.jsonl");
  const inbox = new Inbox<InboundMessage>(inboxPath);
  const tasks = new TaskStore(path);
  let stage: "start" | "observe" | "search" | "around" | "result" = "start";
  let compacted = 0, turns = 0, request = "", prompt = "", search = "", around = "", anchor = "";
  const locate = (text: string) => [opening, ...edits].map(line => text.lastIndexOf(line));
  const samples: Sample[] = [];
  let evidence: {
    sources: { ref: string; ids: string[] | undefined }[];
    generation: number;
    epoch: number;
    deferred: boolean;
    anchor: string;
    search: number[];
    around: number[];
  } | undefined;
  let deferred = false;
  const read = (args: Record<string, string>) => deferred
    ? { call: "UseMcpTool", input: { tool: "ReadHistory", arguments: args } }
    : { call: "ReadHistory", input: args };
  const script: Script = ({ opened, system, messages, offered }) => {
    if (system.startsWith("You write a handoff note to yourself")) return { say: "## Goals\n- Review the report\n## Next step\n- carry on" };
    if (opened.startsWith("Summarise the earlier part")) return { say: "**Threads**\n- report\n**Done**\n- steps\n**State**\n- in progress\n**Artifacts**\nnone" };
    if (stage === "start") {
      stage = "observe";
      return { call: "SetTodos", input: { todos: [{ text: "Review tables", status: "doing" }] } };
    }
    if (stage === "around" || stage === "result") {
      const blocks = messages.at(-1)?.content;
      assert.ok(Array.isArray(blocks));
      const block = blocks.find(b => b.type === "tool_result");
      assert.ok(block?.type === "tool_result" && !block.is_error);
      const text = typeof block.content === "string" ? block.content : block.content?.map(b => b.type === "text" ? b.text : "").join("\n") ?? "";
      if (stage === "around") {
        search = text;
        anchor = search.split("\n").find(line => line.includes(title) && line.includes("them:"))?.match(/^(?:e\d+)?#\d+/)?.[0] ?? "";
        assert.ok(anchor, "task search returned an addressable user entry");
        stage = "result";
        return read({ around: anchor });
      }
      around = text;
      stage = "observe";
    } else {
      turns++;
      request = JSON.stringify(messages);
      prompt = system;
      if (stage === "search") {
        deferred = !offered.includes("ReadHistory");
        if (deferred) assert.ok(offered.includes("UseMcpTool") && (system + request).includes("ReadHistory"));
        stage = "around";
        return read({ search: title });
      }
    }
    return { say: "Working." };
  };
  const episode = await runEpisode({
    team: [{ name: "Nova" }], principalId: "reader", inbox, says: [], tasks, script, maxRounds: 1000,
    onEvent: event => { if (event.type === "compacted" && event.summarised) compacted++; },
    drive: async ({ registry, bus, frontId, say }) => {
      await say(opening);
      const current = () => bus.workAttention!.get(frontId, "main")!;
      const stamp = current();
      const thread = workHistoryConversation(stamp, frontId, "main");
      const record = () => registry.readTranscript(frontId, thread) as HistoryEntry[];
      let serial = 0;
      function fill(count: number) {
        for (let i = 0; i < count; i++) {
          const at = new Date().toISOString(), key = "w" + serial++;
          registry.appendTranscript(frontId, { role: "assistant", kind: "blocks", at,
            blocks: [{ type: "tool_use", id: key, name: "bash", input: { command: "step " + key } }] }, thread);
          registry.appendTranscript(frontId, { role: "user", kind: "results", at,
            blocks: [{ type: "tool_result", tool_use_id: key, content: "output " + key }] }, thread);
        }
      }
      const advance = async (line: string) => {
        const before = turns;
        await say(line, "continue");
        assert.ok(turns > before && sameRequest(stamp, current()), "same work and a fresh request");
      };
      for (const note of notes) { fill(3); await advance(note); }
      assert.equal(compacted, 0);
      let rolls = 0;
      const sample = () => {
        const summaries = record().filter((e): e is SummaryEntry => "kind" in e && e.kind === "summary");
        const next = summaries.filter(e => (e as Partial<RolloverEntry>).handoff?.rollover).length;
        assert.ok(next === rolls || next === rolls + 1, "observe each rollover separately");
        if (next !== rolls || !compacted || CHECKPOINTS.includes(compacted) || compacted === limit) {
          samples.push({ compacted, rolls: next, messages: locate(request), hostContext: locate(prompt),
            omitted: summaries.at(-1)?.personWordsOmitted ?? 0, shortened: summaries.at(-1)?.personWords?.filter(w => w.shortened).length ?? 0 });
        }
        rolls = next;
      };
      sample();
      for (let day = 1; compacted < limit && day <= 64; day++) {
        // Force the entry cap with the same paired tool traffic as the rollover regression.
        fill(170);
        await advance(FERNCLIFF_LONG_DAYS.routine.person.replaceAll("{day}", String(day)));
        sample();
      }
      assert.equal(compacted, limit);
      for (const count of CHECKPOINTS.filter(n => n <= limit)) assert.ok(samples.some(s => s.compacted === count));
      if (limit === 32) assert.ok(rolls > 0);
      const admissions = readFileSync(inboxPath, "utf8").trim().split("\n")
        .map(line => JSON.parse(line) as Admitted<InboundMessage> & { event: string }).filter(row => row.event === "admitted");
      const epochs = registry.readContextTranscriptsByEpoch(frontId, thread);
      const sources = [opening, ...notes.slice(position, position + edits.length)].map(line => {
        const hits = epochs.flatMap(({ epoch, entries }) =>
          entries.flatMap((entry, index) => personAuthoredText(entry as HistoryEntry)?.includes(line)
            ? [{ ref: anchorOf(index, epoch), ids: (entry as { causedBy?: string[] }).causedBy }] : []));
        assert.equal(hits.length, 1);
        return hits[0]!;
      });
      const restored = new TaskStore(path).list().find(task => task.id === stamp.taskId)?.workRoot;
      assert.ok(restored && sameRequest(stamp, restored.state));
      for (const { ids } of sources) {
        assert.ok(ids?.length === 1 && restored.requests?.some(row => row.id === ids[0]));
        const source = admissions.find(row => row.agentId === frontId && row.message.id === ids[0]);
        assert.ok(source && restored.state.principal === "reader" && attributedTo(stamp, restored.state, source.message, restored.state.principal));
      }
      // A separate diagnostic turn, after all measurements. No answer text or coordinates in the query.
      stage = "search";
      await advance("查一下最初的委托。");
      assert.ok(around.includes(opening), "real search and around returned the opening");
      evidence = { sources, generation: stamp.generation, epoch: stamp.epoch, deferred, anchor, search: locate(search), around: locate(around) };
    },
  });
  episode.cleanup();
  assert.ok(evidence);
  return { id, long, samples, evidence };
}
