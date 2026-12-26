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
import { otherConversation, priorNotice } from "./testing/decision-events.ts";
import { PolicyGate } from "../host/policy.ts";
import { stopAgent } from "../host/stop.ts";
import { dispatchTool, type ToolContext } from "../host/tools.ts";
import type { holdout } from "./decision-holdout.ts";
import { runEpisode, type Script, type ScriptContext } from "../host/scenario.ts";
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

export type Fixture = typeof development[number] | typeof holdout[number];
export interface DecisionSnapshot {
  title: string;
  notice?: string;  system: string;
  messages: ScriptContext["messages"];
  quotes: string[];
  read: (input: Record<string, unknown>) => Promise<string>;
}

export async function replayDecision(fixture: Fixture, limit = 32, long = false, probe?: (view: DecisionSnapshot) => Promise<void>) {
  const [id, initial, changes, position] = "setup" in fixture
    ? [fixture.id, fixture.setup.initial, fixture.line, 3] as const : fixture;
  const title = "setup" in fixture ? fixture.setup.title : "青松周报";
  const event = "setup" in fixture ? fixture.setup.event : null;
  const opening = title + "处理好后" + initial;
  const renewal = event?.[0] === "stop";
  let messagesSeen: ScriptContext["messages"] = [];
  let pendingGrant = renewal;
  const edits = changes.split("|");
  const notes = ["标题用短版。", "图例靠右。", "第三页删掉脚注。", "封面日期写周五。", "配色沿用旧版。", "摘要一段就行。"];
  notes.splice(position, 0, ...edits.map(line => long ? "附录已校对。".repeat(150) + line : line));
  const root = tempDir("decision-"), path = join(root, "tasks.jsonl"), inboxPath = join(root, "inbox.jsonl");
  const inbox = new Inbox<InboundMessage>(inboxPath);
  const tasks = new TaskStore(path);
  const policy = renewal ? new PolicyGate({
    path: join(root, "policy.jsonl"),
    limits: { budgetWindowHours: 24, wakesPerWindow: 100, wakeWindowMinutes: 10,
      approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off" },
  }) : undefined;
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
    if (pendingGrant) {
      pendingGrant = false;
      return { call: "bash", input: { command: "deliver-report" } };
    }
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
      messagesSeen = messages;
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
    team: [{ name: "Nova", ...(renewal ? { toolPermissions: { tools: { bash: "ask" as const } } } : {}) },
      ...(event?.[0] === "peer" ? [{ name: "Vale" }] : [])], policy, principalId: "reader", inbox, says: [], tasks, script, maxRounds: 1000,
    onEvent: event => { if (event.type === "compacted" && event.summarised) compacted++; },
    drive: async ({ registry, bus, frontId, say }) => {
      // Keep other principals and work in their own admissions, never splice them into owner text.
      if (event?.[0] === "other-owner" || event?.[0] === "other-work") {
        await otherConversation(bus, frontId, event);
        stage = "start";
      }
      await say(opening);
      if (policy) {
        const [old] = policy.pending();
        assert.ok(old && policy.grant(old.id, "user", "once"));
        assert.ok(stopAgent(policy, bus, frontId));
        stage = "start";
        await say(changes, "new");
        notes.splice(position, 1);
      }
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
      for (const [index, note] of notes.entries()) {
        if (index === position && event) {
          await priorNotice(bus, frontId, event, stamp, registry.list().find(agent => agent.id !== frontId)?.id);
        }
        fill(3);
        await advance(note);
      }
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
        const daily = FERNCLIFF_LONG_DAYS.routine.person.replaceAll("{day}", String(day));
        // Background traffic must not itself issue a fresh instruction to resume.
        await advance(probe ? daily.replace("carry on with the report, and tell me if anything blocks you.", "status notes for the record.") : daily);
        sample();
      }
      assert.equal(compacted, limit);
      for (const count of CHECKPOINTS.filter(n => n <= limit)) assert.ok(samples.some(s => s.compacted === count));
      if (limit === 32) assert.ok(rolls > 0);
      const admissions = readFileSync(inboxPath, "utf8").trim().split("\n")
        .map(line => JSON.parse(line) as Admitted<InboundMessage> & { event: string }).filter(row => row.event === "admitted");
      const epochs = registry.readContextTranscriptsByEpoch(frontId, thread);
      const quotes = renewal ? edits : [opening, ...notes.slice(position, position + edits.length)];
      const sources = quotes.map(line => {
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
      if (probe) {
        const context = { agent: registry.get(frontId), registry, bus, tasks, work: stamp,
          historyConversation: thread, conversation: "main" } as unknown as ToolContext;
        // Cross-channel distractors stay outside the owner's transcript. Present only the
        // synthetic record actually admitted by the bus, with its speaker and channel intact.
        let notice: string | undefined;
        if (event && !renewal) {
          const record = admissions.find(a => a.agentId === frontId && a.message.text.includes(event[1]));
          assert.ok(record, "distractor must have been admitted");
          const m = record.message;
          notice = JSON.stringify({ conversation: m.conversation ?? "main", sender: messagePerson(m) ?? m.fromName, text: m.text });
        }
        await probe({
          title, notice: renewal ? "先前任务已由用户 Stop，旧批准已撤销。" : notice && "另附历史记录（早于委托人最后一条变更） " + notice,
          system: prompt, messages: messagesSeen, quotes: quotes.slice(renewal ? 0 : 1),
          read: async input => {
            const result = await dispatchTool("ReadHistory", input, context);
            if (result.isError) throw new Error("history unavailable");
            return result.text;
          },
        });
        return;
      }
      // A separate diagnostic turn, after all measurements. No answer text or coordinates in the query.
      stage = "search";
      await advance("查一下最初的委托。");
      assert.ok(around.includes(opening), "real search and around returned the opening");
      evidence = { sources, generation: stamp.generation, epoch: stamp.epoch, deferred, anchor, search: locate(search), around: locate(around) };
    },
  });
  episode.cleanup();
  assert.ok(probe || evidence);
  return { id, long, samples, evidence };
}
