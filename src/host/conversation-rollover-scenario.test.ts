/**
 * A conversation that never goes idle, on the real stack with a scripted model (docs/43): compacted
 * until its summary has been folded as often as one may be, then given a new stretch by the host.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { workHistoryConversation, workStateConversation } from "../agents/work-attention.ts";
import { toDisplayEntries } from "../web/transcript.ts";
import { answerApproval } from "../web/approval-answer.ts";
import { activeWindow, type HistoryEntry, MAX_SUMMARY_GENERATIONS, summaryEntry, type SummaryEntry } from "./compaction.ts";
import { PolicyGate } from "./policy.ts";
import { runEpisode, type Script } from "./scenario.ts";
import { carriedBy } from "./summary-carry.ts";
import { TaskStore } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

// ── 2026-12-03, the main conversation that was compacted 71 times (INV-2642, docs/117 §3.2) ────────
//
// A main conversation that always had something to do was summarised 71 times, each summary made of the one
// before; the context steward and `/new` both refused it, so it had nowhere else to go. What the person had asked
// for on the first day was no longer something the agent could say anything about. The bound on folding stops the
// wear (INV-2636); this is where the conversation goes once it is reached: one handoff written from the record,
// in place of the worn summary, and everything kept outside the transcript left exactly where it was.

const DAY_ONE = "Here is the first-day task: draft the Q1 report outline, in metric units throughout because the board reads metric.";
const QUESTION = "Which quarter's figures should the outline use?";
const ROW = "continued from a handoff the host wrote";

test("a conversation compacted to the bound is given one handoff written from the record, and its todos, checkpoints, plan, waiting work and open question are where they were (INV-2642)", { timeout: 120_000 }, async () => {
  const dir = tempDir("agentbox-rollover-");
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  const at = "2026-12-01T08:00:00.000Z";
  // A long stretch of work between two things the person says: tool rounds, the bulk of any long record.
  const work = (from: number): HistoryEntry[] =>
    Array.from({ length: 170 }, (_, i) => from + i).flatMap(i => [
      { role: "assistant" as const, kind: "blocks" as const, at, blocks: [{ type: "tool_use" as const, id: `w${i}`, name: "bash", input: { command: `step ${i}` } }] },
      { role: "user" as const, kind: "results" as const, at, blocks: [{ type: "tool_result" as const, tool_use_id: `w${i}`, content: `output ${i}` }] },
    ]);
  const note = (n: number) => [
    "## Goals", "- Draft the Q1 report outline, the first-day task [e0#0]",
    "## Constraints and preferences", "- metric units throughout",
    "## Progress", `- HANDOFF-${n}: sections one and two are drafted`,
    "## Decisions", "- metric, because the board reads metric [e0#0]",
    "## Facts to keep", "(none)",
    "## Open threads", "- sections three and four",
    "## Next step", "- draft section three",
    "## Where to look", "- the request is at [e0#0]; nothing is at [e9#9]",
  ].join("\n");
  const writerRead: string[] = [], turns: { last: string; all: string; chars: number }[] = [];
  let summaries = 0, opening = 0, asked = false;
  const script: Script = ({ opened, system, messages }) => {
    if (system.startsWith("You write a handoff note to yourself")) { writerRead.push(opened); return { say: note(writerRead.length) }; }
    if (opened.startsWith("Summarise the earlier part")) { summaries += 1; return { say: `**Threads**\n- SUMMARY-${summaries} of the outline work\n**Done**\n- steps\n**State**\n- in progress\n**Artifacts**\nnone` }; }
    const last = JSON.stringify(messages.at(-1) ?? ""), all = system + JSON.stringify(messages);
    if (!last.includes("tool_result")) turns.push({ last, all, chars: all.length });
    // The first day: a plan, a todo list and a checkpoint, kept outside the transcript by the tools that own them.
    if (opening < 3 && (last.includes("first-day task") || opening > 0)) {
      opening += 1;
      if (opening === 1) return { call: "SetPlan", input: { plan: "1. Outline the Q1 report\n2. Draft sections one to four" } };
      if (opening === 2) return { call: "SetTodos", input: { todos: [{ text: "Draft sections one and two", status: "done" }, { text: "Draft sections three and four", status: "doing" }] } };
      return { call: "Checkpoint", input: { name: "outline", value: "sections one and two are in /home/box/work/q1/outline.md", partial: true } };
    }
    if (last.includes("ask me what you need") && !asked) { asked = true; return { call: "AskUser", input: { question: QUESTION, default: "Use metric units." } }; }
    return { say: "Working on it." };
  };

  const result = await runEpisode({
    team: [{ name: "Nova" }], says: [], script, tasks, maxRounds: 1_000,
    drive: async ({ registry, bus, frontId, say }) => {
      await say(DAY_ONE);
      const stamp = bus.workAttention!.get(frontId, "main");
      assert.ok(stamp, "the person's request is work the host is holding");
      const thread = workHistoryConversation(stamp, frontId, "main"), scope = workStateConversation(stamp, "main");
      const record = () => registry.readTranscript(frontId, thread) as (SummaryEntry | HistoryEntry)[];
      const summariesOf = (entries: readonly HistoryEntry[]) => entries.filter((entry): entry is SummaryEntry & { handoff?: { rollover?: boolean } } => "kind" in entry && entry.kind === "summary");
      const handoffs = () => summariesOf(record()).filter(entry => entry.handoff?.rollover === true);
      /** The person explicitly continues the same request after enough work to compact it. */
      const worked = async (line: string) => {
        for (const entry of work(record().length)) registry.appendTranscript(frontId, entry, thread);
        await say(line, "continue");
        assert.equal(bus.workAttention!.get(frontId, "main")?.id, stamp.id, "the same request spans every stretch");
      };
      /**
       * What a conversation keeps outside its transcript. The turn that follows is the person speaking, which
       * moves the work's own bookkeeping as any message does, so the work is read by what a new stretch could
       * have broken: which work it is, its version, that it is still held, and that there is still one of it.
       */
      const held = () => ({
        state: registry.readDurableState(frontId, scope),
        board: tasks.list().map(task => [task.id, task.status, task.title, task.workRoot?.state.id, task.workRoot?.state.generation, task.workRoot?.state.epoch, task.workRoot?.state.status]),
        work: (({ id, generation, epoch, status, conversation }) => ({ id, generation, epoch, status, conversation }))(bus.workAttention!.get(frontId, "main")!),
        context: registry.contextStore(frontId, "main").current(),
      });

      for (let pass = 1; pass < MAX_SUMMARY_GENERATIONS; pass++) await worked(`Day ${pass + 1}: carry on.`);
      await worked(`Day ${MAX_SUMMARY_GENERATIONS + 1}: carry on, and ask me what you need.`);
      assert.equal(summaries, MAX_SUMMARY_GENERATIONS, "the conversation was compacted once per day");
      assert.equal((activeWindow(record())[0] as SummaryEntry).replaced?.generation, MAX_SUMMARY_GENERATIONS, "and its summary has now been folded as often as one may be");
      assert.equal(writerRead.length, 0, "no handoff before that");

      const before = held(), recordBefore = record(), pageBefore = registry.readTranscript(frontId);
      assert.deepEqual([before.state.todos?.length, before.state.checkpoints?.length, before.state.plan !== undefined], [2, 1, true], "a plan, two todos and a checkpoint are kept outside the transcript");
      assert.deepEqual([before.work.status, bus.workAttention!.get(frontId, "main")?.reason], ["waiting", "waiting for confirmation"], "and the work is held open on the question the agent asked");
      await say("Before you go on: where does the first-day task stand, and what is still open?", "continue");

      // One handoff, written by the host before the model was asked anything about the new message.
      assert.equal(writerRead.length, 1, "the turn after the bound opened a new stretch: one handoff was written");
      assert.equal(summaries, MAX_SUMMARY_GENERATIONS, "and nothing was folded again to make it");
      assert.match(writerRead[0]!, /\[e0#0\] [^\n]* the person: Here is the first-day task: draft the Q1 report outline/, "its writer read the record: the first day's request, word for word, under the label ReadHistory resolves");
      assert.doesNotMatch(writerRead[0]!, /SUMMARY-\d|summarises entries/, "and no summary of it");
      const [handoff] = handoffs();
      assert.ok(handoff && handoffs().length === 1);
      assert.equal(activeWindow(record())[0], handoff, "the handoff stands where the worn summary stood");
      assert.deepEqual([handoff.covers, handoff.replaced?.generation, carriedBy(handoff).length], [1, 1, 0], "in its place, counted as one account of the record, carrying no summary");
      assert.match(handoff.text, /HANDOFF-1: sections one and two are drafted/);
      assert.match(handoff.text, /your todo list has 1 of 2 still open; your checkpoints \(outline\) are kept/, "it points at what is kept outside the transcript and copies none of it");
      assert.doesNotMatch(handoff.text, /Draft sections three and four|e9#9/, "neither a todo's text nor a label that points at nothing");

      // What the agent was sent to answer "where does the first-day task stand".
      const answered = turns.at(-1)!;
      assert.match(answered.last, /where does the first-day task stand/);
      assert.match(answered.all, /The host started a new stretch of this conversation here/, "the request opens from the handoff");
      assert.match(answered.all, /\[e0#0 · [^\]]*\] Here is the first-day task: draft the Q1 report outline, in metric units throughout because the board reads metric\./, "with the first day's request in the person's own words");
      for (const [what, pattern] of [["plan", /2\. Draft sections one to four/], ["open todo", /Draft sections three and four/], ["checkpoint", /sections one and two are in \/home\/box\/work\/q1\/outline\.md/], ["task", /Here is the first-day task/]] as const) {
        assert.match(answered.all.slice(0, answered.all.indexOf('[{"role"')), pattern, `the ${what} is in the prompt, where every turn has it`);
      }
      assert.ok(answered.all.includes(QUESTION), "the question it had asked is still in front of it, as it was asked");
      assert.doesNotMatch(answered.all, new RegExp(`SUMMARY-|generation ${MAX_SUMMARY_GENERATIONS + 1}`), "and no summary of a summary is");

      // Nothing kept outside the transcript moved, and nothing already on record was rewritten.
      assert.deepEqual(held(), before, "the plan, todos and checkpoints are exactly as they were; the board holds the same one task, the same work is still held, and the context version did not move");
      assert.deepEqual(record().slice(0, recordBefore.length), recordBefore, "the earlier stretch is all still on record, where ReadHistory, search and export read it");
      const page = registry.readTranscript(frontId);
      assert.deepEqual(page.slice(0, pageBefore.length), pageBefore, "and so is what the page reads");
      const rows = toDisplayEntries(page, [{ id: frontId, name: "Nova" }]) as { kind: string; label?: string; text?: string; role?: string }[];
      const row = rows.filter(entry => entry.label === ROW);
      assert.deepEqual(row.map(entry => [entry.kind, /HANDOFF-1/.test(entry.text ?? "")]), [["trigger", true]], "the page shows one line where the handoff was written, which opens to it");
      assert.ok(rows.findIndex(entry => entry.role === "user" && entry.text === DAY_ONE) < rows.indexOf(row[0]!), "in the same conversation as the first day, not a new one");

      // It goes on from there as any conversation does: no second handoff until the bound is reached again.
      const first = answered.chars;
      await say("Good. Carry on with section three.", "continue");
      assert.equal(writerRead.length, 1, "the next turn opens nothing");
      for (let pass = 2; pass <= MAX_SUMMARY_GENERATIONS; pass++) await worked(`Day ${MAX_SUMMARY_GENERATIONS + pass}: carry on.`);
      assert.equal(writerRead.length, 1, "nor does any turn before the summary is at the bound again");
      await say("A week on: where does the first-day task stand?", "continue");
      assert.equal(writerRead.length, 2, "then one more, once");
      assert.doesNotMatch(writerRead[1]!, /SUMMARY-\d|HANDOFF-1|new stretch of this conversation/, "written from the record again, not from the handoff before it");
      const later = turns.at(-1)!;
      assert.match(later.all, /\] Here is the first-day task: draft the Q1 report outline/, "a week on the first day's request is still there word for word");
      assert.match(later.all, /HANDOFF-2/);
      assert.doesNotMatch(later.all, /HANDOFF-1|SUMMARY-/, "and the handoff before it is not, nor any summary");
      const BOUND = 80_000;
      assert.ok(first < BOUND && later.chars < BOUND, `a request that opens from a handoff is under a fixed size: ${first} characters after the first, ${later.chars} after the second`);
      assert.ok(later.chars < first + 2_000, "and the second is no larger than the first: nothing accumulates from stretch to stretch");
      assert.deepEqual(summariesOf(record()).filter(entry => (entry.replaced?.generation ?? 0) > MAX_SUMMARY_GENERATIONS || carriedBy(entry).length > 0), [], "no entry on record is a summary folded past the bound, and none carries another");
      assert.deepEqual(held(), before, "after a second stretch too");
    },
  });
  try { assert.deepEqual(result.score.refusals, []); } finally { result.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

// An approval a person has not answered is kept by the gate, and its turn has ended (INV-2686): nothing in the
// transcript holds it. A new stretch replaces what the agent reads of that transcript, so this is what it could lose:
// the card, the answer's way back to the agent, or the one-time grant spent twice.
test("an approval waiting when the conversation is given a new stretch still waits after it, can be answered, and the call it allows runs once (INV-2642)", { timeout: 60_000 }, async () => {
  const dir = tempDir("agentbox-rollover-approval-");
  const policy = new PolicyGate({ path: join(dir, "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off" } });
  let cards = 0, handoffs = 0, asked = false, retried = false;
  policy.onApprovalRequested = () => { cards += 1; };
  const command = "echo sent > /home/box/work/sent.txt";
  const script: Script = ({ system, messages }) => {
    if (system.startsWith("You write a handoff note to yourself")) { handoffs += 1; return { say: "## Goals\n- write sent.txt once the person allows it\n## Next step\n- wait for the answer" }; }
    const last = JSON.stringify(messages.at(-1) ?? "");
    if (last.includes("tool_result")) return { say: retried ? "Written." : "I asked for your approval to write the file." };
    if (last.includes("Write the sent file") && !asked) { asked = true; return { call: "bash", input: { command } }; }
    if (last.includes("from the host") && last.includes("NOT executed") && !retried) { retried = true; return { call: "bash", input: { command } }; }
    return { say: "Working on it." };
  };
  const result = await runEpisode({
    team: [{ name: "Nova", toolPermissions: { tools: { bash: "ask" } } }], says: [], script, policy,
    drive: async ({ registry, bus, frontId, files, say }) => {
      await say("Write the sent file.");
      const [waiting] = policy.pending();
      assert.ok(waiting && policy.pending().length === 1 && !files.has("/home/box/work/sent.txt"), "the call is held for a person, and the turn that asked has ended");

      // The conversation reaches its bound while the card is on the screen: the summary at its head has been folded as often as one may be.
      const thread = workHistoryConversation(bus.workAttention!.get(frontId, "main")!, frontId, "main");
      const length = registry.readTranscript(frontId, thread).length;
      registry.appendTranscript(frontId, summaryEntry("WORN paraphrase of a paraphrase", length, new Date(), { from: 0, to: length, generation: MAX_SUMMARY_GENERATIONS }), thread);
      await say("Carry on with the rest while I look at that.");
      assert.equal(handoffs, 1, "the next turn opened a new stretch");
      assert.deepEqual([policy.pending().map(item => item.id), cards, files.has("/home/box/work/sent.txt")], [[waiting.id], 1, false], "the same approval still waits, nothing asked again and nothing run");

      // The person answers on the page's path (approval-answer.ts): the grant, and the line that tells the agent.
      const answered = answerApproval({ policy, parked: () => false, deliverSystem: (agentId, text, conversation, work) => { bus.deliverSystem(agentId, text, conversation, work); } },
        { id: waiting.id, allow: true, scope: "once", decider: "user:chris" });
      assert.equal(answered, true, "the Allow lands");
      await bus.idle();
      assert.equal(files.get("/home/box/work/sent.txt"), "sent", "the agent heard the answer in the new stretch and ran the call");
      const record = registry.readTranscript(frontId, thread) as { kind?: string; blocks?: { type: string; id?: string; tool_use_id?: string; is_error?: boolean; input?: { command?: string } }[] }[];
      const calls = record.flatMap(entry => entry.blocks ?? []).filter(block => block.type === "tool_use" && block.input?.command === command).map(block => block.id);
      const ran = record.flatMap(entry => entry.blocks ?? []).filter(block => block.type === "tool_result" && calls.includes(block.tool_use_id) && block.is_error !== true);
      assert.deepEqual([calls.length, ran.length, cards, policy.pending().length], [2, 1, 1, 0], "asked once and run once: the held call and its one allowed retry, no second card");
    },
  });
  try { assert.equal(retried, true); } finally { result.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});
