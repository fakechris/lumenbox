import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { appendFileSync } from "node:fs";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ExceptionLedger, noteRoutineHelp, noteRoutineEnd } from "../host/exceptions.ts";
import { Scheduler } from "../host/schedule.ts";
import { decisionsFor, routineAttention } from "./decisions.ts";
import { exceptionRoute, type ExceptionRouteDeps } from "./exception-routes.ts";

useTempDirCleanup();

function setup() {
  const dir = tempDir("duty-display-"), path = join(dir, "failures");
  let tick = Date.now();
  const ledger = () => new ExceptionLedger(path, { now: () => new Date(++tick) });
  const scheduler = new Scheduler({ path: join(dir, "runs"), due: async () => [], defaultAgent: () => "ada",
    run: async () => { throw new Error("a view action started work"); } });
  const scope = { person: "alice", mayRead: true, mayAct: true, member: true };
  const empty = () => [];
  const world = {
    tasks: empty, questions: empty, approvals: empty, drafts: empty, paused: empty, exceptions: () => ledger().list(),
    ...routineAttention(scheduler, () => "alice", () => "home", id => ({ id, name: id })),
    undeliverable: empty, unanswered: empty, nameOf: (id: string) => id, personIds: () => new Set(["alice", "lee"]), agentIds: () => new Set(["ada", "bea"]),
    chatKeyOf: () => undefined, active: () => false, checkPending: () => false, workOf: () => "", defaultBoxId: () => "home",
  };
  const read = () => decisionsFor(world, { principalId: scope.person, all: false, role: "admin", identities: [scope.person],
    sees: { agent: () => scope.mayRead, box: () => scope.member, task: () => true } });
  const select = async (hidden = false) => {
    const view = await read();
    return (hidden ? view.history ?? [] : view.mine).flatMap(row =>
      row.dutyView ? [{ id: row.ref, snapshot: row.dutyView.snapshot }] : []);
  };
  const send = async (items: unknown, action = "archive") => {
    const deps: ExceptionRouteDeps = {
      ledger: ledger(), viewer: { person: scope.person, admin: true }, by: () => scope.person,
      readJson: async () => ({ items, action, by: "alice" }), mayRead: () => scope.mayRead, refused: () => !scope.mayAct,
      duty: { scheduler, people: empty, onDuty: () => scope.member }, titleOf: () => "", retry: {} as ExceptionRouteDeps["retry"],
    };
    return (await exceptionRoute("POST /api/exceptions/duty", deps))!.status;
  };
  return { scheduler, ledger, read, send, select, scope, path };
}

test("one reversible view edit survives restart and compaction, preserves help and never swallows a later report", async () => {
  const { ledger, read, send, select, path } = setup();
  noteRoutineHelp(ledger(), "watch", "ada", "input", "alice", ["A", "B"]);
  noteRoutineHelp(ledger(), "watch", "ada", "risk", "alice", ["C"]);
  const batch = await select(), before = ledger().list();
  assert.equal(batch.length, 3);
  noteRoutineHelp(ledger(), "watch", "ada", "credential", "alice", ["D"]);
  assert.equal(await send(batch), 200);
  assert.equal(await send(batch), 409);
  ledger().compact();
  const view = await read();
  assert.deepEqual(view.mine.map(item => item.duty?.alertId), ["D"]);
  assert.equal(view.history?.length, 3);
  for (const previous of before) {
    const { display, ...unchanged } = ledger().get(previous.id)!;
    assert.equal(display?.by, "alice");
    assert.deepEqual(unchanged, previous);
  }
  assert.equal(await send(await select(true), "restore"), 200);
  assert.equal(await send(batch), 409, "restoring cannot reactivate a stale archive request");
  assert.equal((await read()).mine.length, 4);
  assert.equal(await send(await select()), 200);
  appendFileSync(path, '{"e":"display","entries":['); // torn restore must not affect any entry
  assert.equal((await select(true)).length, 4);
  noteRoutineHelp(ledger(), "watch", "ada", "input", "alice", ["B"]);
  assert.deepEqual((await read()).mine.map(item => item.duty?.alertId), ["B"]);
  noteRoutineEnd(ledger(), "watch", "ada", "done", undefined, undefined, ["A"]);
  noteRoutineHelp(ledger(), "watch", "ada", "input", "alice", ["A"]);
  assert.equal((await select()).length, 2);
  assert.equal((await select(true)).length, 2);
});

test("each batch rechecks scope, authority and episode snapshot without partial success", async () => {
  const { ledger, scope, send, select } = setup();
  noteRoutineHelp(ledger(), "watch", "ada", "input", "alice", ["A", "B"]);
  const batch = await select();
  for (const payload of [[], null, [null], [batch[0], batch[0]], [...batch, { id: "missing" }], [{ ...batch[0], snapshot: "" }]]) {
    assert.equal(await send(payload), 409);
  }
  for (const [key, agent] of [["watch@other", "ada"], ["watch", "bea"], ["another", "ada"]] as const) {
    noteRoutineHelp(ledger(), key, agent, "input", "alice", ["X"]);
    assert.equal(await send(await select()), 409);
  }
  scope.person = "admin";
  assert.equal(await send(batch), 409);
  scope.person = "alice";
  for (const flag of ["mayRead", "member", "mayAct"] as const) {
    scope[flag] = false;
    assert.notEqual(await send(batch), 200);
    scope[flag] = true;
  }
  noteRoutineHelp(ledger(), "watch", "ada", "input", "alice", ["A"]);
  assert.equal(await send(batch), 409);
  assert.ok(ledger().list().every(e => !e.display));
  const fresh = (await select()).filter(item => batch.some(row => row.id === item.id));
  assert.equal(await send(fresh), 200);
  const restore = await select(true);
  assert.ok(ledger().duty(fresh[1]!.id, 0, { by: "alice", action: "handoff", target: "lee" }));
  assert.equal(await send(restore, "restore"), 409);
  assert.equal((await select(true)).length, 1);
  scope.person = "lee";
  assert.equal((await select()).length, 1);
});

test("live blockers override old preferences, unrelated help can still move to history", async () => {
  const { ledger, scheduler, select, send, read } = setup();
  noteRoutineHelp(ledger(), "watch", "ada", "input", "alice", ["A", "B"]);
  const batch = await select();
  const base = { slug: "watch", run: "one", at: new Date().toISOString(), agent: "ada", alertIds: ["A"] };
  scheduler.holds.replay({ ...base, event: "held" });
  assert.equal(await send(batch), 409);
  scheduler.holds.release("watch");
  assert.equal(await send(batch), 200);
  scheduler.incidents.note({ ...base, event: "started" });
  scheduler.incidents.note({ ...base, event: "receipt", receipt: { kind: "send", id: "pending", status: "pending", attempt: "one" } });
  assert.deepEqual((await read()).mine.flatMap(row => row.duty ? [row.duty.alertId] : []), ["A"]);
  assert.equal((await select(true)).length, 1);
  assert.equal(scheduler.incidents.waiting("watch").length, 1);
  scheduler.incidents.note({ ...base, event: "finished", effect: "unknown" });
  assert.equal((await select(true)).length, 1);
  assert.equal((await read()).mine.filter(row => row.duty).length, 1);
  const linked = { kind: "routine" as const, notice: true as const, agent: "ada", subject: "linked", reason: "help", help: { kind: "input" as const, owner: "alice" } };
  ledger().failed({ ...linked, task: "live" });
  ledger().failed({ ...linked, urgent: true });
  assert.equal((await select()).length, 0);
});

test("an unknown command never revives an archived batch or counts as a decision (INV-3600)", async () => {
  const { ledger, scheduler, select, send, read } = setup();
  noteRoutineHelp(ledger(), "watch", "ada", "input", "alice", Array.from({length: 40}, (_, i) => "item-" + i));
  assert.equal(await send(await select()), 200);
  scheduler.incidents.note({ slug: "watch", run: "later", agent: "ada", at: new Date().toISOString(), event: "finished", effect: "unknown" });
  const view = await read();
  assert.equal(view.mine.length, 0);
  assert.equal(view.unread.filter(item => item.receiptCheck).length, 1);
  assert.equal((await select(true)).length, 40);
  noteRoutineHelp(ledger(), "watch", "ada", "input", "alice", ["fresh"]);
  assert.equal((await select()).length, 1);
  assert.equal(await send(await select()), 200);
  assert.equal(scheduler.incidents.waiting("watch").length, 1);
});
