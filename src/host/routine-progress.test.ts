import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { historicalState, routinePolicy } from "./routine-authority.ts";
import { nearCompaction, progressReminder } from "./routine-progress.ts";
import { renderDurableBlocks, withCheckpoint } from "./durable.ts";
import { DEFAULT_POLICY, estimateRequestTokens } from "./compaction.ts";
import { Orchestrator } from "./orchestrator.ts";
import { heartbeatSlug, standingDir } from "./standing.ts";
import { fakeModel } from "./testing/fake-model.ts";

useTempDirCleanup();

test("progress follows the bound agent, Box and exact routine, even when policy changes or ordinary notes rotate", async () => {
  const registry = new AgentRegistry(tempDir("progress-"));
  const agent = registry.create({ name: "Mia" }).id;
  const policy = (id = agent, box = "b", routineSlug = "weekly", tool = "read_file") =>
    routinePolicy({ state: "taken", routineSlug, toolScope: [tool] }, id, box, {});
  const old = await policy(), current = await policy(agent, "b", "weekly", "list_dir");
  assert.ok(old.progressScope);
  assert.equal(old.progressScope, current.progressScope);
  assert.notEqual(old.stamp.generation, current.stamp.generation);
  const value = "cursor 000123, receipt 0003 pending";
  const note = { name: "progress", value, partial: true, at: "2000-01-01T00:00:00.000Z", policyGeneration: old.stamp.generation };
  const thread = "routine/weekly";
  registry.writeCheckpoints(agent, [{...note, progressScope: old.progressScope}], thread);
  const read = (scope?: string) => registry.readDurableState(agent, thread, scope);
  for (const other of [undefined, await policy("other"), await policy(agent, "other"), await policy(agent, "b", "Weekly")]) {
    assert.equal(read(other?.progressScope).checkpoints, undefined);
  }
  for (let i = 0; i < 25; i++) {
    registry.writeCheckpoints(agent, withCheckpoint(read().checkpoints, { ...note, name: "tick" + i, value: String(i) }), thread);
  }
  registry.writeCheckpoints(agent, withCheckpoint(read().checkpoints, {...note, value: "unbound"}), thread);
  assert.equal(read().checkpoints?.at(-1)?.value, "unbound");
  const state = historicalState(read(current.progressScope), current.stamp.generation);
  assert.equal(state.checkpoints?.[0]?.value, value);
  assert.ok(state.checkpoints?.[0]?.policyLabel?.includes(old.stamp.generation));
  const shown = renderDurableBlocks({ ...state, plan: "Review" });
  assert.ok(shown.indexOf(value) < shown.indexOf("Review"));
  assert.ok(!shown.includes("unbound"));
});

test("a routine can checkpoint before compaction and see its exact note after a lossy summary without a separate turn", async t => {
  const dir = tempDir("routine-pressure-");
  const previous = { ...DEFAULT_POLICY }, home = process.env.AGENTBOX_HOME, trigger = process.env.AGENTBOX_COMPACT_AT_TOKENS;
  t.after(() => {
    Object.assign(DEFAULT_POLICY, previous);
    if (home === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = home;
    if (trigger === undefined) delete process.env.AGENTBOX_COMPACT_AT_TOKENS; else process.env.AGENTBOX_COMPACT_AT_TOKENS = trigger;
  });
  assert.equal(nearCompaction(69, 100), false);
  assert.equal(nearCompaction(100, 100), false);
  process.env.AGENTBOX_HOME = dir;
  process.env.AGENTBOX_COMPACT_AT_TOKENS = "8000";
  DEFAULT_POLICY.triggerTokens = 8000;
  DEFAULT_POLICY.keepTailTokens = 2000;
  const registry = new AgentRegistry(join(dir, "agents"));
  const agent = registry.create({name:"Nova"});
  const standing = standingDir(registry.dirFor(agent.id));
  mkdirSync(standing, {recursive:true});
  writeFileSync(join(standing, "HEARTBEAT.md"), "- [ ] Review records\n");
  const slug = heartbeatSlug(agent.id);
  let rounds = 0, hints = 0, summaries = 0, recovered = false;
  const answer = (params: Anthropic.MessageCreateParams, content: Anthropic.ContentBlockParam[], stop: Anthropic.Message["stop_reason"]) => {
    const estimate = estimateRequestTokens({ messages: params.messages, system: typeof params.system === "string" ? [{text: params.system}] : params.system ?? [], tools: params.tools ?? [] });
    return {id: "r", type:"message", model:"test", role:"assistant", content, stop_reason: stop, stop_sequence: null, usage:{input_tokens:estimate.total,output_tokens:10}} as Anthropic.Message;
  };
  const mark = "receipt 00042 awaiting confirmation";
  let initial = "", rebuilt = "";
  const client = fakeModel(({params}) => {
    const shown = JSON.stringify([params.messages, params.system]);
    if (!initial) initial = shown;
    if (shown.includes("LIMITED_SUMMARY")) rebuilt = shown;
    if (shown.includes("LIMITED_SUMMARY") && shown.includes("**progress**") && shown.includes(mark)) recovered = true;
    if (++rounds > 28 || recovered) return answer(params, [{type:"text", text:"Finished."}], "end_turn");
    const last = JSON.stringify(params.messages.at(-1));
    const hint = [true,false].some(chinese => last.includes(JSON.stringify(progressReminder(chinese)).slice(1,-1)));
    if (hint) {
      hints++;
      host.outboxDrafts.record({
        id: "ob-12345678", agentId: agent.id, agentName: "Nova", conversation: "main", kind: "message", body: "hidden-body",
        target: "hidden-chat", why: "hidden-reason", approvalId: "approval",
        routine: { slug, boxId: registry.boxOf(agent.id).id, contentHash: "v1", reason: "no_grant",
          declaration: { action: "send_message", channel: "chat", target: "hidden-chat" } },
      });
    }
    const input = hint ? {name:"progress",value:mark} : {name:"intermediate", value: String(rounds) + "section ".repeat(220)};
    return answer(params, [{type:"tool_use", id:"call"+rounds,name:"Checkpoint",input}], "tool_use");
  }, {create: ({params}) => {
    summaries++;
    return answer(params, [{type:"text",text:"**Threads**\n- LIMITED_SUMMARY\n**Done**\n- some reads\n**State**\n- continue review\n**Artifacts**\n- transcript"}], "end_turn");
  }});
  const host = new Orchestrator({registry,useBox:false,inbox:null,mcp:null,hooks:null,extensions:null,client});
  t.after(() => host.scheduler.stop());
  assert.deepEqual(await host.scheduler.runNow(slug), {ok:true});
  for (let i = 0; i < 500 && host.scheduler.runs(slug)[0]?.outcome === "running"; i++) await new Promise(resolve => setTimeout(resolve, 10));
  await host.settle();
  assert.match(initial, /## Current host records/);
  assert.doesNotMatch(initial, /ob-12345678/);
  assert.match(rebuilt, /awaiting approval=1 .*ob-12345678/);
  assert.doesNotMatch(rebuilt, /hidden-(body|chat|reason)/);
  assert.deepEqual({hints, summaries, recovered}, {hints:1,summaries:1,recovered:true});
});
