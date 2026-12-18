import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A goal that is `active` is never left with nothing running and nothing arranged to run (docs/74 §3.6, INV-2659).
 *
 * The episode that went wrong: Nova asked for an approval in its main conversation and the person
 * did not answer; in a private chat the same person gave Nova a goal. The goal sat `active` and
 * never took a step, because any pending approval of the agent held it — and when that approval
 * was settled without a turn (it expired), nothing looked at the goal again. The second half is
 * the same hole from another side: a continuation the wake gate refused was dropped, so the goal
 * waited for some unrelated turn to end.
 *
 * On the real stack — bus, turns, task board, goal loop, the policy gate with a clock the test
 * moves — with the model scripted.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { conversationIdFor } from "../agents/registry.ts";
import { ChannelManager, type InboundMessage as ChannelMessage } from "../channels/manager.ts";
import { replyForMessage } from "./reply.ts";
import { approvalsHolding, openTurnsOf } from "./approval-wait.ts";
import { GoalLoop, goalWakeGate } from "./goal-loop.ts";
import { goalCommand } from "./goal-mode.ts";
import { PolicyGate } from "./policy.ts";
import { StepLedger, TurnLedger } from "./resume.ts";
import { runEpisode } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

async function settled(predicate: () => boolean, what: string, ms = 5_000): Promise<void> {
  const until = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > until) throw new Error(`did not happen in time: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

test("a goal keeps moving while another conversation's approval waits and the teammate wake window is full", async () => {
  const dir = tempDir("agentbox-goal-held-scenario-");
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  const turns = new TurnLedger(join(dir, "turns.jsonl"));
  const steps = new StepLedger(join(dir, "steps.jsonl"));
  const clock = Date.parse("2026-12-03T09:00:00Z");
  const policy = new PolicyGate({
    path: join(dir, "policy.jsonl"), now: () => new Date(clock),
    limits: { budgetWindowHours: 24, wakesPerWindow: 1, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off" },
  });
  const told: string[] = [];
  let continuations = 0;
  const result = await runEpisode({
    team: [{ name: "Nova", toolPermissions: { tools: { bash: "ask" } } }], says: [], tasks, policy, turns,
    goalLoop: ({ bus, registry }) => new GoalLoop({
      tasks, modelRecoveryRoot: registry.root,
      agentName: id => registry.tryGet(id)?.profile.name,
      bus,
      // The host's rule (orchestrator.ts): only an approval a turn in this conversation is parked on holds it.
      busy: (agentId, conversation) => approvalsHolding(openTurnsOf(turns, steps), agentId, conversation, policy.pending()).map(() => "an approval"),
      wakeGate: agentId => goalWakeGate(policy, agentId, "Nova", false),
      durableState: (agentId, conversation) => registry.readDurableState(agentId, conversation),
      notify: async (_task, text) => { told.push(text); },
      log: () => {},
      now: () => new Date(clock),
      // Real timers, shortened: the loop's delays are for people, not for a test.
      schedule: (fn, ms) => { const timer = setTimeout(fn, Math.min(ms, 10)); return { cancel: () => clearTimeout(timer) }; },
    }),
    script: ({ messages }) => {
      const all = JSON.stringify(messages);
      const latest = JSON.stringify(messages.at(-1)?.content ?? "");
      if (/Goal t\d+ is pausing: the continuation limit is reached/.test(all) && /\[last round\]/.test(latest)) return { say: "草稿已写两段，结论还未完成。" };
      if (/Continue working toward goal t\d+/.test(latest)) { continuations++; return { call: "write_file", input: { path: `/home/box/work/q3-${continuations}.md`, content: `part ${continuations}` } }; }
      if (/Continue working toward goal t\d+/.test(all)) return { say: "写了一段。" };
      if (/清理临时目录/.test(all)) return /"name":"bash"/.test(all) ? { say: "等你批准。" } : { call: "bash", input: { command: "rm -rf /home/box/work/tmp" } };
      return { say: "好，清单稍后补。" };
    },
    drive: async ({ bus, registry, frontId }) => {
      // The main conversation: Nova asks, the person does not answer, the turn ends.
      bus.sendFromUser(frontId, "清理临时目录", fixtureAdmission());
      await bus.wake(frontId); await bus.idle();
      assert.equal(policy.pending().length, 1, "an approval is waiting in the main conversation");

      const key = "feishu:private-held";
      const conversation = conversationIdFor(key);
      let receive!: (message: ChannelMessage) => Promise<string | undefined>;
      const manager = new ChannelManager({
        mayDrive: () => true, log: () => {},
        goal: { command: input => goalCommand({ tasks, mayUse: () => true, contextMode: () => "normal", blockers: () => [] }, { agentId: frontId, conversation, requester: "principal-user", operationId: input.operationId, privateChat: input.privateChat, text: input.text, chatKey: key }) },
        ask: async (_name, text, _identity, _chat, _progress, _thread, _task, _interim, _stream, origin) => {
          bus.sendFromUser(frontId, text, fixtureAdmission({ conversation, steerable: false, messageId: origin!.messageId }));
          await bus.runExclusive(frontId, { userDriven: true, conversation });
          return replyForMessage(registry.readTranscript(frontId, conversation), origin!.messageId);
        },
      });
      manager.register({ name: "feishu", start: async handler => { receive = handler; }, stop() {}, send: async () => undefined }, true, "test");
      manager.start(); await new Promise(resolve => setImmediate(resolve));
      try {
        await receive({ identity: "feishu:user", chatKey: key, privateChat: true, senderLabel: "user", text: "/goal 写一份 Q3 草稿", messageId: "held-1" });
        // The request in the main conversation is on the board too; the goal is the task with a pursuit.
        const goal = () => tasks.list().find(task => task.pursuit !== undefined)!;
        tasks.setPursuit(goal().id, p => ({ ...p, limits: { ...p.limits, continuations: 2 } }), "two productive slices are allowed");
        const peer = { kind: "wake", agentId: frontId, agentName: "Nova", targetId: "peer", targetName: "Peer" } as const;
        assert.equal(policy.check(peer).allow, true);
        assert.equal(policy.check(peer).allow, false, "the next peer wake is already refused");

        await settled(() => told.length > 0, "the goal's final report, without the teammate window clearing");
        assert.equal(continuations, 2);
        assert.equal(goal().pursuit!.pausedReason, "continuations");
        assert.match(told[0]!, /^草稿已写两段，结论还未完成。[\s\S]*不会自动重试/);
        assert.equal(policy.check(peer).allow, false, "the final report did not reset the peer limit");
        assert.equal(policy.pending().length, 1, "nobody answered the approval: it did not have to clear for the goal to move");
      } finally {
        for (const task of tasks.list()) if (task.pursuit !== undefined) tasks.setPursuit(task.id, p => ({ ...p, status: "paused", pausedReason: "person" }), "the episode is over");
        await bus.idle();
        manager.stop();
      }
    },
  });
  result.cleanup(); rmSync(dir, { recursive: true, force: true });
});
