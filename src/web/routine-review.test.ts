import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Scheduler } from "../host/schedule.ts";
import { RoutineGrantLedger, routineContentHash } from "../host/routine-grants.ts";
import { parseSkillFile } from "../host/skills.ts";
import { processOf } from "../host/routine-process.ts";
import { routineReview } from "./routine-review.ts";

useTempDirCleanup();

async function fixture(repeated = false, plain = false) {
  const path = join(tempDir("revisions-"), "runs");
  const files = { "SKILL.md": plain ? "Check stock" : "---\nprocess: Inventory\n---\nCheck stock", "check.sh": "old" };
  const hook = { slug: "watch", boxId: "ops", name: "Watch", path: "/watch", webhook: true, ...processOf(parseSkillFile(files["SKILL.md"])) };
  const entries: unknown[] = [], prompts: string[] = [], model: string[] = [];
  const reports: import("../host/routine-resolve.ts").RoutineResultRecord[] = [];
  const state = { by: "owner", offline: false, sends: 0, revoked: 0, fail: false, hold: false };
  let release: () => void = () => {};
  const boot = () => new Scheduler({
    path, definition: async () => routineContentHash(files), homeBox: () => "home", defaultAgent: () => "ada", due: async () => [], hooked: async () => [hook],
    readInput: () => entries,
    run: async (...args) => { args[9]?.onAdmitted?.(); prompts.push(args[1]); return { result: "blocked" }; },
    runAndSay: async (_a, text, _tools, _slug, run) => {
      prompts.push(text);
      const turnId = run!.id;
      reports.push({ id: turnId, agentId: "ada", source: run!.source!, at: new Date().toISOString(), slug: "watch",
        deliver: "main", text: "private report", sha256: "digest", delivered: true, verdict: "push_now", reason: "private" });
      entries.push({ role: "user", text, causedBy: [run!.source!.messageId], turnId },
        { role: "assistant", turnId, blocks: [{ type: "tool_use", id: "read", name: "read_file", input: { path: "orders.json" } }] },
        { role: "user", turnId, blocks: [{ type: "tool_result", tool_use_id: "read", content: [{ type: "text", text: "recorded value " + prompts.length }] }] },
        { role: "assistant", turnId, blocks: [{ type: "tool_use", id: "exec", name: "bash" }] },
        { role: "user", turnId, blocks: [{ type: "tool_result", tool_use_id: "exec", content: "historical shell verdict" }] });
      if (state.hold) await new Promise<void>(resolve => { release = resolve; });
      await run!.incident!.send("chat", "alert", "alert", async () => { state.sends++; return { delivered: true }; });
      return state.fail ? { result: "blocked", code: "help_input", reason: "units", said: "missing" } : { result: "done", said: "historical answer" };
    },
  });
  let scheduler = boot();
  const fire = (alertId: string) => scheduler.fireWebhook(hook, JSON.stringify({ alertId }), undefined, { wait: true });
  const scope = { key: "watch@ops", agent: "ada", base: routineContentHash(files) };
  const hash = () => scheduler.revisions.grantHash(scope.key, scope.agent, routineContentHash(files));
  const review = async (action: string, fields = {}) => routineReview(scheduler, { slug: "watch", boxId: "ops", action, ...fields }, {
    person: () => state.by, owner: () => "owner", allowed: (agent, box) => agent === "ada" && box === "ops",
    resolve: async () => ({ boxId: "ops", files, contentHash: hash(), dir: "/watch", slug: "watch" }),
    results: () => {
      if (state.offline) throw new Error("unavailable");
      return reports;
    },
    entries: () => entries, revoke: () => { state.revoked++; },
    draft: async (_, text) => {
      model.push(text);
      if (text.startsWith("Suggest")) return "Normalize units.";
      return JSON.stringify({ result: "done", answer: "a prediction", human: false, actions: ["send alert"] });
    },
  });
  await fire("CONTROL-M31");
  if (repeated) await scheduler.fireWebhook(hook, "same order", undefined, { wait: true });
  state.fail = true;
  if (repeated) await scheduler.fireWebhook(hook, "same order", undefined, { wait: true });
  else await fire("FAILURE-J22");
  return { state, hash, files, fire, review, scope, model, prompts, release: () => release(), reboot: () => { scheduler = boot(); return scheduler; } };
}

test("replay is isolated, approval is versioned and rollback preserves incident receipts across restarts", async () => {
  const f = await fixture();
  const inspect = await f.review("inspect");
  assert.equal(inspect.status, 200);
  const result = await f.review("compare", inspect.body);
  assert.equal(result.status, 200);
  assert.equal(f.model.length, 5);
  assert.match(f.model[0]!, /"textStatus":"delivered"/);
  assert.doesNotMatch(f.model[0]!, /private report/);
  assert.ok(f.model.slice(1).every(p => !p.includes('"followup"')));
  assert.ok(!f.model[0]!.includes("CONTROL-M31"));
  assert.ok(f.model.slice(1).every(p => !p.includes("historical answer")));
  assert.match(f.model[1]!, /recorded value/);
  assert.ok(f.model.slice(1).every(p => !p.includes("historical shell verdict")));
  const report = result.body as unknown as Awaited<ReturnType<typeof import("../host/routine-replay.ts").compareRoutine>>;
  assert.deepEqual(report.comparisons.map(c => c.changes.baselineMismatch), [true, false]);
  assert.ok(report.comparisons.every(c =>
    c.actual.tools.some(t => t.name === "bash" && !t.replayed && t.output === "historical shell verdict")));
  assert.equal(f.state.sends, 2);
  const base = f.hash();
  const apply = () => f.review("approve", { ...result.body, proposal: "client substitution", by: "fake" });
  f.state.by = "someone";
  const refused = await f.review("inspect");
  assert.equal(refused.status, 403);
  assert.equal((refused.body as { code?: string }).code, "routine-review-access");
  assert.equal((await apply()).status, 403);
  f.state.by = "owner";
  f.state.hold = true;
  const outstanding = f.fire("OTHER");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await apply()).status, 409);
  assert.doesNotMatch(f.prompts.at(-1)!, /Normalize units/);
  f.release();
  await outstanding;
  f.state.hold = false;
  const approved = await apply();
  assert.equal(approved.status, 200);
  assert.equal((await apply()).status, 409);
  const first = f.hash();
  assert.notEqual(first, base);
  const live = f.reboot();
  assert.equal(live.revisions.history(f.scope)[0]?.by, "owner");
  await f.fire("FAILURE-J22");
  assert.match(f.prompts.at(-1)!, /Normalize units/);
  assert.equal(f.state.sends, 3);
  const version = live.revisions.head(f.scope);
  assert.equal(live.runs(f.scope.key)[0]?.process?.amendment, version);
  assert.equal((await f.review("rollback", { version, restore: f.scope.base })).status, 200);
  const restored = f.reboot();
  assert.notEqual(f.hash(), first);
  assert.notEqual(f.hash(), base);
  assert.equal(restored.revisions.history(f.scope).length, 2);
  f.state.fail = false;
  await f.fire("FAILURE-J22");
  assert.doesNotMatch(f.prompts.at(-1)!, /Normalize units/);
  assert.equal(f.state.sends, 3);
  assert.equal(f.state.revoked, 2);
});

test("another box, a changed helper script or a forged ticket cannot activate a proposal", async () => {
  const f = await fixture();
  assert.equal((await f.review("inspect", { boxId: "other" })).status, 403);
  const report = await f.review("compare", (await f.review("inspect")).body);
  assert.equal(report.status, 200);
  assert.equal((await f.review("approve", { ...report.body, ticket: "bogus" })).status, 409);
  f.files["check.sh"] = "edited";
  assert.equal((await f.review("approve", report.body)).status, 409);
  assert.equal(f.state.revoked, 0);
});

test("the control differs in trigger data, not just in the previous run history", async () => {
  const f = await fixture(true);
  const view = await f.review("inspect");
  const compared = await f.review("compare", view.body);
  assert.equal(compared.status, 200);
  assert.match(f.model[3]!, /CONTROL-M31/);
  assert.doesNotMatch(f.model[0]!, /historical answer/);
});

test("an older request can resume once under current approved guidance without losing its origin", async () => {
  const f = await fixture();
  const before = f.reboot();
  const original = before.runs(f.scope.key)[0]!;
  const report = await f.review("compare", (await f.review("inspect")).body);
  assert.equal((await f.review("approve", report.body)).status, 200);
  const now = f.reboot();
  assert.ok((await now.resumeDuty(f.scope.key, {
    action: "answer", instruction: "new information", agent: "ada", by: "owner", accept: () => true,
    origin: { runId: original.run!, channel: "webhook" }, alertId: "FAILURE-J22",
  })).ok);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(f.prompts.at(-1)!, /FAILURE-J22/);
  assert.equal(f.prompts.at(-1)!.split("Normalize units.").length, 2);
  const resumed = now.runs(f.scope.key)[0]!;
  assert.equal(resumed.source?.resumedFrom, original.run);
  assert.equal(resumed.process?.amendment, now.revisions.head(f.scope));
  assert.equal(original.process?.amendment, undefined);
});

test("samples are scoped to the full definition, including helpers", async () => {
  const f = await fixture();
  f.files["check.sh"] = "new collector";
  await f.fire("SECOND-FAILURE");
  const view = await f.review("inspect");
  assert.equal(view.status, 200);
  assert.ok("failed" in view.body && view.body.failed);
  assert.ok("control" in view.body && !view.body.control);
  assert.equal((await f.review("compare", view.body)).status, 409);
  assert.equal(f.model.length, 0);
});

test("a torn final revision cannot erase earlier approvals or break subsequent restarts", async () => {
  const { appendFileSync } = await import("node:fs");
  const { RoutineRevisions } = await import("../host/routine-revisions.ts");
  const path = join(tempDir("revisions-"), "rows"), scope = { key: "watch", agent: "ada", base: "original" };
  const row = new RoutineRevisions(path).change(scope, scope.base, "owner", { text: "check", evidence: "ok", samples: [] })!;
  appendFileSync(path, '{"id":"unfinished');
  const next = new RoutineRevisions(path);
  assert.equal(next.head(scope), row.id);
  const restored = next.change(scope, row.id, "owner", { restore: scope.base })!;
  assert.equal(new RoutineRevisions(path).head(scope), restored.id);
});

test("undo walks back through approved content across restarts and reports changed helper files", async () => {
  const f = await fixture();
  const ledger = f.reboot().revisions;
  const approve = (text: string) => ledger.change(f.scope, ledger.head(f.scope), "owner", { text, evidence: "review", samples: [] })!;
  const a = approve("alpha"), b = approve("beta");
  f.files["check.sh"] = "replacement";
  const view = await f.review("inspect");
  assert.ok("inactive" in view.body && view.body.inactive);
  await f.fire("CHANGED");
  assert.equal(f.reboot().runs(f.scope.key)[0]?.process?.guidanceInactive, true);
  f.files["check.sh"] = "old";
  assert.equal((await f.review("rollback", { version: b.id, restore: a.id })).status, 200);
  const next = f.reboot().revisions;
  assert.equal(next.previous(f.scope), f.scope.base);
  const version = next.head(f.scope);
  assert.equal((await f.review("rollback", { version, restore: b.id })).status, 409);
  assert.equal((await f.review("rollback", { version, restore: f.scope.base })).status, 200);
  const end = f.reboot().revisions;
  assert.equal(end.previous(f.scope), undefined);
  assert.equal(end.history(f.scope).at(-1)?.text, "");
  assert.equal(new Set(end.history(f.scope).map(r => r.id)).size, 4);
});

test("damaged history leaves the host available without reactivating partial guidance or grants", async () => {
  const { writeFileSync, readFileSync } = await import("node:fs");
  const path = join(tempDir("damaged-history-"), "runs");
  const { RoutineRevisions } = await import("../host/routine-revisions.ts");
  const ledger = new RoutineRevisions(path + ".revisions");
  const scope = { key: "watch", agent: "mia", base: "old" };
  const row = ledger.change(scope, scope.base, "owner", { text: "first", evidence: "", samples: [] })!;
  const damaged = JSON.stringify(row) + "\nnot-json\n" + JSON.stringify({ ...row, id: "second", parent: row.id }) + "\n";
  writeFileSync(path + ".revisions", damaged);
  const scheduler = new Scheduler({ path, defaultAgent: () => "mia", due: async () => [], run: async () => {},
    hooked: async () => [{ slug: "watch", name: "Watch", path: "/watch", webhook: true }] });
  assert.equal((await scheduler.status())[0]?.historyUnavailable, true);
  assert.throws(() => scheduler.revisions.grantHash("watch", "mia", "old"), /unavailable/);
  assert.equal(readFileSync(path + ".revisions", "utf8"), damaged);
});

test("an owner grants a declared route without a draft, command, send or process review", async () => {
  const root = tempDir("route-approval-");
  const file = join(root, "grants");
  const grants = new RoutineGrantLedger({ path: file });
  const files = { "SKILL.md": "v1" };
  const declared = [{ action: "send_alert" as const, channel: "team", target: "room" }];
  const hook = { slug: "watch", boxId: "ops", name: "Watch", path: "/watch", webhook: true as const, hostOutbound: true };
  const scheduler = new Scheduler({ path: join(root, "runs"), homeBox: () => "home", defaultAgent: () => "ada",
    due: async () => [], hooked: async () => [hook], run: async () => assert.fail("approval cannot start a run") });
  let signedIn: string | undefined = "owner", allowed = true, loseAccess = false;
  const review = (action: string, data = {}) => routineReview(scheduler, { slug: "watch", boxId: "ops", action, ...data }, {
    person: () => "owner", signedIn: () => signedIn, owner: () => "owner", allowed: () => allowed, grants,
    resolve: async () => {
      if (loseAccess) allowed = false;
      return { boxId: "ops", slug: "watch", files, declared, contentHash: routineContentHash(files), dir: "/watch" };
    },
    entries: () => [], draft: async () => assert.fail(), revoke: () => assert.fail(),
  });
  const peek = await review("routes");
  assert.equal(peek.status, 200);
  const { agent, contentHash } = peek.body as { agent: string; contentHash: string };
  const selected = { agent, contentHash, operation: "send_alert", channel: "team", target: "room" };
  for (const change of [{ agent: "other" }, { target: "different" }, { channel: "elsewhere" }, { operation: "send_message" }])
    assert.equal((await review("grantRoute", { ...selected, ...change })).status, 409);
  signedIn = undefined;
  assert.equal((await review("grantRoute", selected)).status, 403);
  signedIn = "owner";
  loseAccess = true;
  assert.equal((await review("grantRoute", selected)).status, 403);
  loseAccess = false; allowed = true;
  files["SKILL.md"] = "v2";
  assert.equal((await review("grantRoute", selected)).status, 409);
  assert.equal(grants.list().length, 0);
  const next = { ...selected, contentHash: routineContentHash(files) };
  assert.equal((await review("grantRoute", next)).status, 200);
  const proof = new RoutineGrantLedger({ path: file }).activeProof("watch", "ada");
  assert.equal(proof?.by, "user:owner");
  assert.deepEqual(proof?.grants, declared);
  assert.equal(proof?.contentHash, next.contentHash);
});

test("removing the last route across a restart requires a current owner release, even without a prior grant", async () => {
  const path = join(tempDir("route-binding-"), "runs");
  const hook = { slug: "watch", boxId: "ops", name: "Watch", path: "/watch", webhook: true as const, hostOutbound: true };
  const seen: boolean[] = [];
  const boot = () => new Scheduler({ path, homeBox: () => "home", defaultAgent: () => "ada", due: async () => [], hooked: async () => [hook],
    run: async (_agent, _prompt, _delivery, _slug, _tools, _when, _id, _origin, _urgency, run) => {
      seen.push(!!run?.hostOutbound);
      return { result: "done" };
    } });
  const fire = async (scheduler: Scheduler) => {
    const answer = await scheduler.fireWebhook(hook, "event", undefined, { wait: true });
    assert.ok(answer.ok, JSON.stringify(answer));
  };
  await fire(boot());
  hook.hostOutbound = false;
  let scheduler = boot();
  await fire(scheduler);
  assert.deepEqual(seen, [true, true]);
  let owner = "chris", version = "edited", revoked = 0, oldCatalog = false;
  const grants = new RoutineGrantLedger({ path: path + ".grants" });
  const review = (action: string, fields = {}) => routineReview(scheduler, { slug: hook.slug, boxId: hook.boxId, action, ...fields }, {
    owner: () => owner, person: () => "chris", signedIn: () => "chris", allowed: () => true, grants,
    refresh: async () => {
      hook.hostOutbound = oldCatalog;
      return oldCatalog ? { outbound: [{ action: "send_alert" as const, channel: "team", target: "room" }] } : {};
    },
    resolve: async () => ({ slug: hook.slug, boxId: hook.boxId, contentHash: version, dir: "/watch", files: { "SKILL.md": version } }),
    entries: () => [], draft: async () => assert.fail(), revoke: () => { revoked++; },
  });
  const peek = await review("routes");
  assert.equal(peek.status, 200);
  const ticket = peek.body as { agent: string; binding: string; contentHash: string };
  assert.ok(ticket.binding);
  owner = "another";
  assert.equal((await review("releaseRoutes", ticket)).status, 403);
  owner = "chris";
  version = "other";
  assert.equal((await review("releaseRoutes", ticket)).status, 409);
  version = "edited";
  assert.equal((await review("releaseRoutes", { ...ticket, binding: "old" })).status, 409);
  version = "---\nagent: other\n---\n";
  assert.equal((await review("releaseRoutes", { ...ticket, contentHash: version })).status, 409);
  version = "edited";
  oldCatalog = true;
  assert.equal((await review("releaseRoutes", ticket)).status, 409);
  oldCatalog = false;
  assert.equal((await review("releaseRoutes", ticket)).status, 200);
  assert.equal((await scheduler.status({ includeListeners: true })).find(r => r.slug === hook.slug)?.hostOutbound, undefined);
  assert.equal(revoked, 1);
  await fire(boot());
  assert.deepEqual(seen, [true, true, false]);
  hook.hostOutbound = true;
  await fire(boot());
  hook.hostOutbound = false;
  scheduler = boot();
  assert.equal((await review("releaseRoutes", ticket)).status, 409);
  assert.equal(revoked, 1);
});

test("the next run gets a bounded failure signal after restart, never in the replay input", async () => {
  const f = await fixture();
  await f.fire("SECOND");
  assert.doesNotMatch(f.prompts.at(-1)!, /repeat outcome/);
  f.reboot();
  f.state.fail = false;
  await f.fire("THIRD");
  assert.match(f.prompts.at(-1)!, /repeat outcome.*blocked/);
  const sends = f.state.sends;
  assert.equal(f.model.length, 0);
  const report = await f.review("compare", (await f.review("inspect")).body);
  assert.equal(report.status, 200);
  assert.equal(f.model.length, 5);
  assert.ok(f.model.every(p => !p.includes("repeat outcome")));
  assert.equal(f.state.sends, sends);
  await f.fire("FOURTH");
  assert.doesNotMatch(f.prompts.at(-1)!, /repeat outcome/);
});

test("editing a helper resets learning even if the trigger and instructions look the same", async () => {
  const f = await fixture();
  await f.fire("SECOND");
  f.files["check.sh"] = "changed";
  await f.fire("THIRD");
  assert.doesNotMatch(f.prompts.at(-1)!, /repeat outcome/);
});

test("a verified routine without a process can learn and simulate, never activate guidance", async () => {
  const f = await fixture(false, true);
  await f.fire("SECOND");
  const scheduler = f.reboot();
  await f.fire("THIRD");
  assert.match(f.prompts.at(-1)!, /repeat outcome/);
  const sends = f.state.sends;
  const inspect = await f.review("inspect");
  assert.equal(inspect.status, 200);
  const result = await f.review("compare", inspect.body);
  assert.equal(result.status, 200);
  assert.ok("previewOnly" in result.body && result.body.previewOnly);
  assert.ok(!("ticket" in result.body));
  assert.equal((await f.review("approve", result.body)).status, 403);
  assert.equal((await f.review("rollback", result.body)).status, 403);
  assert.equal(f.state.revoked, 0);
  assert.equal(f.state.sends, sends);
  assert.equal(scheduler.revisions.history(f.scope).length, 0);
  f.state.by = "someone";
  assert.equal((await f.review("inspect")).status, 403);
});

test("an unavailable results ledger does not prevent the original comparison", async () => {
  const f = await fixture();
  f.state.offline = true;
  const inspect = await f.review("inspect");
  assert.equal(inspect.status, 200);
  assert.equal((await f.review("compare", inspect.body)).status, 200);
  assert.doesNotMatch(f.model[0]!, /"followup"/);
});
