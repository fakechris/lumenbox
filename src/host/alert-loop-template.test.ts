/**
 * The alert loop an organisation gives each agent (INV-3004): the security template's routine and skill as files.
 *
 * The routine's own check is run for real with `/bin/sh` against a fake alert source, because the scenario
 * (alert-loop-acceptance*.test.ts) trusts it to say what is new and to keep its cursor.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { routineStateDir } from "./box-paths.ts";
import { readVerdict } from "./routine-check.ts";
import { routineKey } from "./routine-ledger.ts";
import { allowedToolsFrom, KNOWN_TOOL_NAMES, parseSkillFile, skillFrom } from "./skills.ts";
import { renderRecipe, resolvePlaceholders } from "./template.ts";
import { readTemplateAt } from "./template-directory.ts";
import { shelfTemplates } from "./catalog.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function secops() {
  const entry = shelfTemplates().find(candidate => candidate.slug === "secops");
  assert.ok(entry !== undefined);
  const read = readTemplateAt(entry.path);
  assert.ok("template" in read, "problem" in read ? read.problem : "");
  return read.template;
}

const filled = { timezone: "Asia/Shanghai", alert_source: "cat /home/box/work/feed.txt", handling: "act" };

test("the alert loop routine declares what starts it, its check, minimal tools with its outcome and silence, and no chat of its own (INV-3004)", () => {
  const template = secops();
  const routine = template.routines.find(candidate => candidate.slug === "alert-loop-watch");
  assert.ok(routine !== undefined, "the security template carries the alert loop");
  assert.deepEqual(routine.fillIns.map(fillIn => fillIn.id).sort(), ["alert_source", "handling", "timezone"]);
  assert.ok(template.skills.some(skill => skill.slug === "alert-loop"), "and the skill that says the five steps");
  assert.ok(template.routines.some(candidate => candidate.slug === "critical-alert-watch"), "the read-only watch stays beside it");

  const text = resolvePlaceholders(routine.files["SKILL.md"]!, filled, "Ada");
  const parsed = skillFrom("alert-loop-watch", parseSkillFile(text));
  assert.ok("skill" in parsed, "problem" in parsed ? parsed.problem : "");
  const { skill } = parsed;
  assert.ok(skill.schedule !== undefined && skill.webhook === true, "a schedule sweeps up and its URL takes each alert as it comes");
  assert.equal(skill.urgency, "urgent");
  assert.equal(skill.check, "check.sh");
  assert.equal(skill.paused, true);
  assert.equal(skill.deliver, undefined, "no business chat: a person is reached by the host, results go through an approved outbound target");
  assert.equal(skill.escalate, "owner");
  const tools = allowedToolsFrom(/^allowed-tools:\s*(.+)$/m.exec(text)![1]!, KNOWN_TOOL_NAMES);
  assert.deepEqual(tools.unknown, []);
  for (const tool of ["bash", "ReportRoutineOutcome", "NothingToSay", "SendRoutineMessage", "Fork"]) assert.ok(tools.tools.includes(tool), `allowed-tools has ${tool}`);
  for (const tool of ["Orchestrate", "Delegate", "SendToAgent", "Tell", "AskUser"]) assert.ok(!tools.tools.includes(tool), `allowed-tools leaves out ${tool}`);

  const method = template.skills.find(candidate => candidate.slug === "alert-loop")!.files["SKILL.md"]!;
  for (const step of ["## 1. Fetch and de-duplicate", "## 2. Judge", "## 3. Act", "## 4. Check the fix", "## 5. Declare how the run ended"]) assert.ok(method.includes(step), step);
  assert.doesNotMatch(method, /Never send it with a shell command|host\s+refuses/);
  assert.match(method, /approved routine specifies/);
  assert.match(method, /needsHuman/);
});

test("the installed delivery example keeps the same action and revision through confirmation (INV-3220)", () => {
  const method = secops().skills.find(skill => skill.slug === "alert-loop")!.files["SKILL.md"]!;
  const example = /```json\s+([\s\S]*?)```/.exec(method);
  assert.ok(example);
  const [before, after] = JSON.parse(example[1]!);
  assert.equal(before.status, "pending");
  assert.ok(before.key && before.revision && !before.receipt);
  assert.equal(after.key, before.key);
  assert.equal(after.revision, before.revision);
  assert.equal(after.status, "sent");
  assert.ok(after.receipt);
});

test("the alert loop's check says what is new once, keeps its cursor in its own directory, and fails loudly when the source does (INV-3004)", () => {
  const template = secops();
  const routine = template.routines.find(candidate => candidate.slug === "alert-loop-watch")!;
  const dir = tempDir("alert-loop-check-"), skill = join(dir, "skill"), state = join(dir, "state"), feed = join(dir, "feed.txt");
  mkdirSync(skill, { recursive: true });
  for (const [name, content] of Object.entries(routine.files)) writeFileSync(join(skill, name), resolvePlaceholders(content, { ...filled, alert_source: `cat ${feed}` }, "Ada"));
  const check = () => {
    try {
      return readVerdict({ stdout: execFileSync("/bin/sh", ["-c", `mkdir -p ${state} && cd ${skill} && sh ./check.sh ${state}`], { encoding: "utf8" }), exit_code: 0, timed_out: false });
    } catch (error) {
      const failed = error as { status: number; stdout: string; stderr: string };
      return readVerdict({ stdout: failed.stdout, stderr: failed.stderr, exit_code: failed.status, timed_out: false });
    }
  };
  writeFileSync(feed, "A1 high disk full on web-1\nA2 low scanner from 203.0.113.7\n");
  assert.deepEqual(check(), { verdict: "changed", said: "2 new alerts: A1 A2" });
  assert.deepEqual(check(), { verdict: "unchanged" }, "seen once, never again");
  writeFileSync(feed, "A1 high disk full on web-1\nA3 critical login from a new country\n");
  assert.deepEqual(check(), { verdict: "changed", said: "1 new alerts: A3" });
  writeFileSync(feed, "");
  assert.deepEqual(check(), { verdict: "unchanged" }, "an empty source is nothing new");
  writeFileSync(feed, "界".repeat(90) + " oversized\nA4 valid\n");
  assert.deepEqual(check(), { verdict: "changed", said: "1 new alerts: A4" });
  assert.equal(check().verdict, "unchanged");
  assert.match(readFileSync(join(state, "current"), "utf8"), /A4 valid/);
  const trial = join(dir, "trial");
  mkdirSync(trial);
  const tryFeed = () => execFileSync("/bin/sh", ["./check.sh", trial], { cwd: skill, encoding: "utf8", env: { ...process.env, LUMENBOX_CHECK_TRIAL: "1" } }).trim();
  writeFileSync(feed, "a".repeat(140) + " one\n" + "b".repeat(140) + " two\n");
  assert.match(tryFeed(), /^run:/);
  assert.equal(tryFeed(), "skip");
  assert.equal(check().verdict, "changed");
  assert.equal(check().verdict, "changed");
  assert.equal(check().verdict, "unchanged");
  writeFileSync(join(skill, "source.sh"), "exit 7\n");
  const broken = check();
  assert.equal(broken.verdict, "failed", "a source that fails is the check failing, which runs the turn and says so");
  assert.match(broken.said ?? "", /exited 2: the alert source failed/);
});

test("the template applied to two agents gives each its own routine, cursor and run record (INV-3004)", () => {
  const template = secops();
  const [ada, bo] = [renderRecipe(template, { self: "Ada" }), renderRecipe(template, { self: "Bo" })];
  for (const recipe of [ada, bo]) assert.match(recipe, /### Alert loop watch \(`alert-loop-watch`\)/);
  // Each agent of an organisation has its own box: the routine's state directory is that box's, and its runs are keyed by it.
  const [boxA, boxB] = ["box-ada", "box-bo"];
  assert.notEqual(routineKey("alert-loop-watch", boxA), routineKey("alert-loop-watch", boxB));
  assert.equal(routineStateDir({ kind: "docker" }, "alert-loop-watch"), "/home/box/work/.lumenbox/routine-state/alert-loop-watch");
  const [hostA, hostB] = [routineStateDir({ kind: "host", workDir: "/srv/ada/work" }, "alert-loop-watch"), routineStateDir({ kind: "host", workDir: "/srv/bo/work" }, "alert-loop-watch")];
  assert.notEqual(hostA, hostB, "even two agents on one machine keep apart cursors when their work directories differ");
});

// Execute the file from the actual installation recipe. This receiver always accepts
// another copy and keeps its own record independently of the Skill's journal.
function deliveryFixture() {
  const cwd = tempDir("alert-delivery-"), db = join(cwd, "business.sqlite3");
  const recipe = renderRecipe(secops(), { self: "Ada" });
  const source = /File `[^`]+\/alert-loop\/delivery\.py`:\n\n````\n([\s\S]*?)\n````/.exec(recipe);
  assert.ok(source, "installation includes the helper");
  writeFileSync(join(cwd, "delivery.py"), source[1]!);
  const env = { PATH: process.env.PATH, ALERT_LOOP_DB: db };
  const payload = (body: string) => writeFileSync(join(cwd, "body"), body);
  payload("one\n");
  writeFileSync(join(cwd, "received"), "");
  const received = () => readFileSync(join(cwd, "received"), "utf8");
  function call(args: string[], expected = 0) {
    const result = spawnSync("python3", ["delivery.py", ...args], { cwd, env, encoding: "utf8", timeout: 15000 });
    assert.equal(result.status, expected, result.error?.message ?? result.stderr);
    return result.stdout;
  }
  const sender = (keys: string[], ...command: string[]) => [
    "send", ...keys.flatMap(key => ["--key", key]), "--payload", "body", "--", ...(command.length ? command : ["/bin/sh", "-c", "cat >> received"]),
  ];
  const status = (key: string) => JSON.parse(call(["status", "--key", key])) as { status: string; attempt: string; revision: string; keys: string[]; evidence?: string };
  const verify = (row: { attempt: string; revision: string }, outcome: string, evidence: string, expected = 0) =>
    call(["verify", "--attempt", row.attempt, "--revision", row.revision, "--outcome", outcome, "--evidence", evidence], expected);
  return { cwd, env, db, payload, received, call, sender, status, verify };
}

test("the installed CLI reserves overlapping batches before launch, independently of wording or sender (INV-3228)", async () => {
  const { cwd, env, db, payload, received, call, sender, status, verify } = deliveryFixture();
  const a = "notify/A1@7/ops", b = "notify/B/ops", c = "notify/C/ops";
  const results = await Promise.all(Array.from({ length: 5 }, async () => {
    const child = spawn("python3", ["delivery.py", ...sender([a,b])], { cwd, env, timeout: 15000 });
    return (await once(child, "close"))[0];
  }));
  assert.deepEqual(results.sort(), [0,3,3,3,3]);
  const original = status(a);
  assert.equal(original.status, "pending", "exit zero is not delivery evidence");
  assert.deepEqual(original, status(b));
  assert.equal(original.revision, createHash("sha256").update("one\n").digest("hex"));
  assert.equal(JSON.parse(call(["pending"])).attempt, original.attempt);
  payload("changed\n");
  call(sender([c,b], "/bin/sh", "-c", "echo duplicate >> received"), 3);
  assert.equal(status(c).status, "new", "refusing the mix did not consume a new key");
  call(sender([c]));
  verify({ ...original, revision: "wrong" }, "sent", "proof/1", 2);
  verify(original, "not-delivered", " ", 2);
  unlinkSync(`${db}.${original.attempt}.lock`); // only the journal survived the restore
  verify(original, "sent", "proof/1");
  verify(original, "not-delivered", "stale", 2);
  assert.equal(status(b).evidence, "proof/1");
  call(sender([a]), 3);
  assert.equal(received(), "one\nchanged\n");
  assert.equal(readFileSync(db).includes(Buffer.from("changed\n")), false);
});

test("a crash after acceptance leaves a queryable attempt and live senders cannot be released (INV-3228)", async () => {
  const { cwd, env, received, call, sender, status, verify } = deliveryFixture();
  const process = spawn("python3", ["delivery.py", ...sender(["A"], "python3", "-c", [
    "import os, sys, time",
    "with open('received','ab') as out: out.write(sys.stdin.buffer.read())",
    "print('accepted', flush=True)",
    "for i in range(600):",
    "  if os.path.exists('finish'): break",
    "  time.sleep(0.05)",
  ].join("\n"))], { cwd, env, timeout: 30000 });
  const exited = once(process, "exit"), closed = once(process, "close");
  try {
    const [ready] = await once(process.stdout, "data", { signal: AbortSignal.timeout(15000) });
    assert.match(String(ready), /accepted/);
    const original = status("A");
    assert.equal(original.status, "pending");
    verify(original, "not-delivered", "premature", 2);
    call(sender(["B"])); // the first sender has not returned
    assert.ok(process.kill("SIGKILL"));
    assert.equal((await exited)[1], "SIGKILL");
    verify(original, "not-delivered", "still-in-flight", 2);
    call(sender(["A"]), 3);
  } finally {
    writeFileSync(join(cwd, "finish"), "");
    await closed;
  }
  call(sender(["A"]), 3);
  verify(status("A"), "sent", "readback/accepted");
  assert.equal(status("A").status, "sent");
  assert.equal(received(), "one\none\n");
});

test("a failed sender needs explicit final rejection before retry and late verification cannot release the next attempt (INV-3228)", () => {
  const { cwd, env, received, call, sender, status, verify } = deliveryFixture();
  call(sender(["A"], "/bin/sh", "-c", "exit 7"), 7);
  const first = status("A");
  assert.equal(first.status, "pending");
  call(sender(["A"]), 3);
  verify(first, "not-delivered", "provider/rejected");
  call(sender(["A"]));
  const second = status("A");
  assert.notEqual(second.attempt, first.attempt);
  verify(first, "not-delivered", "late", 2);
  assert.deepEqual(status("A"), second);
  const badDB = spawnSync("python3", ["delivery.py", ...sender(["B"])], { cwd, env: { ...env, ALERT_LOOP_DB: cwd }, timeout: 10000 });
  assert.equal(badDB.status, 2);
  assert.equal(received(), "one\n");
});
