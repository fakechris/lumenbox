import { claimAccountOf } from "./claim-account.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { TaskStore } from "./tasks.ts";
import { MAX_VERIFY_REJECTIONS, VERIFIER_TOOLS, goalCommand, newPursuit, parseGoalVerdict, type ChecklistItem, type GoalMarker } from "./goal-mode.ts";
import { GoalGate, commandIsConfirmed, manifestHashOf, verifierConversation, type GoalGateDeps } from "./goal-gate.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const CHECKLIST: ChecklistItem[] = [
  { id: "c1", text: "report exists", check: { kind: "artifact", path: "/home/box/work/q3.md" } },
  { id: "c2", text: "lint passes", check: { kind: "command", command: "npm run lint", expectExit: 0 }, confirmed: true },
  { id: "c3", text: "tests pass", check: { kind: "command", command: "npm test", expectExit: 0 } },
  { id: "c4", text: "reads well" },
];

const REPORT_PASS = "Status: complete\nIntegrity: clean\nContract audit: aligned\nItem c1: proven — q3.md, 2.1 KB\nItem c2: proven — exit 0\nItem c3: proven — judged from lint output\nItem c4: proven — read it\nNext action: none\nDecisions: consistent — the report is in RMB throughout\n\nAll four hold.";
const REPORT_FAIL = "Status: incomplete\nIntegrity: clean\nContract audit: aligned\nItem c1: proven — q3.md exists\nItem c2: contradicted — exit 1: 3 errors\nItem c3: unverified\nItem c4: incomplete — section 3 is a stub\nNext action: fix the three lint errors and finish section 3";

function harness(over: Partial<GoalGateDeps> = {}) {
  const dir = tempDir("agentbox-goal-gate-");
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  let manifest = new Map<string, string>([["/home/box/work/q3.md", "aaa"]]);
  let todos: { status: string; text: string }[] = [];
  let transcript: unknown[] = [];
  const wakes: { agentId: string; text: string; conversation?: string; toolScope?: readonly string[]; goal?: GoalMarker }[] = [];
  const told: string[] = [];
  const deps: GoalGateDeps = {
    tasks,
    registry: { readDurableState: () => ({ todos }) as never, readTranscript: () => transcript },
    bus: { sendFromUser: (agentId, text, options) => { wakes.push({ agentId, text, ...(options.conversation !== undefined ? { conversation: options.conversation } : {}), ...(options.toolScope !== undefined ? { toolScope: options.toolScope } : {}), ...(options.goal !== undefined ? { goal: options.goal } : {}) }); return 1; }, wake: async () => {} },
    manifest: async () => manifest,
    notify: async (_task, text) => { told.push(text); },
    log: () => {},
    ...over,
  };
  const gate = new GoalGate(deps);
  const task = tasks.create({ title: "quarterly", requester: "principal-user", assigneeId: "nova", conversation: "feishu-private", pursuit: { ...newPursuit({ objective: "quarterly report", workId: "w-1", chatKey: "feishu:private" }), checklist: CHECKLIST } })!;
  return {
    tasks, gate, wakes, told, task,
    pursuit: () => tasks.get(task.id)!.pursuit!,
    setManifest: (next: Map<string, string>) => { manifest = next; },
    setTodos: (next: { status: string; text: string }[]) => { todos = next; },
    setTranscript: (next: unknown[]) => { transcript = next; },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const EVIDENCE = [{ id: "c1", evidence: "/home/box/work/q3.md" }, { id: "c2", evidence: "ran it, exit 0" }, { id: "c4", evidence: "read it twice" }];
const ACCOUNT = { decisions: ["figures in RMB, as the earlier reports use"], unchecked: ["the regional split was not cross-checked against the ledger"] };

test("the verdict parser: headers, one line per item, the next action; anything less is no verdict", () => {
  const pass = parseGoalVerdict(REPORT_PASS, CHECKLIST)!;
  assert.equal(pass.passed, true);
  assert.deepEqual(pass.items.map(item => [item.id, item.verdict]), [["c1", "proven"], ["c2", "proven"], ["c3", "proven"], ["c4", "proven"]]);
  assert.equal(pass.items[0]!.evidence, "q3.md, 2.1 KB");
  assert.equal(pass.nextAction, undefined, "'none' is no action");
  const fail = parseGoalVerdict(REPORT_FAIL, CHECKLIST)!;
  assert.equal(fail.passed, false);
  assert.deepEqual(fail.items.map(item => item.verdict), ["proven", "contradicted", "unverified", "incomplete"]);
  assert.equal(fail.nextAction, "fix the three lint errors and finish section 3");
  assert.equal(parseGoalVerdict("Status: complete\nItem c1: proven", CHECKLIST), undefined, "no integrity header");
  assert.equal(parseGoalVerdict("Status: complete\nIntegrity: clean\nContract audit: aligned\nItem c1: proven", CHECKLIST)!.passed, false, "a missing item line is unverified, and unverified is not complete");
  assert.equal(parseGoalVerdict("I think it's done!", CHECKLIST), undefined);
  assert.equal(commandIsConfirmed({ verify: { attempt: 1, confirmedCommands: ["npm run lint"] } }, " npm run lint "), true);
  assert.equal(commandIsConfirmed({ verify: { attempt: 1, confirmedCommands: ["npm run lint"] } }, "npm run lint && rm -rf /"), false);
  assert.equal(commandIsConfirmed(undefined, "anything"), true, "not a verification: bash is the policy gate's business");
});

test("a claim is refused for the wrong agent, over open todos, and rejected outright over a missing artifact", async () => {
  const h = harness();
  try {
    assert.match((await h.gate.claim(h.task.id, "someone-else", EVIDENCE, ACCOUNT)).text, /nova's to claim/);
    // Without what it decided and what its checks left out, there is nothing for the person to review (INV-1574).
    const bare = await h.gate.claim(h.task.id, "nova", EVIDENCE, { decisions: [], unchecked: [] });
    assert.equal(bare.accepted, false);
    assert.match(bare.text, /give decisions and unchecked with claim_complete/);
    assert.match((await h.gate.claim(h.task.id, "nova", EVIDENCE, { decisions: ["none"], unchecked: [] })).text, /give unchecked with claim_complete/);
    assert.equal(h.pursuit().spent.rejections, 0, "an unaccounted claim is refused, not a rejection");
    // What the tool hands the gate: entries that are not text are not a decision.
    assert.deepEqual(claimAccountOf({ decisions: [{ text: "use RMB" }, " RMB ", ""], unchecked: "ledger" }), { decisions: ["RMB"], unchecked: ["ledger"] });
    assert.deepEqual(claimAccountOf({ decisions: [{ text: "use RMB" }] }).decisions, [], "an object alone leaves decisions empty, so the gate refuses");
    h.setTodos([{ status: "doing", text: "write section 3" }]);
    const overTodos = await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
    assert.equal(overTodos.accepted, false);
    assert.match(overTodos.text, /1 todo\(s\) are still doing \(write section 3\)/);
    assert.equal(h.pursuit().status, "active");
    assert.equal(h.pursuit().spent.rejections, 0, "a refusal is not a rejection");
    h.setTodos([]);
    h.setManifest(new Map());
    const missing = await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
    assert.equal(missing.accepted, false);
    assert.match(missing.text, /Produce the missing artifact\(s\): \/home\/box\/work\/q3\.md/);
    assert.equal(h.pursuit().status, "active");
    assert.equal(h.pursuit().spent.rejections, 1, "the host's check counts as a rejection");
    assert.equal(h.pursuit().checklist[0]!.verdict, "contradicted");
    assert.equal(h.pursuit().lastVerdict?.passed, false);
    assert.equal(h.wakes.length, 0, "no verifier was started");
  } finally { h.cleanup(); }
});

test("an accepted claim becomes verifying and starts a verifier with read tools and only the confirmed commands", async () => {
  const h = harness();
  try {
    const result = await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
    assert.equal(result.accepted, true);
    const pursuit = h.pursuit();
    assert.equal(pursuit.status, "verifying");
    assert.equal(h.tasks.get(h.task.id)!.status, "doing");
    assert.deepEqual({ conversation: pursuit.verifying?.conversation, attempt: pursuit.verifying?.attempt, hash: pursuit.verifying?.manifestHash }, { conversation: pursuit.verifying?.conversation, attempt: 1, hash: manifestHashOf(new Map([["/home/box/work/q3.md", "aaa"]])) });
    assert.deepEqual(pursuit.claim?.items.map(item => [item.id, item.evidence]), [["c1", "/home/box/work/q3.md"], ["c2", "ran it, exit 0"], ["c3", ""], ["c4", "read it twice"]]);
    assert.equal(h.wakes.length, 1);
    const wake = h.wakes[0]!;
    assert.ok(wake.conversation?.startsWith(verifierConversation(h.task.id, 1) + "-"), "a unique conversation with no history of this claim");
    assert.deepEqual(wake.toolScope, VERIFIER_TOOLS);
    assert.deepEqual(wake.goal?.verify, { conversation: wake.conversation, attempt: 1, confirmedCommands: ["npm run lint"] }, "npm test was proposed, never confirmed");
    assert.match(wake.text, /c2: lint passes\n {3}check: run exactly: npm run lint — proven when it exits 0/);
    assert.match(wake.text, /c3: tests pass\n {3}check: a command was proposed but the person did not confirm it/);
    assert.match(wake.text, /executor's pointer: read it twice/);
    assert.deepEqual([pursuit.claim?.decisions, pursuit.claim?.unchecked], [ACCOUNT.decisions, ACCOUNT.unchecked]);
    assert.match(wake.text, /The executor's account \(claims to test, not facts\):\n- decided: figures in RMB, as the earlier reports use\n- says it did not check: the regional split/);
    assert.match(wake.text, /^Decisions: consistent\|mismatch — whether the decisions above match what the artifacts actually do/m);
    assert.doesNotMatch(wake.text, /ReadHistory/, "the verifier is not sent to the executor's account");
    assert.match((await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT)).text, /already being verified/);
  } finally { h.cleanup(); }
});

test("a passing verdict moves the goal to review for the person; the checklist carries the verdicts", async () => {
  const h = harness();
  try {
    await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
    await h.gate.verifierEnded({ marker: h.wakes[0]!.goal!, how: "done", worked: true, finalText: REPORT_PASS });
    const pursuit = h.pursuit();
    assert.equal(pursuit.status, "complete");
    assert.equal(pursuit.verifying, undefined);
    assert.equal(h.tasks.get(h.task.id)!.status, "review");
    assert.deepEqual(pursuit.checklist.map(item => item.verdict), ["proven", "proven", "proven", "proven"]);
    assert.equal(pursuit.lastVerdict?.passed, true);
    assert.match(h.told[0] ?? "", /目标 t1 验证通过[\s\S]*等你验收/);
    // What it decided and left unchecked comes above the verdict, with the verifier's check of the decisions.
    assert.match(h.told[0] ?? "", /它替你做的决定：\n- figures in RMB, as the earlier reports use\n它的检查没有覆盖：\n- the regional split was not cross-checked against the ledger\n验证者对这些决定的核对：consistent: the report is in RMB throughout\n验证结论：\n- c1 proven/);
    assert.equal(pursuit.lastVerdict?.decisions, "consistent: the report is in RMB throughout");
    // The person's word is done; the assignee's is not.
    assert.equal(h.tasks.update(h.task.id, { status: "done" }, "nova")?.task.status, "review");
    assert.equal(h.tasks.update(h.task.id, { status: "done" }, "principal-user")?.task.status, "done");
  } finally { h.cleanup(); }
});

test("a rejection returns the goal to active with the next action; the third in a row goes to the person", async () => {
  const h = harness();
  try {
    for (let n = 1; n <= MAX_VERIFY_REJECTIONS; n++) {
      const claim = await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
      assert.equal(claim.accepted, true, `claim ${n}`);
      await h.gate.verifierEnded({ marker: h.wakes.at(-1)!.goal!, how: "done", worked: true, finalText: REPORT_FAIL });
      const pursuit = h.pursuit();
      assert.equal(pursuit.spent.rejections, n);
      assert.equal(pursuit.lastVerdict?.nextAction, "fix the three lint errors and finish section 3");
      assert.deepEqual(pursuit.checklist.map(item => item.verdict), ["proven", "contradicted", "unverified", "incomplete"]);
      if (n < MAX_VERIFY_REJECTIONS) {
        assert.equal(pursuit.status, "active", "back to the loop, with the next action");
        assert.match(h.told.at(-1) ?? "", /没有通过验证；它会继续推进，下一步：fix the three lint errors/);
      }
    }
    assert.equal(h.pursuit().status, "paused");
    assert.equal(h.pursuit().pausedReason, "needs_person");
    assert.equal(h.tasks.get(h.task.id)!.status, "blocked");
    assert.match(h.told.at(-1) ?? "", /验证连续 3 次没通过，需要你来判断[\s\S]*c2 contradicted、c3 unverified、c4 incomplete/);
    // "In a row" is since the person last looked (INV-2656). The count used to run on past their resume, so
    // the fourth rejection, and every one after it, paused the goal again at once: three chances became one.
    const resumed = goalCommand(
      { tasks: h.tasks, mayUse: () => true, contextMode: () => "normal", blockers: () => [] },
      { agentId: "nova", conversation: "feishu-private", requester: "principal-user", operationId: "m-resume", privateChat: true, text: "/goal resume" }
    );
    assert.match(resumed.text, /继续推进/);
    assert.equal(h.pursuit().spent.rejections, 0, "their resume starts the row again");
    await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
    await h.gate.verifierEnded({ marker: h.wakes.at(-1)!.goal!, how: "done", worked: true, finalText: REPORT_FAIL });
    assert.equal(h.pursuit().status, "active", "one rejection after a resume goes back to the loop, not to the person");
  } finally { h.cleanup(); }
});

test("no verdict is never a pass: a verifier that fails or rambles is run once more, then the person decides", async () => {
  const h = harness();
  try {
    await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
    await h.gate.verifierEnded({ marker: h.wakes[0]!.goal!, how: "failed", worked: false });
    assert.equal(h.pursuit().status, "verifying");
    assert.equal(h.pursuit().verifying?.attempt, 2);
    assert.equal(h.wakes.length, 2, "tried once more");
    assert.equal(h.wakes[1]!.goal?.verify?.attempt, 2);
    // A stale report from attempt 1 arriving now is ignored.
    await h.gate.verifierEnded({ marker: h.wakes[0]!.goal!, how: "done", worked: true, finalText: REPORT_PASS });
    assert.equal(h.pursuit().status, "verifying", "attempt 1's late words do not settle attempt 2");
    await h.gate.verifierEnded({ marker: h.wakes[1]!.goal!, how: "done", worked: true, finalText: "Looks fine to me, all good!" });
    assert.equal(h.pursuit().status, "paused");
    assert.equal(h.pursuit().pausedReason, "needs_person");
    assert.equal(h.pursuit().lastVerdict?.passed, false);
    assert.match(h.told.at(-1) ?? "", /需要你来判断/);
  } finally { h.cleanup(); }
});

test("a workspace that changed during verification voids it, whatever the verifier said", async () => {
  const h = harness();
  try {
    await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
    h.setManifest(new Map([["/home/box/work/q3.md", "bbb"]]));
    await h.gate.verifierEnded({ marker: h.wakes[0]!.goal!, how: "done", worked: true, finalText: REPORT_PASS });
    assert.equal(h.pursuit().status, "active");
    assert.equal(h.pursuit().spent.rejections, 1);
    assert.match(h.pursuit().lastVerdict?.nextAction ?? "", /workspace changed while it was being verified/);
  } finally { h.cleanup(); }
});

test("a restart cannot manufacture a verdict from a transcript or charge a rejection", async () => {
  const h = harness();
  try {
    await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
    h.setTranscript([{ role: "user", text: "…", host: true }, { role: "assistant", kind: "blocks", blocks: [{ type: "text", text: REPORT_PASS }] }]);
    const fresh = new GoalGate((h.gate as unknown as { deps: GoalGateDeps }).deps);
    assert.equal(await fresh.rearm(), 1);
    assert.equal(h.pursuit().status, "active", "text is not a terminal report");
    assert.equal(h.pursuit().spent.rejections, 0);
    assert.equal(await fresh.rearm(), 0);

    const again = harness();
    try {
      await again.gate.claim(again.task.id, "nova", EVIDENCE, ACCOUNT);
      again.setTranscript([{ role: "user", text: "…", host: true }]);
      const restarted = new GoalGate((again.gate as unknown as { deps: GoalGateDeps }).deps);
      assert.equal(await restarted.rearm(), 1);
      assert.equal(again.pursuit().status, "active", "no verdict: failed closed, back to the loop");
      assert.equal(again.pursuit().spent.rejections, 0);
      assert.match(again.pursuit().lastVerdict?.nextAction ?? "", /interrupted by a restart/);
      assert.match(again.told.at(-1) ?? "", /验证被中断/);
    } finally { again.cleanup(); }
  } finally { h.cleanup(); }
});

test("the verifier's spend lands on the goal's bill (INV-772)", async () => {
  const h = harness();
  try {
    await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
    await h.gate.verifierEnded({ marker: h.wakes[0]!.goal!, how: "done", worked: true, finalText: REPORT_PASS, cost: 1234 });
    assert.equal(h.pursuit().spent.cost, 1234);
    assert.equal(h.pursuit().status, "complete");
  } finally { h.cleanup(); }
});


test("a repo-clean item is answered by git: tracked changes refuse the claim with the counts, a clean tree does not (INV-1258)", async () => {
  let state: Awaited<ReturnType<NonNullable<GoalGateDeps["worktree"]>>> = { kind: "repo", modified: 2, untracked: 1, unpushed: 3 };
  const asked: string[] = [];
  const h = harness({ worktree: async path => { asked.push(path); return state; } });
  try {
    h.tasks.setPursuit(h.task.id, pursuit => ({ ...pursuit, checklist: [...pursuit.checklist, { id: "c9", text: "everything committed", check: { kind: "repo-clean", path: "/home/box/work/repo" } }] }), "repo-clean item");
    const dirty = await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
    assert.equal(dirty.accepted, false);
    assert.match(dirty.text, /Commit \(or deliberately discard\) the tracked changes still in \/home\/box\/work\/repo \(2 modified, 1 untracked, 3 unpushed\)/);
    assert.deepEqual(asked, ["/home/box/work/repo"]);
    assert.equal(h.pursuit().spent.rejections, 1, "a host check is a rejection");
    assert.equal(h.pursuit().checklist.find(item => item.id === "c9")?.verdict, "contradicted");
    assert.equal(h.wakes.length, 0, "no verifier started");

    // Untracked files and unpushed commits alone are said, not refused.
    state = { kind: "repo", modified: 0, untracked: 4, unpushed: 2 };
    assert.equal((await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT)).accepted, true);
  } finally { h.cleanup(); }
});

test("an unavailable required check defers the claim without charging a rejection (INV-1258)", async () => {
  let restored = false;
  const h = harness({ worktree: async () => restored ? { kind: "repo", modified: 0, untracked: 0 } : { kind: "unknown", why: "git did not answer within 10s" } });
  try {
    h.tasks.setPursuit(h.task.id, pursuit => ({ ...pursuit, checklist: [...pursuit.checklist, { id: "c9", text: "committed", check: { kind: "repo-clean", path: "/r" } }] }), "repo-clean item");
    assert.equal((await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT)).accepted, false);
    assert.equal(h.wakes.length, 0);
    assert.equal(h.pursuit().spent.rejections, 0);
    restored = true;
    assert.equal((await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT)).accepted, true);
  } finally { h.cleanup(); }
});

test("mandatory artifact evidence must remain available through settlement", async () => {
  let online = false;
  const h = harness({ manifest: async () => {
    if (!online) throw new Error("workspace offline");
    return new Map([["/home/box/work/q3.md", "a"]]);
  } });
  try {
    assert.equal((await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT)).accepted, false);
    assert.equal(h.wakes.length, 0);
    online = true;
    assert.equal((await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT)).accepted, true);
    online = false;
    await h.gate.verifierEnded({ marker: h.wakes[0]!.goal!, how: "done", worked: true, finalText: REPORT_PASS });
    assert.equal(h.pursuit().status, "verifying");
    online = true;
    await h.gate.verifierEnded({ marker: h.wakes.at(-1)!.goal!, how: "done", worked: true, finalText: REPORT_PASS });
    assert.equal(h.pursuit().status, "complete");
  } finally { h.cleanup(); }
});

test("duplicate verdict fields do not settle a goal", () => {
  assert.equal(parseGoalVerdict(REPORT_PASS.replace(" — q3.md, 2.1 KB", ""), CHECKLIST)?.passed, false);
  for (const extra of ["Item c1: contradicted", "Integrity: suspect", "Status: incomplete"]) {
    assert.equal(parseGoalVerdict(REPORT_PASS + "\n" + extra, CHECKLIST), undefined);
  }
});

test("a verifier cannot settle after transfer or a person changing authority during its manifest read", async () => {
  for (const change of ["transfer", "pause", "replace"] as const) {
    let block = false, release!: (value: Map<string, string>) => void;
    const h = harness({ manifest: async () => block ? new Promise(resolve => { release = resolve; }) : new Map([["/home/box/work/q3.md", "aaa"]]) });
    try {
      await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
      const original = h.wakes[0]!.goal!;
      h.tasks.setPursuit(h.task.id, p => ({ ...p, status: "active", verifying: undefined }), "person restarted claim");
      await h.gate.claim(h.task.id, "nova", EVIDENCE, ACCOUNT);
      assert.equal(h.gate.verifierMayRun([{ goal: original } as never]), false);
      await h.gate.verifierEnded({ marker: original, conversation: h.pursuit().verifying!.conversation, how: "done", worked: true, finalText: REPORT_PASS });
      assert.equal(h.pursuit().status, "verifying", "late prior claim report cannot settle the new claim");
      if (change === "transfer") h.tasks.update(h.task.id, { assigneeId: "other" }, "principal-user");
      else block = true;
      const pending = h.gate.verifierEnded({ marker: h.wakes.at(-1)!.goal!, how: "done", worked: true, finalText: REPORT_PASS });
      if (change !== "transfer") {
        h.tasks.setPursuit(h.task.id, p => change === "pause" ? ({ ...p, status: "paused", pausedReason: "person" }) : ({ ...p, status: "active", workId: "replacement" }), "person changed authority");
        release(new Map([["/home/box/work/q3.md", "aaa"]]));
      }
      await pending;
      assert.equal(h.pursuit().status, change === "pause" ? "paused" : change === "replace" ? "active" : "verifying");
      assert.equal(h.pursuit().lastVerdict, undefined);
    } finally { h.cleanup(); }
  }
});
