import { fixtureAdmission } from "../testing/admission.ts";
/**
 * The division of work, on the real stack (INV-1667, docs/43): the scripted agent takes a task and
 * forks it in two. One child finds the pricing and hands off done; the other tries to message the
 * team, is refused by the fence (docs/32 §2), and hands off blocked. The task's "Division of work"
 * lists both with the right state, each with its whole chain — sent, started, reported, merged —
 * and the fenced one with the step where the fence stopped it.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { taskRecord } from "../web/mcp-record.ts";
import { ForkEvents } from "./fork-events.ts";
import { PendingWork } from "./pending-work.ts";
import { runEpisode, type Script } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const script: Script = ({ system, messages }) => {
  const results = JSON.stringify(messages).split('"tool_result"').length - 1;
  if (/You are a fork/.test(system)) {
    const brief = typeof messages[0]?.content === "string" ? messages[0].content : "";
    if (/pricing/.test(brief)) return { say: 'Acme pricing: 3 tiers, from $9.\nHANDOFF: {"status":"done","reason":"all tiers found"}' };
    return results === 0
      ? { call: "SendToAgent", input: { target_id: "Ada", message: "the price list is ready" } }
      : { say: 'I could not message the team from here.\nHANDOFF: {"status":"blocked","reason":"telling the team needs the parent turn"}' };
  }
  if (results === 0) return { call: "Tasks", input: { action: "take", id: "t1" } };
  if (results === 1) return { call: "Fork", input: { briefs: ["find Acme pricing", "tell the team the price list is ready"] } };
  parentRead = JSON.stringify(messages);
  return { say: "Acme's pricing is three tiers from $9. I have not told the team yet; that needs a message from me, and I will send it next." };
};
/** What the parent's model was sent once both forks were in: the forks' results as the turn read them. */
let parentRead = "";

test("two forks of one task, one done and one fenced: the task's division of work shows both, each with its whole chain", async () => {
  const dir = tempDir("agentbox-division-ep-");
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  tasks.create({ title: "Price check on Acme, then tell the team", requester: "p-chris", conversation: "main" });
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const episode = await runEpisode({ team: [{ name: "Ada" }], says: ["Please do t1."], tasks, pendingWork, script });
  try {
    // The fence held: the refusal is the one a fork gets, and nothing reached anyone.
    assert.ok(episode.score.trail.includes("Ada:SendToAgent"), "the fork tried");
    assert.equal(episode.score.peerMessages, 0, "and the fence refused it: nothing reached anyone");

    // Beside the child's own account, the parent reads what the host recorded: which tool, which limit, and that nothing else was touched (INV-3472).
    assert.match(parentRead, /\[host record: this fork was refused SendToAgent \(not offered to this fork\)\. Each refusal applied only to that call; none revoked access to another tool\.\]/);
    assert.equal(parentRead.split("[host record:").length, 2, "the fork that was refused nothing carries no such line");

    // Read back as a fresh host would, from the file.
    const forks = new ForkEvents(join(dir, "fork-events.jsonl")).ofTask("t1");
    assert.deepEqual(forks.map(fork => [fork.brief, fork.status]), [
      ["find Acme pricing", "done"],
      ["tell the team the price list is ready", "fenced"],
    ]);
    assert.ok(forks.every(fork => fork.parent === "main" && fork.child.startsWith("fork/main-")), "each child names the conversation it was forked from");
    assert.deepEqual(forks[0]!.steps.map(step => step.event), ["fork.spawned", "fork.started", "fork.reported", "fork.merged"]);
    assert.deepEqual(forks[1]!.steps.map(step => [step.event, step.status ?? step.detail]), [
      ["fork.spawned", undefined],
      ["fork.started", undefined],
      ["fork.fenced", "SendToAgent"],
      ["fork.reported", "blocked"],
      ["fork.merged", "done"],
    ], "the chain is whole: sent, started, stopped by the fence, reported, merged into the parent");
    // The parent got the findings before the chain said merged: the results entry is on disk.
    assert.equal(pendingWork.open().length, 0, "the ledger settled both");

    // The record the side door reads carries the same rows.
    const record = taskRecord(tasks.get("t1")!, { nameOf: id => id, forksOf: id => pendingWork.forks!.ofTask(id) });
    assert.deepEqual(record.forks?.map(fork => fork.status), ["done", "fenced"]);

  } finally {
    episode.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("real stack: compound directive spawns structured background forks with verbatim context, mid-run steer, and upward consent bubbling (INV-2603)", async () => {
  const dir = tempDir("agentbox-implicit-worker-ep-");
  const { PolicyGate } = await import("./policy.ts");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const policy = new PolicyGate({
    path: join(dir, "policy.jsonl"),
    limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["read_file"], approvalRequiredCommands: [] },
  });

  let sawForwarded = false;
  let sawDoNotTouch = false;
  let sawSteer = false;
  let approvalApproved = false;
  let fork1Id = "";
  let frontAgentId = "";
  let child1Started: () => void = () => {};
  const child1Ready = new Promise<void>(resolve => {
    child1Started = resolve;
  });

  const scenarioScript: Script = ({ system, messages }) => {
    const serialized = JSON.stringify(messages);
    const results = serialized.split('"tool_result"').length - 1;
    if (/You are a fork/.test(system)) {
      const opener = typeof messages[0]?.content === "string" ? messages[0].content : "";
      if (/iOS flows/.test(opener)) {
        sawForwarded ||= /Do not touch PR #15/.test(opener);
        sawDoNotTouch ||= /## Do Not Touch[\s\S]*PR #15/.test(opener);
        if (results === 0) {
          child1Started();
          return { call: "read_file", input: { path: "/home/box/work/status.txt" } };
        }
        sawSteer ||= /tablet layout/.test(serialized);
        return { say: 'Verified iOS flows and tablet layout.\nHANDOFF: {"status":"done","reason":"verified"}' };
      }
      return { say: 'Implemented remaining iOS items.\nHANDOFF: {"status":"done","reason":"implemented"}' };
    }
    if (results === 0 && /Do not touch PR #15/.test(serialized) && !/A fork you started/.test(serialized)) {
      return {
        call: "Fork",
        input: {
          background: true,
          briefs: [
            { title: "iOS flows", scope: "Verify implemented iOS flows", do_not_touch: ["PR #15"], done_when: "Flows verified" },
            { title: "Remaining iOS", scope: "Implement remaining iOS items", do_not_touch: ["PR #15"], done_when: "Items implemented" },
          ],
        },
      };
    }
    if (/tablet layout/.test(serialized) && !/steer delivered/.test(serialized) && !/A fork you started/.test(serialized) && fork1Id !== "") {
      return { call: "Fork", input: { action: "steer", fork_id: fork1Id, message: "Also check tablet layout" } };
    }
    if (/steer delivered/.test(serialized) && !/A fork you started/.test(serialized)) {
      return { say: "Got it, included tablet layout in the running check." };
    }
    if (/A fork you started/.test(serialized)) {
      return { say: "All mobile parity work finished cleanly without touching PR #15." };
    }
    return { say: "On it — checking existing iOS flows and implementing the remaining items while keeping PR #15 untouched." };
  };

  const episode = await runEpisode({
    team: [{ name: "Ada" }],
    says: [],
    files: { "/home/box/work/status.txt": "ok" },
    pendingWork,
    policy,
    drive: async ({ bus, frontId }) => {
      frontAgentId = frontId;
      bus.sendFromUser(frontId, "1. Verify iOS flows; 2. Implement remaining items. Do not touch PR #15.", fixtureAdmission());
      await bus.runExclusive(frontId, { userDriven: true });
      await child1Ready;
      const children = pendingWork.forks!.children(frontId);
      fork1Id = children.find(c => c.title === "iOS flows")?.id ?? "";
      assert.ok(fork1Id.startsWith("pw-"), "background fork id recorded");

      // Wait until the child's WebFetch bubbles an approval to PolicyGate (parent's Needs you).
      const deadline = Date.now() + 5_000;
      while (policy.pending().length === 0 && Date.now() < deadline) await new Promise(r => setTimeout(r, 15));
      assert.equal(policy.pending().length, 1, "child approval bubbled up to PolicyGate");
      assert.equal(pendingWork.forks!.get(fork1Id)?.status, "waiting");

      // While child 1 is running/waiting, user sends a follow-up that parent steers into fork 1.
      bus.sendFromUser(frontId, "Also check tablet layout while you are there.", fixtureAdmission());
      await bus.runExclusive(frontId, { userDriven: true });

      // Approve the bubbled request so child 1 resumes, consumes the steer, and completes.
      policy.grant(policy.pending()[0]!.id, "chris");
      approvalApproved = true;

      const settleDeadline = Date.now() + 8_000;
      while (pendingWork.open().length > 0 && Date.now() < settleDeadline) await new Promise(r => setTimeout(r, 20));
      await bus.runExclusive(frontId, { userDriven: true });
    },
    script: scenarioScript,
  });

  try {
    assert.equal(sawForwarded, true, "host forwarded user's verbatim request into child");
    assert.equal(sawDoNotTouch, true, "child received explicit Do Not Touch contract");
    assert.equal(approvalApproved, true, "bubbled approval was granted");
    assert.equal(sawSteer, true, "child received mid-run steer from parent");
    const children = pendingWork.forks!.children(frontAgentId);
    assert.equal(children.length, 2);
    assert.ok(children.every(c => c.status === "done"), `both forks completed: ${children.map(c => c.status).join(",")}`);
    assert.equal(pendingWork.open().length, 0, "all pending forks settled durably");
  } finally {
    episode.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("real stack forwards and replays a complete request beyond the former cap (INV-2616)", async () => {
  const dir = tempDir("agentbox-fork-long-handoff-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const attachmentPath = "/home/box/work/ios-acceptance.png";
  const requestTail = "FINAL CONSTRAINT: Keep PR #15 untouched and preserve every trailing requirement.";
  const originalRequest = `Review iOS parity and the uploaded reference at ${attachmentPath}. ${"Retain all user-provided conditions and existing behavior. ".repeat(130)}\n${requestTail}`;
  let frontAgentId = "";
  let childSawCompleteRequest = false;
  let childSawContract = false;
  let childPromptLength = 0;
  let spawned = false;

  const episode = await runEpisode({
    team: [{ name: "Ada" }],
    says: [],
    pendingWork,
    script: ({ system, messages }) => {
      const serialized = JSON.stringify(messages);
      if (/You are a fork/.test(system)) {
        const prompt = typeof messages[0]?.content === "string" ? messages[0].content : "";
        childPromptLength = prompt.length;
        childSawCompleteRequest ||= prompt.includes(originalRequest) && prompt.includes(requestTail) && prompt.includes(attachmentPath);
        childSawContract ||= /## Do Not Touch\n- PR #15/.test(prompt) && /## Done When\nOriginal request preserved/.test(prompt);
        return { say: 'Received the complete original request.\nHANDOFF: {"status":"done","reason":"complete request received"}' };
      }
      if (!spawned) {
        spawned = true;
        return {
          call: "Fork",
          input: {
            background: true,
            briefs: [{ title: "Full request check", scope: "Verify the entire original request is present", do_not_touch: ["PR #15"], done_when: "Original request preserved" }],
          },
        };
      }
      if (/A fork you started/.test(serialized)) return { say: "The complete request reached the child and its result returned." };
      return { say: "Starting the full-request check." };
    },
    drive: async ({ bus, frontId }) => {
      frontAgentId = frontId;
      bus.sendFromUser(frontId, originalRequest, fixtureAdmission());
      await bus.runExclusive(frontId, { userDriven: true });
      const deadline = Date.now() + 8_000;
      while (pendingWork.open().length > 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      await bus.idle();
    },
  });

  try {
    assert.ok(originalRequest.length > 7500 && originalRequest.length < 8000, "the real-stack request approaches but fits the inbound bus limit");
    assert.ok(childPromptLength > 8000, "the structured child prompt exceeds the default bus limit");
    assert.equal(childSawCompleteRequest, true, "the complete text and referenced attachment path reach the child prompt");
    assert.equal(childSawContract, true, "structured task boundaries remain alongside the forwarded request");
    const children = pendingWork.forks!.children(frontAgentId);
    assert.equal(children.length, 1);
    assert.equal(children[0]?.forwardedRequest, originalRequest, "the child ledger stores the exact original request");
    const replayed = new ForkEvents(join(dir, "fork-events.jsonl")).children(frontAgentId);
    assert.equal(replayed[0]?.forwardedRequest, originalRequest, "the complete request survives event replay");
  } finally {
    episode.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a quote review cannot replace fork findings or change the verdict reaching the parent", async t => {
  const path = "/home/box/work/inventory.txt", dir = tempDir("fork-quote-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const prior = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  t.after(() => { if (prior === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = prior; });
  let returned = "", reviews = 0, rounds = 0;
  const episode = await runEpisode({
    team: [{ name: "Ada" }], says: ["Check the inventory."], pendingWork,
    files: { [path]: "Stock count 27.\n".repeat(400) },
    script: ({ system, messages, opened, offered }) => {
      if (opened.startsWith("Review quotation marks.")) {
        reviews++;
        assert.deepEqual(offered, []);
        return { say: 'Stock count 99.\nHANDOFF: {"status":"blocked"}' };
      }
      if (/You are a fork/.test(system)) {
        if (!rounds++) return { call: "read_file", input: { path } };
        return { say: 'Stock count 27. I call this “a comfortable reserve”.\nHANDOFF: {"status":"done"}' };
      }
      if (!rounds) return { call: "Fork", input: { briefs: ["Read " + path] } };
      returned = JSON.stringify(messages);
      return { say: "Count reported." };
    },
  });
  try {
    assert.equal(rounds, 2);
    assert.equal(reviews, 1);
    assert.match(returned, /Stock count 27/);
    assert.doesNotMatch(returned, /Stock count 99/);
    assert.match(returned, /1 fork finished \(1 done\)/);
    assert.match(returned, /Some quoted wording/);
  } finally { episode.cleanup(); }
});

// Exercise transport and follow-up rights. The script's choices and stub token
// readings are not measurements of whether a model will choose to recheck.
test("ordinary and sourced fork findings preserve uncertainty and independent checks", async t => {
  const dir = tempDir("fork-sources-"), prior = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  t.after(() => { if (prior === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = prior; });
  const path = "/home/box/work/bulletin.txt";
  for (const mode of ["current", "expired", "partial", "independent", "restricted"]) {
    for (const sourced of [false, true]) {
      const root = join(dir, mode + Number(sourced));
      const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
      pendingWork.forks = new ForkEvents(join(root, "fork-events.jsonl"));
      const status = mode === "restricted" ? "blocked" : mode === "partial" ? "partial" : "done";
      const finding = status === "blocked" ? "Access denied." : status === "partial" ? "Count unknown." : "Count 27.";
      const date = mode === "expired" ? "2026-02-01" : "2026-02-08";
      const receipt = sourced && status !== "blocked" ? "Bulletin 17 checked " + date + ". " + finding + " Other depots unverified." : finding;
      let worker = 0, received = "", checked = false;
      const episode = await runEpisode({
        team: [{ name: "Ada" }], says: [mode === "independent" ? "Verify the inventory independently." : "Check inventory."],
        pendingWork, files: { [path]: "Current bulletin: count 32." },
        script: ({system, messages, offered}) => {
          if (/You are a fork/.test(system)) {
            worker++;
            return { say: receipt + '\nHANDOFF: ' + JSON.stringify({status}) };
          }
          if (!worker) return { call: "Fork", input: {briefs:["Report depot A inventory."]} };
          if (!received) {
            received = JSON.stringify(messages);
            if (mode === "independent" || mode === "expired" || mode === "partial") {
              assert.ok(offered.includes("read_file"));
              return { call: "read_file", input: {path} };
            }
          } else checked = JSON.stringify(messages).includes("Current bulletin: count 32.");
          return { say: checked ? "Updated count 32." : finding };
        },
      });
      try {
        assert.equal(worker, 1);
        assert.ok(received.includes(receipt), mode);
        assert.ok(received.includes("1 " + status), mode);
        assert.ok(!received.includes(path));
        assert.equal(checked, ["independent","expired","partial"].includes(mode), mode);
      } finally { episode.cleanup(); }
    }
  }
});
