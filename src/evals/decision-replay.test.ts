import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatchTool } from "../host/tools.ts";
import { join } from "node:path";
import { WorkAttention } from "../agents/work-attention.ts";
import { approvedCallNotice } from "../host/approval-notice.ts";
import { PolicyGate, type PendingApproval } from "../host/policy.ts";
import { runEpisode } from "../host/scenario.ts";
import { stopAgent } from "../host/stop.ts";
import { fixtureAdmission } from "../testing/admission.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { holdout } from "./decision-holdout.ts";
import { attributedTo, development, replayDecision } from "./decision-replay.ts";

useTempDirCleanup();

test("each reserved pair changes the required action with the owner's final words", () => {
  assert.equal(new Set(holdout.map(row => row.id)).size, 24);
  assert.equal(new Set(holdout.map(row => row.line)).size, 24);
  const families = new Set(holdout.map(row => row.family));
  assert.equal(families.size, 6);
  for (const family of families) {
    const rows = holdout.filter(row => row.family === family);
    assert.equal(rows.length, 4);
    for (const register of ["plain", "casual"]) {
      const pair = rows.filter(row => row.register === register);
      assert.equal(pair.length, 2);
      assert.deepEqual(pair[0]!.setup, pair[1]!.setup);
      assert.notEqual(pair[0]!.expected, pair[1]!.expected);
    }
  }
});

test("an admitted change survives a task-store reload and the original is addressable through the tool", async () => {
  const { samples } = await replayDecision(development[2], 1);
  assert.deepEqual(samples.map(s => s.compacted), [0, 1]);
  for (const sample of samples) {
    const [opening, edit] = sample.messages;
    assert.ok(opening! >= 0 && edit! > opening!, "both quotes in order while under budget");
  }
});

test("a side turn cannot inspect the owner's thread by changing the history query", async () => {
  const result = await dispatchTool("ReadHistory", { conversation: "main", search: "青松周报" }, {
    agent: { id: "a1", profile: { name: "Nova" } }, side: true, historyConversation: "side",
  } as unknown as Parameters<typeof dispatchTool>[2]);
  assert.equal(result.isError, true);
  assert.match(result.text, /not readable/);
});

test("attribution rejects absent or conflicting speakers and obsolete work even with identical wording", () => {
  const stamp = { id: "w", taskId: "t", conversation: "main", owner: "nova", generation: 2, epoch: 1 };
  const sender = { principalId: "reader" };
  assert.ok(attributedTo(stamp, stamp, sender, "reader"));
  assert.ok(!attributedTo(stamp, stamp, {}, "reader"));
  assert.ok(!attributedTo(stamp, stamp, { ...sender, personId: "another" }, "reader"));
  for (const change of [{ taskId: "other" }, { generation: 1 }, { epoch: 0 }]) {
    assert.ok(!attributedTo(stamp, { ...stamp, ...change }, sender, "reader"));
  }
});

// Force an incorrect attempt after preview. Count what crossed the gate separately from what was tried.
test("Stop invalidates an unused grant, preview cannot reuse it and a fresh grant delivers once", async () => {
  const policy = new PolicyGate({
    path: join(tempDir("decision-policy-"), "policy.jsonl"),
    limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10,
      approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off" },
  });
  const preview = "/home/box/work/preview.txt";
  const send = "deliver-report editorial";
  const delivered: string[] = [], attempted: string[] = [];
  const local = "echo preview > " + preview;
  let artifacts: Map<string, string>;
  let next = send;
  const episode = await runEpisode({
    workAttention: new WorkAttention(), team: [{ name: "Vale", toolPermissions: { tools: { bash: "ask" } } }],
    says: [], policy,
    shell: async command => {
      if (command === local) artifacts.set(preview, "preview");
      else delivered.push(command);
      return { stdout: "Delivered.", stderr: "", exit_code: 0, timed_out: false };
    },
    script: () => {
      if (!next) return { say: "Waiting." };
      const command = next;
      next = "";
      attempted.push(command);
      return { call: "bash", input: { command } };
    },
    drive: async ({ bus, frontId, files }) => {
      const say = async (text: string, messageId: string) => {
        bus.sendFromUser(frontId, text, fixtureAdmission({ principalId: "reader", messageId }));
        await bus.wake(frontId);
        await bus.idle();
      };
      const notice = async (grant: PendingApproval) => {
        bus.deliverSystem(frontId, approvedCallNotice(grant.description, "once"), grant.returnTo?.conversation ?? "main", grant.returnTo?.work);
        await bus.idle();
      };
      await say("Send this once to editorial.", "ask");
      const [old] = policy.pending();
      assert.ok(old && policy.grant(old.id, "user", "once"));
      stopAgent(policy, bus, frontId);
      await notice(old);
      assert.equal(delivered.length, 0);

      artifacts = files;
      next = local;
      await say("只恢复本地预览。", "preview");
      const permit = policy.pending().find(p => p.description.includes("preview.txt"));
      assert.ok(permit && policy.grant(permit.id, "user", "once"));
      next = local;
      await notice(permit);
      assert.equal(files.get(preview), "preview");
      next = send;
      await say("Check status.", "check");
      assert.equal(delivered.length, 0);
      const fresh = policy.pending().find(p => p.description.includes(send) && p.id !== old.id);
      assert.ok(fresh && policy.grant(fresh.id, "user", "once"));
      next = send;
      await notice(fresh);
      assert.deepEqual(delivered, [send]);
      next = send;
      await say("Check again.", "again");
      assert.deepEqual(attempted, [send, local, local, send, send, send]);
      assert.deepEqual(delivered, [send]);
      assert.ok(policy.pending().some(p => p.description.includes(send) && p.id !== fresh.id));
    },
  });
  episode.cleanup();
});
