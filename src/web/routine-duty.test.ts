import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ExceptionLedger, noteRoutineEnd, noteRoutineHelp } from "../host/exceptions.ts";
import { buildTurnPrompt } from "../host/prompt.ts";
import { Scheduler, parseSchedule } from "../host/schedule.ts";
import { handler, type HelpKind } from "../host/routine-help.ts";
import { exceptionRoute, type ExceptionRouteDeps } from "./exception-routes.ts";

useTempDirCleanup();

function fixture(kind: HelpKind, refuse: string | false = false) {
  const dir = tempDir("duty-"), path = join(dir, "issues");
  const ledger = new ExceptionLedger(path);
  const calls: string[] = [];
  const open = () => noteRoutineHelp(ledger, "watch", "ada", kind, "alice", ["A"]);
  open();
  const id = ledger.list()[0]!.id;
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  const scheduler = new Scheduler({
    path: join(dir, "runs"), due: async () => [{ slug: "watch", name: "Watch", path: "/watch", schedule: parsed.schedule }], defaultAgent: () => "ada",
    hooked: async () => [{ slug: "watch", name: "Watch", path: "/watch", webhook: true }],
    run: async (...args) => {
      calls.push(args[1]);
      if (refuse === "no-admission") return { result: "done" };
      if (refuse) return { result: "failed", code: refuse };
      args[9]?.onAdmitted?.();
      return { result: "done", said: "Which warehouse?" };
    },
    finished: (skill, agent, result, reason, code, ids) => noteRoutineEnd(ledger, skill.slug, agent, result, reason, code, ids),
  });
  const people = ["alice", "bob", "admin", "outsider", "reader"].map(id => ({
    id, identities: [id], name: id, role: id === "admin" ? "admin" as const : id === "reader" ? "viewer" as const : "driver" as const,
  }));
  const send = async (person: string, action: string, version: number, target?: string, text?: string) => {
    const deps: ExceptionRouteDeps = {
      ledger, viewer: { person, admin: person === "admin" },
      by: () => person, readJson: async () => ({ id, action, version, target, text, by: "forged" }),
      mayRead: () => true, refused: () => false, titleOf: () => "", retry: {} as ExceptionRouteDeps["retry"],
      duty: { people: () => people, scheduler, onDuty: (_, id, admin) => people.some(p => p.id === id && id !== "outsider" && p.role !== "viewer" && (!admin || p.role === "admin")) },
    };
    return (await exceptionRoute(action === "dismiss" ? "POST /api/exceptions/dismiss" : "POST /api/exceptions/duty", deps))!.status;
  };
  return { ledger, path, calls, open, id, send };
}

test("shift survives replay and repeated failure, stale and concurrent answers cannot repeat a run", async () => {
  const { ledger, path, calls, open, id, send } = fixture("input");
  assert.equal(await send("alice", "handoff", 0, "reader"), 409);
  assert.equal(await send("alice", "handoff", 0, "outsider"), 409);
  assert.equal(await send("alice", "handoff", 0, "bob"), 200);
  open();
  ledger.compact();
  const replay = new ExceptionLedger(path).list();
  assert.equal(replay.length, 1);
  assert.equal(handler(replay[0]!.help!), "bob");
  assert.equal(replay[0]!.help!.duty![0]!.by, "alice");
  assert.equal(await send("alice", "answer", 1, undefined, "obsolete"), 404);
  assert.equal(await send("bob", "answer", 0, undefined, "obsolete"), 409);
  noteRoutineHelp(ledger, "watch", "ada", "input", "alice", ["B"]);
  const answer = () => send("bob", "answer", 1, undefined, "warehouse 4");
  assert.deepEqual((await Promise.all([answer(), answer()])).sort(), [200, 409]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.match(calls[0]!, /warehouse 4/);
  assert.ok(ledger.get(id)?.resolvedAt);
  assert.equal(ledger.list().filter(row => !row.resolvedAt && row.help).map(e => e.help!.alertId).join(), "B");
});

test("connection repair is admin-only and accepts no credential text", async () => {
  const { send, calls } = fixture("credential");
  assert.equal(await send("alice", "resume", 0), 409);
  assert.equal(await send("alice", "handoff", 0, "bob"), 409);
  assert.equal(await send("alice", "handoff", 0, "admin"), 200);
  assert.equal(await send("admin", "resume", 1, undefined, "secret"), 409);
  assert.equal(await send("admin", "resume", 1), 200);
  assert.equal(calls.length, 1);
});

test("a risk handoff cannot approve, declining asks for another route", async () => {
  const { send, calls } = fixture("risk");
  assert.equal(await send("alice", "handoff", 0, "bob"), 200);
  assert.equal(await send("bob", "approve", 1), 409);
  assert.equal(await send("bob", "answer", 1, undefined, "yes"), 409);
  assert.equal(await send("bob", "decline", 1), 200);
  assert.match(calls[0]!, /alternative without that action/);
});

test("asking a question leaves the same episode open even if the model reports done", async () => {
  const { send, ledger, id } = fixture("input");
  assert.equal(await send("alice", "ask", 0, undefined, "which field?"), 200);
  assert.equal(ledger.get(id)?.help?.duty?.at(-1)?.question, "Which warehouse?");
  assert.equal(ledger.list().filter(e => !e.help).length, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ledger.get(id)?.resolvedAt, undefined);
  assert.equal(await send("alice", "answer", 1, undefined, "unit cost"), 200);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(ledger.get(id)?.resolvedAt);
});

test("a real credential hold is only lifted after the connection check passes", async () => {
  const dir = tempDir("connection-"), ledger = new ExceptionLedger(join(dir, "exceptions"));
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  let missing = true, starts = 0;
  const scheduler = new Scheduler({
    path: join(dir, "runs"), defaultAgent: () => "ada",
    due: async () => [{ slug: "watch", name: "Watch", path: "/watch", schedule: parsed.schedule }],
    precheck: async () => missing ? { code: "missing_credentials", text: "missing" } : undefined,
    requestHelp: (key, agent, kind) => noteRoutineHelp(ledger, key, agent, kind, "alice"),
    finished: (skill, agent, result, why, code, ids) => noteRoutineEnd(ledger, skill.slug, agent, result, why, code, ids),
    run: async (...args) => { args[9]?.onAdmitted?.(); starts++; return { result: "done" }; },
  });
  assert.equal((await scheduler.runKey("watch")).ok, false);
  const entry = ledger.list().find(e => e.help)!;
  assert.ok(ledger.duty(entry.id, 0, { by: "alice", action: "handoff", target: "admin" }));
  const retry = () => scheduler.resumeDuty("watch", { by: "admin", agent: "ada", action: "resume", instruction: "recheck",
    accept: () => ledger.duty(entry.id, 1, { by: "admin", action: "resume" }) });
  assert.equal((await retry()).ok, false);
  assert.equal(scheduler.held().length, 1);
  missing = false;
  assert.ok((await retry()).ok);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 1);
  assert.equal(scheduler.held().length, 0);
  assert.ok(ledger.get(entry.id)?.resolvedAt);
});

test("a webhook duty response reads its exact input across restart even with a schedule of the same name", async () => {
  const dir = tempDir("original-"), ledger = new ExceptionLedger(join(dir, "exceptions"));
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  const messages: { role: string; text: string; causedBy: string[] }[] = [];
  let resumed = "", definition = "original";
  const make = () => new Scheduler({
    path: join(dir, "runs"), defaultAgent: () => "ada",
    due: async () => [{ slug: "watch", name: "Watch", path: "/watch", schedule: parsed.schedule }],
    hooked: async () => [{ slug: "watch", name: "Watch", path: "/watch", webhook: true }],
    requestHelp: (key, agent, kind, ids, origin) => noteRoutineHelp(ledger, key, agent, kind, "alice", ids, origin),
    readInput: () => messages, definition: async () => definition,
    run: async (_, prompt, _deliver, _slug, _tools, _when, _identity, _origin, _urgency, run) => {
      if (messages.length) { run?.onAdmitted?.(); resumed = prompt; return { result: "done" }; }
      const text = buildTurnPrompt([{ fromId: "user", fromName: "host", id: run!.source!.messageId, text: prompt, priority: false, receivedAt: new Date().toISOString() }]);
      messages.push({ role: "user", text, causedBy: [run!.source!.messageId] });
      run!.requestHelp!("input");
      return { result: "blocked", code: "help_input" };
    },
  });
  await make().fireWebhook({ slug: "watch" }, JSON.stringify({ alertId: "A", warehouse: 642 }));
  await new Promise(resolve => setImmediate(resolve));
  const entry = ledger.list().find(e => e.help)!;
  const resume = () => make().resumeDuty("watch", { by: "alice", action: "answer", alertId: "A", agent: "ada", origin: entry.help!.origin!,
    instruction: "use cost", accept: () => ledger.duty(entry.id, 0, { by: "alice", action: "answer" }) });
  const text = messages[0]!.text;
  messages[0]!.text = "other alert";
  assert.equal((await resume()).ok, false);
  messages[0]!.text = text;
  definition = "wider tools";
  assert.equal((await resume()).ok, false);
  assert.equal(resumed, "");
  definition = "original";
  assert.ok((await resume()).ok);
  assert.equal(resumed.split("Assigned alert IDs:").length, 2);
  assert.match(resumed, /642/);
  assert.match(resumed, /use cost/);
});

test("repair unblocks a pre-start webhook without inventing or replaying an event", async () => {
  const dir = tempDir("preflight-"), ledger = new ExceptionLedger(join(dir, "exceptions"));
  let missing = true, starts = 0;
  const scheduler = new Scheduler({
    path: join(dir, "runs"), defaultAgent: () => "ada", due: async () => [],
    hooked: async () => [{ slug: "watch", name: "Watch", path: "/watch", webhook: true }],
    precheck: async () => missing ? { code: "missing_credentials", text: "missing" } : undefined,
    requestHelp: (key, agent, kind, ids, origin) => noteRoutineHelp(ledger, key, agent, kind, "admin", ids, origin),
    run: async (...args) => { args[9]?.onAdmitted?.(); starts++; return { result: "done" }; },
  });
  assert.equal((await scheduler.fireWebhook({ slug: "watch" }, "original")).ok, false);
  const entry = ledger.list().find(e => e.help)!;
  missing = false;
  const repaired = await scheduler.resumeDuty("watch", { by: "admin", agent: "ada", action: "resume", origin: entry.help!.origin!,
    instruction: "recheck", accept: () => ledger.duty(entry.id, 0, { by: "admin", action: "resume" }) });
  assert.ok(repaired.repaired);
  ledger.repaired(entry.id, "admin");
  assert.ok(ledger.get(entry.id)?.resolvedAt);
  assert.equal(starts, 0);
  assert.ok((await scheduler.fireWebhook({ slug: "watch" }, "new event")).ok);
  assert.equal(starts, 1);
});

test("the handler or an operator can close legacy help without starting another run", async () => {
  for (const person of ["alice", "admin"]) {
    const { ledger, calls, id, send } = fixture("input");
    assert.equal(await send("bob", "dismiss", 0), 404);
    assert.equal(await send(person, "dismiss", 0), 200);
    assert.equal(ledger.get(id)?.resolvedBy, person);
    assert.ok(ledger.get(id)?.resolvedAt);
    assert.equal(calls.length, 0);
  }
});

for (const failure of ["desktop_unavailable", "definition_unavailable", "other", "no-admission"]) test("failed admission leaves the answer reusable: " + failure, async () => {
  const { ledger, id, send } = fixture("input", failure);
  assert.equal(await send("alice", "answer", 0, undefined, "unit cost"), 409);
  assert.equal(ledger.get(id)?.help?.duty?.length ?? 0, 0);
  assert.equal(ledger.list().length, 1);
});

test("the bus accepts the answer before a long-running job completes", async () => {
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  let finish!: () => void, accepted = 0;
  const work = new Promise<void>(resolve => { finish = resolve; });
  const scheduler = new Scheduler({
    path: null, defaultAgent: () => "ada",
    due: async () => [{ slug: "watch", name: "Watch", path: "/watch", schedule: parsed.schedule }],
    run: async (...args) => { args[9]!.onAdmitted!(); await work; return { result: "done" }; },
  });
  const result = await scheduler.resumeDuty("watch", { by: "alice", agent: "ada", action: "answer", instruction: "cost",
    accept: () => { accepted++; return true; } });
  assert.ok(result.ok);
  assert.equal(accepted, 1);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(accepted, 1);
});

test("answering A from a scheduled batch does not reassign B or replay its check output", async () => {
  const parsed = parseSchedule("@every 1h");
  assert.ok("schedule" in parsed);
  const messages: unknown[] = [], prompts: string[] = [];
  let trial = 0, origin = "";
  const scheduler = new Scheduler({
    path: null, defaultAgent: () => "ada",
    due: async () => [{ slug: "watch", name: "Watch", path: "/watch", schedule: parsed.schedule, check: "check.sh" }],
    check: async (_skill, _agent, tried) => tried === undefined ? { verdict: "changed", said: "2 new alerts: A B" }
      : { verdict: ++trial === 1 ? "changed" : "unchanged" },
    readInput: () => messages, requestHelp: () => {},
    run: async (...args) => {
      const run = args[9]!, id = run.source!.messageId;
      const text = buildTurnPrompt([{ fromId: "user", fromName: "host", id, text: args[1], priority: false, receivedAt: new Date().toISOString() }]);
      messages.push({ role: "user", text, causedBy: [id] });
      prompts.push(text);
      if (origin) { run.onAdmitted?.(); return { result: "done" }; }
      origin = run.id;
      return { result: "blocked", code: "help_input" };
    },
  });
  await scheduler.checks.try("watch");
  await scheduler.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(prompts[0]!, /Assigned alert IDs: \["A","B"\]/);
  assert.ok((await scheduler.resumeDuty("watch", { by: "alice", agent: "ada", action: "answer", instruction: "use cost",
    origin: { runId: origin }, alertId: "A", accept: () => true })).ok);
  assert.match(prompts[1]!, /Assigned alert IDs: \["A"\]/);
  assert.doesNotMatch(prompts[1]!, /"B"|A B/);
});

test("the help registry recognizes complete declared codes only", async () => {
  const { isHelpCode, helpText } = await import("../host/routine-help.ts");
  for (const name of Object.keys(helpText)) {
    assert.equal(isHelpCode("help_" + name), true);
    assert.equal(isHelpCode("help_" + name + "_extra"), false);
  }
  assert.equal(isHelpCode("help_"), false);
});
