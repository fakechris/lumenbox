// The product table of a task's status and what rides with it (INV-2851). Every door of the board is run over every
// combination of card status and goal state it can meet, and the result is held to three things: the board does what
// `transition` says (no door has rules of its own), the rules that are data decide every cell, and the sentences a
// person relies on hold in all of them — a goal the person paused or cleared is not set going by the host, work that
// was accepted is not sent back, a card that ended is not reopened by a recovery.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { newPursuit, type PausedReason, type Pursuit, type PursuitStatus, taskStatusFor } from "./goal-mode.ts";
import { AGING_ACTOR, GOAL_GATE_ACTOR } from "./task-actors.ts";
import { TASK_NUDGE_GAP_MS } from "./task-ageing.ts";
import { fingerprint } from "./task-close-words.ts";
import { actorKind, DIMENSIONS, type Dimension, type Door, DOORS, NOTE_ONLY_WRITERS, PURSUIT_RULES, RECOVERY_START, recoveryCard, ROOT_FOLLOWS, STATUS_GATES, type TaskMove, transition, transitionTable } from "./task-transition.ts";
import { type Task, TASK_STATUSES, type TaskStatus, TaskStore } from "./tasks.ts";
import { followRoot } from "./work-root-store.ts";
import { continueAcrossBudget } from "./long-request.ts";
import { settleDelivered } from "./review-settle.ts";
import { dispatchablePursuit } from "./request-settlement.ts";
import { QuestionWatch } from "./question-expiry.ts";

const T0 = new Date("2026-12-01T09:00:00Z"), NOW = new Date("2026-12-04T09:00:00Z");
const iso = (date: Date, minutes = 0) => new Date(date.getTime() + minutes * 60_000).toISOString();
const PERSON = "principal-chris", OTHER_PERSON = "principal-dana", ASSIGNEE = "mia", OTHER_AGENT = "zed";
const agents = { has: (id: string) => id === ASSIGNEE || id === OTHER_AGENT };
const ended = (status: TaskStatus) => status === "done" || status === "dropped";

/** Where a goal can stand; `none` is a card without one. */
const GOALS = ["none", "active", "active:answer", "verifying", "paused:person", "paused:stalled", "complete", "complete:answer", "cleared"] as const;
type Goal = (typeof GOALS)[number];
function pursuitOf(goal: Exclude<Goal, "none">): Pursuit {
  const [status, extra] = goal.split(":") as [PursuitStatus, string | undefined];
  const base = newPursuit({ objective: "Ship the importer", workId: "goal-1", now: T0, ...(extra === "answer" ? { completion: "answer" as const } : {}) });
  return { ...base, status, ...(status === "paused" ? { pausedReason: extra as PausedReason } : {}), ...(status === "cleared" ? { pausedReason: "person" as const } : {}) };
}

/** A card with every dimension set, so a door that drops one is seen. */
function card(status: TaskStatus, goal: Goal = "none", more: Partial<Task> = {}): Task {
  const task: Task = {
    id: "t7", title: "Ship the importer", status, requester: PERSON, assigneeId: ASSIGNEE, conversation: "main",
    waitingOn: "the supplier", blockedBy: ["t900"], snoozeUntil: iso(T0, -60), signOff: true,
    aging: { nudges: 1, lastNudgedAt: iso(NOW, -3 * 24 * 60), reason: "idle" },
    recoveries: [{ operationId: "op", attempt: 1, epoch: 1, at: iso(T0), status: "prepared" }],
    delivery: { action: "submit", version: "v1", by: ASSIGNEE, at: iso(T0) },
    flag: { by: "supervisor-1", note: "nobody looked for an hour", at: iso(T0) },
    mandate: { by: PERSON, strength: "explicit", grantedAt: iso(T0) },
    ...(goal !== "none" ? { pursuit: pursuitOf(goal) } : {}),
    createdAt: iso(T0, -7 * 24 * 60), updatedAt: iso(T0),
    history: [{ id: "first", at: iso(T0), by: PERSON, origin: "system", status, note: "created" }],
    ...more,
  };
  // The proposal saw the card as it stands, and its window is still open unless a test says otherwise.
  return more.closeProposal !== undefined ? task : { ...task, closeProposal: { by: ASSIGNEE, at: iso(T0), reason: "nothing left to do", decideBy: iso(NOW, 60), saw: fingerprint(task) } };
}

/** The board holding exactly this card, as if it had been read from disk. */
function boardWith(task: Task, ...others: Task[]): TaskStore {
  const tasks = new TaskStore(null);
  tasks.agents = agents;
  tasks.relocate([], [structuredClone(task), ...others]);
  return tasks;
}

/** A card as the rules compare it: every dimension, and nothing that differs by when or under which id a line was written. */
const facts = (task: Task) => Object.fromEntries(DIMENSIONS.map(name => [name, task[name]]));

/** Holds a door's result to what DOORS says of each dimension it keeps. */
function keeps(door: Door, before: Task, after: Task, named: readonly Dimension[] = [], where = ""): void {
  for (const name of DIMENSIONS) {
    const rule = DOORS[door].does[name];
    if (rule === "kept" || (rule === "named" && !named.includes(name))) assert.deepEqual(after[name], before[name], `${door} ${where}: ${name} is ${rule}`);
  }
}

const ACTORS = [PERSON, ASSIGNEE, GOAL_GATE_ACTOR, AGING_ACTOR, "host", OTHER_AGENT, OTHER_PERSON] as const;

test("update: the board moves a card exactly as the gates say, for every status, goal state, target and kind of actor", () => {
  const refusedBy = new Set<string>();
  const kinds: Record<string, Partial<Task>> = {
    plain: {},
    file: { brief: { requests: ["r"], fileDelivery: true, independent: false, adviceOnly: false, offline: false, signOff: false } },
    reviewer: { reviewerId: OTHER_AGENT },
    proposal: { proposedBy: ASSIGNEE },
    temporary: { temporary: true, createdBy: PERSON },
    cancelled: { workRoot: { state: { id: "w1", owner: ASSIGNEE, conversation: "main", generation: 1, epoch: 0, status: "cancelled", messages: [], peers: [], awaiting: [] } } },
    waiting: { blockedBy: ["t8"] },
  };
  const blocker = card("doing", "none", { id: "t8", blockedBy: undefined });
  let cells = 0, rewritten = 0;
  for (const [kind, more] of Object.entries(kinds)) for (const from of TASK_STATUSES) for (const goal of kind === "plain" ? GOALS : (["none"] as const)) for (const to of TASK_STATUSES) {
    for (const by of [...ACTORS, ...(kind === "reviewer" ? [OTHER_AGENT] : [])]) {
      const before = card(from, goal, more), where = `${kind} ${from}/${goal} → ${to} by ${actorKind(before, by, agents)}`;
      const tasks = boardWith(before, blocker);
      const said = transition(before, { door: "update", changes: { status: to } }, by, NOW, { tasks, agents });
      const got = tasks.update(before.id, { status: to }, by, undefined, NOW)!, after = tasks.get(before.id)!;
      cells += 1;
      if ("refused" in said) {
        refusedBy.add(said.rule);
        assert.equal(got.coerced, said.refused, where);
        assert.deepEqual(facts(after), facts(before), `${where}: a refused move changes nothing`);
        continue;
      }
      assert.equal(got.coerced, undefined, where);
      assert.deepEqual(facts(after), facts(said.task), `${where}: the board saved what the transition returned`);
      keeps("update", before, after, [], where);
      if (after.status !== to) { assert.equal(after.status, "dropped", where); rewritten += 1; }
      // The sentences the gates exist for, said without the table.
      const pursuit = before.pursuit, answered = pursuit?.completion === "answer" && pursuit.status === "complete";
      if (pursuit !== undefined && !answered && to !== from) {
        assert.ok(by === GOAL_GATE_ACTOR || (by === PERSON && (to === "dropped" || (from === "review" && to === "done"))), `${where}: a goal's card moved for somebody else`);
      }
      if (kind === "cancelled") assert.equal(to, "dropped", `${where}: cancelled work took a status`);
      if (kind === "reviewer" && to === "done") assert.notEqual(by, ASSIGNEE, `${where}: the assignee accepted its own work past a reviewer`);
      if (to === "done" || (to === "dropped" && kind !== "proposal")) assert.ok(by !== OTHER_PERSON && by !== (kind === "reviewer" ? "nobody" : OTHER_AGENT), `${where}: a stranger ended the work`);
      if (to === "dropped" && by === PERSON && pursuit !== undefined) assert.equal(after.pursuit!.status, "cleared", `${where}: the requester's drop clears the goal`);
      assert.equal(after.closeProposal === undefined, by === PERSON || after.status !== from, `${where}: a close proposal goes when its requester changes the card or anyone moves its status, and only then`);
      if (ended(after.status) && after.status !== from) assert.deepEqual([after.waitingOn, after.blockedBy, after.snoozeUntil, after.signOff], [undefined, undefined, undefined, true], `${where}: a card that ends waits on nothing`);
      assert.equal(after.aging!.nudges, by === AGING_ACTOR ? 1 : 0, `${where}: a move by anyone but the sweep answers the nudge`);
    }
  }
  assert.ok(cells > 2500, `${cells} cells`);
  assert.ok(rewritten > 0, "a temporary card its maker ends is dropped");
  assert.deepEqual([...refusedBy].sort(), STATUS_GATES.filter(gate => gate.refuses !== undefined).map(gate => gate.rule).sort(), "every gate refused something, and nothing else did");
});

test("update: what a change does not name survives it, and putting a nudged task off leaves the nudge count (snooze × ageing)", () => {
  for (const from of TASK_STATUSES) {
    const before = card(from), tasks = boardWith(before);
    tasks.update(before.id, { snoozeUntil: iso(NOW, 24 * 60) }, PERSON, undefined, NOW);
    const off = tasks.get(before.id)!;
    assert.deepEqual(off.aging, before.aging, `${from}: put off, the nudge is still unanswered`);
    assert.equal(off.history.at(-1)!.putOff, true);
    keeps("update", before, off, ["snoozeUntil"], `${from} put off`);
    tasks.update(before.id, { snoozeUntil: iso(NOW, 48 * 60), note: "after the audit" }, PERSON, undefined, new Date(NOW.getTime() + 60_000));
    assert.equal(tasks.get(before.id)!.aging!.nudges, 0, `${from}: put off with something said is an answer`);

    const named = boardWith(before);
    named.update(before.id, { waitingOn: null, blockedBy: [], signOff: false, snoozeUntil: null }, ASSIGNEE, undefined, NOW);
    const cleared = named.get(before.id)!;
    assert.deepEqual([cleared.waitingOn, cleared.blockedBy, cleared.signOff, cleared.snoozeUntil], [undefined, undefined, true, undefined], `${from}: the assignee cannot cancel sign-off`);
    named.update(before.id, { signOff: false }, PERSON, undefined, NOW);
    assert.equal(named.get(before.id)!.signOff, undefined, "the requester can withdraw it");
    assert.deepEqual(cleared.closeProposal, before.closeProposal, "and the assignee's own change does not answer its proposal");
  }
});

const TARGETS: readonly { name: string; change: (pursuit: Pursuit) => Pursuit }[] = [
  { name: "same", change: p => ({ ...p, spent: { ...p.spent, cost: p.spent.cost + 1 } }) },
  { name: "active", change: p => ({ ...p, status: "active", pausedReason: undefined }) },
  { name: "verifying", change: p => ({ ...p, status: "verifying", pausedReason: undefined }) },
  { name: "paused:person", change: p => ({ ...p, status: "paused", pausedReason: "person" }) },
  { name: "paused:stalled", change: p => ({ ...p, status: "paused", pausedReason: "stalled" }) },
  { name: "complete", change: p => ({ ...p, status: "complete", pausedReason: undefined }) },
  { name: "cleared", change: p => ({ ...p, status: "cleared", pausedReason: "person" }) },
];

test("pursuit: a write to a goal moves its card by the rules, for every card status, goal state, target and writer", () => {
  const decidedBy = new Map<string, number>();
  const reopened: string[] = [];
  for (const from of TASK_STATUSES) for (const goal of GOALS) for (const target of TARGETS) for (const by of [GOAL_GATE_ACTOR, "host", ASSIGNEE, PERSON]) {
    const before = card(from, goal), where = `${from}/${goal} → ${target.name} by ${actorKind(before, by, agents)}`, tasks = boardWith(before);
    const move: TaskMove = { door: "pursuit", change: target.change, note: "a write", ...(goal === "none" ? { initial: pursuitOf("active") } : {}) };
    const said = transition(before, move, by, NOW, { agents });
    const got = tasks.setPursuit(before.id, target.change, "a write", by, NOW, goal === "none" ? pursuitOf("active") : undefined), after = tasks.get(before.id)!;
    const background = by !== PERSON, was = before.pursuit;
    if ("refused" in said) {
      if (said.rule === "no-pursuit") assert.ok(goal === "none" && ended(from), `${where}: only a card that ended with no goal has none to write`);
      else decidedBy.set(said.rule, (decidedBy.get(said.rule) ?? 0) + 1);
      assert.equal(got, undefined, where);
      assert.deepEqual(facts(after), facts(before), `${where}: a refused write changes nothing`);
      continue;
    }
    decidedBy.set(said.rule!, (decidedBy.get(said.rule!) ?? 0) + 1);
    assert.deepEqual(facts(after), facts(said.task), `${where}: the board saved what the transition returned`);
    keeps("pursuit", before, after, [], where);
    const now = after.pursuit!;
    // The sentences, said without the table.
    if (was?.status === "cleared") assert.equal(now.status, "cleared", `${where}: a cleared goal was given another status`);
    if (was?.status === "paused" && was.pausedReason === "person" && background) assert.ok(now.status !== "active" && now.status !== "verifying", `${where}: the host set a goal going that a person paused`);
    if (was?.status === "paused" && was.pausedReason === "person" && background && now.status === "paused") assert.equal(now.pausedReason, "person", `${where}: the host relabelled a person's pause`);
    if (was !== undefined && was.status === now.status) assert.equal(after.status, from, `${where}: bookkeeping moved the card`);
    if (ended(from) && !ended(after.status)) {
      assert.equal(said.rule, "answered-request-taken-up-again", `${where}: a card that ended was reopened`);
      assert.equal(by, PERSON, `${where}: only the person's own word reopens a card that ended`);
      reopened.push(where);
    }
    if (from === "done") assert.notEqual(after.status, "review", `${where}: accepted work was sent back to review`);
    if (after.status !== from) assert.equal(after.status, taskStatusFor(now), `${where}: a card that moves goes where its goal is`);
    assert.equal(after.history.at(-1)!.status, after.status !== from ? after.status : undefined, `${where}: the line says a status only when the card moved`);
  }
  assert.deepEqual([...decidedBy.keys()].sort(), PURSUIT_RULES.map(row => row.rule).sort(), "every rule decided a cell");
  assert.ok(reopened.length > 0 && reopened.every(where => /complete:answer → active by requester/.test(where)), "an answered request taken up again by its person is the only reopening");
  // A card with no goal gets one only while it is live.
  for (const from of TASK_STATUSES) {
    const got = boardWith(card(from)).setPursuit("t7", p => p, "the host continues it", undefined, NOW, pursuitOf("active"));
    assert.equal(got?.task.status, ended(from) ? undefined : "doing", from);
  }
});

test("recovery: an attempt that starts running moves the card by RECOVERY_START; a goal's card, cancelled work and every later step stay", () => {
  const cancelled: Partial<Task> = { workRoot: { state: { id: "w1", owner: ASSIGNEE, conversation: "main", generation: 1, epoch: 0, status: "cancelled", messages: [], peers: [], awaiting: [] } } };
  for (const from of TASK_STATUSES) for (const goal of GOALS) for (const more of [{}, cancelled]) {
    const before = card(from, goal, more), where = `${from}/${goal}${more === cancelled ? " cancelled" : ""}`, tasks = boardWith(before);
    assert.equal(tasks.setRecoveryStatus(before.id, "op", "completed", "channel", NOW), undefined, `${where}: an attempt that never ran cannot complete`);
    assert.equal(tasks.setRecoveryStatus(before.id, "op", "running", "channel", NOW)?.status, "running", where);
    const after = tasks.get(before.id)!;
    keeps("recovery", before, after, [], where);
    const expected = goal !== "none" || more === cancelled ? from : RECOVERY_START[recoveryCard(before)];
    if (from === "blocked" && goal === "none" && more !== cancelled) assert.equal(expected, "blocked", `${where}: a card that waits on a person is not set going by a recovery`);
    assert.equal(after.status, expected, where);
    assert.equal(after.history.at(-1)!.status, expected !== from ? expected : undefined, `${where}: the line says a status only when the card moved`);
    if (ended(from)) assert.equal(after.status, from, `${where}: a recovery reopened a card that ended`);
    if (from === "review") assert.equal(after.status, "review", `${where}: a recovery un-delivered a result`);
    assert.equal(tasks.setRecoveryStatus(before.id, "op", "failed", "channel", NOW)?.status, "failed");
    assert.equal(tasks.get(before.id)!.status, expected, `${where}: how the attempt ended moves nothing`);
    assert.equal(tasks.setRecoveryStatus(before.id, "op", "running", "channel", NOW), undefined, `${where}: an ended attempt does not run again`);
  }
});

test("the work root: a card follows it by ROOT_FOLLOWS, a stranded plan ends an open or running card, and nothing else moves", () => {
  const phases: Record<string, object> = {
    running: { status: "running" }, waiting: { status: "waiting", wait: "dependency" }, interrupted: { status: "waiting", wait: "interrupted" },
    queued: { status: "waiting", wait: "queue" }, answered: { status: "answered" }, cancelled: { status: "cancelled" },
  };
  for (const from of TASK_STATUSES) for (const goal of ["none", "active", "paused:person"] as const) {
    for (const [phase, state] of Object.entries(phases)) {
      const before = card(from, goal, { workRoot: { state: { id: "w1", owner: ASSIGNEE, conversation: "main", generation: 1, epoch: 0, messages: ["m1"], peers: [], awaiting: [], ...state } as never } });
      const after = followRoot(before, NOW), expected = goal === "none" ? ROOT_FOLLOWS[from]?.[phase] : undefined, where = `${from}/${goal} root ${phase}`;
      if (expected === undefined) { assert.equal(after, before, `${where}: the card is left as it came`); continue; }
      assert.equal(after.status, expected, where);
      assert.deepEqual(after.history.at(-1), { ...after.history.at(-1)!, by: "host", origin: "system", status: expected }, where);
      keeps("root", before, after, [], where);
    }
    const before = card(from, goal), released = transition(before, { door: "release", note: "released" }, "host", NOW);
    if (from === "open" || from === "doing") {
      assert.ok(!("refused" in released), from);
      assert.equal(released.task.status, "done");
      keeps("release", before, released.task, [], from);
    } else assert.ok("refused" in released, `${from}: a card somebody already moved is left alone`);
  }
});

test("withdraw: a person's stop drops live work and clears its goal in one write; ended work only loses its mandate", () => {
  for (const from of TASK_STATUSES) for (const goal of GOALS) {
    const before = card(from, goal), where = `${from}/${goal}`, tasks = boardWith(before), heard: string[] = [];
    tasks.onChange(task => { heard.push(task.status); });
    const after = tasks.withdraw(before.id, PERSON, "stopped from the chat", NOW)!;
    keeps("withdraw", before, after, [], where);
    assert.equal(after.mandate!.withdrawn!.by, PERSON, where);
    assert.equal(after.status, ended(from) ? from : "dropped", where);
    if (goal !== "none") assert.equal(after.pursuit!.status, ended(from) ? before.pursuit!.status : "cleared", `${where}: no goal is left active under a stopped card`);
    assert.deepEqual(heard, [after.status], `${where}: told once, after the save`);
    assert.ok("refused" in transition(after, { door: "withdraw", reason: "again" }, PERSON, NOW), `${where}: a withdrawn mandate is final`);
  }
});

test("nudges and close proposals: each door writes its own dimension and leaves the status and the rest alone", () => {
  const lapsed = (task: Task): Task => ({ ...task, closeProposal: { ...task.closeProposal!, decideBy: iso(NOW, -1) } });
  for (const from of TASK_STATUSES) for (const goal of ["none", "active"] as const) {
    const before = card(from, goal), where = `${from}/${goal}`;

    const nudged = boardWith(before).recordNudge(before.id, "idle", NOW);
    if (ended(from)) assert.equal(nudged, undefined, `${where}: nothing that ended is nudged`);
    else { keeps("nudge", before, nudged!, [], where); assert.equal(nudged!.aging!.nudges, 2); }
    const again = boardWith({ ...before, aging: { nudges: 1, lastNudgedAt: iso(NOW, -1), reason: "idle" } }).recordNudge(before.id, "idle", NOW);
    assert.equal(again, undefined, `${where}: one nudge per gap (${TASK_NUDGE_GAP_MS} ms)`);

    const fresh: Task = { ...before, closeProposal: undefined };
    const proposed = boardWith(fresh).proposeClose(before.id, ASSIGNEE, "nothing left to do", NOW);
    if (ended(from)) assert.ok("refused" in proposed, where);
    else { assert.ok("task" in proposed, where); keeps("propose-close", fresh, proposed.task, [], where); assert.equal(proposed.task.aging, undefined); assert.equal(proposed.task.closeProposal!.by, ASSIGNEE); }
    assert.ok("refused" in boardWith(fresh).proposeClose(before.id, PERSON, "mine", NOW), `${where}: a requester drops, it does not propose`);
    assert.ok("refused" in boardWith(fresh).proposeClose(before.id, OTHER_AGENT, "not mine", NOW), `${where}: only whoever does the work proposes`);

    const opposed = boardWith(before).opposeClose(before.id, PERSON, "not yet", NOW);
    assert.ok("task" in opposed, where);
    keeps("oppose-close", before, opposed.task, [], where);
    assert.equal(opposed.task.closeProposal, undefined);
    assert.ok("refused" in boardWith(before).opposeClose(before.id, OTHER_AGENT, "no", NOW), where);

    // The window passed. Nobody objected: closed as proposed, unless it is a goal or the card changed since.
    const silent = boardWith(lapsed(before)), events = silent.settleCloseProposals(NOW), after = silent.get(before.id)!;
    if (ended(from)) { assert.deepEqual(facts(after), facts(lapsed(before)), `${where}: a proposal on ended work is left`); continue; }
    keeps("close-lapsed", lapsed(before), after, [], where);
    assert.equal(after.closeProposal, undefined, where);
    assert.equal(after.status, goal === "none" ? "dropped" : from, `${where}: silence closes ordinary work and never a goal`);
    assert.equal(events.length, goal === "none" ? 1 : 0, where);
    const changed = boardWith(lapsed({ ...before, title: "Ship the importer, and the exporter" }));
    assert.deepEqual(changed.settleCloseProposals(NOW), [], where);
    assert.equal(changed.get(before.id)!.status, from, `${where}: a card that changed since the proposal is not closed on it`);
    assert.equal(changed.get(before.id)!.closeProposal, undefined);
  }
});

test("the table printed for a person names every door, dimension, gate and rule the code runs, and leaves nothing undecided", () => {
  const table = transitionTable();
  for (const door of Object.keys(DOORS)) assert.ok(table.includes(`| ${door} |`), door);
  for (const name of DIMENSIONS) assert.ok(table.includes(name), name);
  for (const gate of STATUS_GATES) assert.ok(table.includes(gate.says), gate.rule);
  for (const row of PURSUIT_RULES) assert.ok(table.includes(row.says), row.rule);
  for (const writer of NOTE_ONLY_WRITERS) assert.ok(table.includes(writer), writer);
  assert.doesNotMatch(table, /undecided/);
  assert.match(table, /reach its box is checked before, at the web route \(updateRefusal\)/, "the box-reach check is decided: it stays at the route");
  for (const card of Object.keys(RECOVERY_START)) assert.ok(table.includes(`| ${card} |`), card);
});

// A status written beside `transition` would be a door with rules of its own again. A history line that says a status
// is how every such write shows, so none is built outside it — except the line a task is created with.
test("no production file writes a status line into a task's history except the transition, and the board when it creates a task", () => {
  const src = join(import.meta.dirname, ".."), line = /withChange\([^;]*?\{[^;{}]*\bstatus\b/g;
  const found = (readdirSync(src, { recursive: true }) as string[])
    .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map(file => [relative(src, join(src, file)).replaceAll("\\", "/"), (readFileSync(join(src, file), "utf8").match(line) ?? []).length] as const)
    .filter(([, count]) => count > 0);
  assert.deepEqual(found.filter(([file]) => file !== "host/task-transition.ts"), [["host/tasks.ts", 1]], "move the card with transition (task-transition.ts)");
});

// The six cells the first version kept undecided, as the person decided them (INV-2851).

test("a card that ends carries no wait, no put-off and no close proposal; the line that ended it keeps what was cleared, and signOff stays", () => {
  for (const [what, before, act] of [
    ["the requester drops it", card("doing"), (tasks: TaskStore) => tasks.update("t7", { status: "dropped" }, PERSON, undefined, NOW)],
    ["the requester accepts it", card("review"), (tasks: TaskStore) => tasks.update("t7", { status: "done" }, PERSON, undefined, NOW)],
    ["a person stops it", card("blocked"), (tasks: TaskStore) => tasks.withdraw("t7", PERSON, "not needed", NOW)],
    ["its goal is cleared", card("doing", "active"), (tasks: TaskStore) => tasks.setPursuit("t7", p => ({ ...p, status: "cleared", pausedReason: "person" }), "cleared", PERSON, NOW)],
  ] as const) {
    const tasks = boardWith(before);
    act(tasks);
    const after = tasks.get("t7")!, line = after.history.at(-1)!;
    assert.ok(after.status === "done" || after.status === "dropped", `${what}: ${after.status}`);
    assert.deepEqual([after.waitingOn, after.blockedBy, after.snoozeUntil, after.closeProposal], [undefined, undefined, undefined, undefined], `${what}: nothing is left waiting on an ended card`);
    assert.equal(after.signOff, true, `${what}: signOff is a condition of the work, not a pending request`);
    assert.deepEqual(line.cleared, { waitingOn: before.waitingOn, blockedBy: before.blockedBy, snoozeUntil: before.snoozeUntil, closeProposal: before.closeProposal }, `${what}: the line keeps what was cleared`);
  }
  const released = transition(card("doing"), { door: "release", note: "released" }, "host", NOW);
  assert.ok(!("refused" in released));
  assert.deepEqual([released.task.status, released.task.waitingOn, released.task.blockedBy, released.task.snoozeUntil, released.task.closeProposal], ["done", undefined, undefined, undefined, undefined], "a plan let go");
});

test("a close proposal lapses when anyone but its requester changes the card's status; a change that leaves the status keeps it", () => {
  const moved = boardWith(card("doing"));
  moved.update("t7", { status: "blocked", note: "which format?" }, ASSIGNEE, undefined, NOW);
  assert.equal(moved.get("t7")!.closeProposal, undefined, "the assignee moved the card");
  assert.equal(moved.get("t7")!.history.at(-1)!.cleared?.closeProposal?.by, ASSIGNEE, "and the line says which proposal lapsed");
  const followed = boardWith(card("doing", "active"));
  followed.setPursuit("t7", p => ({ ...p, status: "paused", pausedReason: "stalled" }), "stalled", GOAL_GATE_ACTOR, NOW);
  assert.equal(followed.get("t7")!.status, "blocked");
  assert.equal(followed.get("t7")!.closeProposal, undefined, "the card followed its goal: the status moved");
  const said = boardWith(card("doing"));
  said.update("t7", { note: "still at it" }, ASSIGNEE, undefined, NOW);
  assert.ok(said.get("t7")!.closeProposal !== undefined, "a note leaves the status, and the proposal");
});

test("an answered request whose card ended is reopened only on the person's own word; the host's continuation is refused", () => {
  const answered = (status: TaskStatus) => card(status, "complete:answer", { workRoot: { automatic: true, state: { id: "goal-1", owner: ASSIGNEE, conversation: "main", generation: 1, epoch: 0, status: "running", messages: [], peers: [], awaiting: [] } } as never });
  for (const from of ["done", "dropped"] as const) {
    const host = boardWith(answered(from));
    assert.equal(continueAcrossBudget(host, { taskId: "t7", workId: "goal-1", agentId: ASSIGNEE, conversation: "main", worked: true, origin: "system" }, { continuations: 10, activeMs: 3_600_000 }), false, `${from}: the host does not reopen it`);
    assert.equal(host.get("t7")!.status, from);
    assert.equal(host.get("t7")!.pursuit!.status, "complete");
    const agent = boardWith(answered(from));
    assert.equal(continueAcrossBudget(agent, { taskId: "t7", workId: "goal-1", agentId: ASSIGNEE, conversation: "main", worked: true, origin: "agent" }, { continuations: 10, activeMs: 3_600_000 }), false, `${from}: nor does an agent's message`);
    const person = boardWith(answered(from));
    assert.equal(continueAcrossBudget(person, { taskId: "t7", workId: "goal-1", agentId: ASSIGNEE, conversation: "main", worked: true, origin: "person" }, { continuations: 10, activeMs: 3_600_000 }), true, `${from}: the person took it up again`);
    assert.equal(person.get("t7")!.status, "doing");
    assert.equal(person.get("t7")!.pursuit!.status, "active");
  }
});

test("a pause a person set keeps its reason until a person changes it", () => {
  for (const by of [GOAL_GATE_ACTOR, "host", ASSIGNEE]) {
    const tasks = boardWith(card("blocked", "paused:person"));
    assert.equal(tasks.setPursuit("t7", p => ({ ...p, status: "paused", pausedReason: "stalled" }), "stalled", by, NOW), undefined, by);
    assert.equal(tasks.get("t7")!.pursuit!.pausedReason, "person", `${by} relabelled a person's pause`);
    assert.ok(tasks.setPursuit("t7", p => ({ ...p, spent: { ...p.spent, cost: 2 } }), "cost", by, NOW) !== undefined, `${by}: bookkeeping still passes`);
  }
  const person = boardWith(card("blocked", "paused:person"));
  assert.ok(person.setPursuit("t7", p => ({ ...p, status: "paused", pausedReason: "budget" }), "over budget", PERSON, NOW) !== undefined);
  assert.equal(person.get("t7")!.pursuit!.pausedReason, "budget");
  const stalled = boardWith(card("blocked", "paused:stalled"));
  assert.ok(stalled.setPursuit("t7", p => ({ ...p, status: "paused", pausedReason: "error" }), "failed", GOAL_GATE_ACTOR, NOW) !== undefined, "the host's own pause is the host's to relabel");
});

test("a recovery sets doing a card blocked because its turn failed, and leaves a card parked on a person blocked", () => {
  const failed = boardWith(card("doing", "none", { recoveries: undefined }));
  failed.turnFailed("t7", "the model timed out", NOW);
  assert.equal(failed.get("t7")!.status, "blocked");
  failed.prepareRecovery("t7", "op2", 2, PERSON, NOW);
  failed.setRecoveryStatus("t7", "op2", "running", "channel", NOW);
  assert.equal(failed.get("t7")!.status, "doing", "the recovery is what a failed turn waits for");
  const asked = boardWith(card("doing", "none", { recoveries: undefined }));
  asked.update("t7", { status: "blocked", note: "Which supplier should I use?" }, ASSIGNEE, undefined, NOW);
  asked.prepareRecovery("t7", "op2", 2, PERSON, NOW);
  asked.setRecoveryStatus("t7", "op2", "running", "channel", NOW);
  assert.equal(asked.get("t7")!.status, "blocked", "the question to the person still stands");
});

test("a turn boundary preserves ordinary delivery and ends only its automatic continuation (INV-3027)", () => {
  for (const action of ["submit", "handoff"] as const) {
    for (const goal of ["none", "active:answer", "active", "paused:person"] as const) {
      const tasks = boardWith(card("doing", goal, { delivery: undefined, blockedBy: [], waitingOn: undefined }));
      const result = tasks.deliveryCommand("t7", action, ASSIGNEE, { note: "Findings attached" })!;
      const ordinary = goal === "none" || goal === "active:answer";
      assert.equal(result.outcome, ordinary ? "applied" : "refused", `${goal} ${action}: ${result.coerced}`);
      // The executor reports the cost of the last turn after the tool returns.
      if (goal === "active:answer") tasks.setPursuit("t7", p => ({ ...p, spent: { ...p.spent, cost: 1 } }), "cost", GOAL_GATE_ACTOR);
      const saved = tasks.get("t7")!;
      assert.equal(saved.status, ordinary ? action === "submit" ? "review" : "blocked" : "doing");
      assert.equal(saved.pursuit?.status, goal === "active:answer" ? "complete" : goal === "none" ? undefined : pursuitOf(goal).status);
      assert.equal(saved.signOff, true);
    }
  }
});

test("a refused delivery leaves the ordinary continuation available to finish the work", () => {
  const tasks = boardWith(card("doing", "active:answer", {
    delivery: undefined, brief: { requests: ["r"], offline: false, adviceOnly: false, signOff: true, independent: false, fileDelivery: true },
  }));
  const result = tasks.deliveryCommand("t7", "submit", ASSIGNEE)!;
  assert.equal(result.outcome, "refused");
  assert.match(result.coerced!, /DeliverFile/);
  assert.equal(tasks.get("t7")!.pursuit?.status, "active");
  assert.equal(tasks.deliveryCommand("t7", "handoff", ASSIGNEE, { note: "Missing input" })!.outcome, "applied");
});

test("continuation does not turn an unchecked file into a verified delivery", () => {
  const tasks = boardWith(card("doing", "active:answer", {
    delivery: undefined, signOff: undefined,
    brief: { requests: ["r"], offline: false, adviceOnly: false, signOff: false, independent: true, fileDelivery: true },
    deliverables: [{ id: "d1", name: "report", path: "/report", at: T0.toISOString(), by: ASSIGNEE, size: 12, sha256: "abc", note: "draft" }],
  }));
  const result = tasks.deliveryCommand("t7", "submit", ASSIGNEE)!;
  assert.equal(result.outcome, "refused");
  assert.match(result.coerced!, /check is incomplete/);
  assert.equal(tasks.get("t7")!.pursuit?.status, "active");
});

test("a submitted continuation settles like a short request unless the person asked to sign off", () => {
  for (const signOff of [true, undefined] as const) {
    const tasks = boardWith(card("doing", "active:answer", { delivery: undefined, signOff, blockedBy: [], waitingOn: undefined }));
    assert.equal(tasks.deliveryCommand("t7", "submit", ASSIGNEE)!.outcome, "applied");
    settleDelivered(tasks, "t7", { board: tasks, isAgent: agents.has, checking: () => false });
    assert.equal(tasks.get("t7")!.status, signOff ? "review" : "done");
  }
});

test("a budget callback after delivery in that same turn cannot take the work back (INV-3027)", () => {
  for (const action of ["handoff", "submit"] as const) {
    const tasks = boardWith(card("doing", "active:answer", {
      delivery: undefined, blockedBy: [], waitingOn: undefined,
      workRoot: { automatic: true, state: { id: "goal-1", owner: ASSIGNEE, conversation: "main", generation: 1, epoch: 0, status: "running", messages: [], peers: [], awaiting: [] } } as never,
    }));
    assert.equal(tasks.deliveryCommand("t7", action, ASSIGNEE, { note: "Findings" }, "turn-a")!.outcome, "applied");
    const resume = (turnId: string) => continueAcrossBudget(tasks, {
      taskId: "t7", turnId, workId: "goal-1", agentId: ASSIGNEE, conversation: "main", worked: true, origin: "person",
    }, { continuations: 10, activeMs: 3_600_000 });
    assert.equal(resume("turn-a"), false);
    assert.equal(tasks.get("t7")!.status, action === "handoff" ? "blocked" : "review");
    assert.equal(resume("turn-b"), true, "a later request can continue the work");
  }
});

test("a person ends a request whose continuation is paused, and the continuation ends with it; an agent does not", () => {
  const paused = () => card("blocked", "none", { pursuit: { ...pursuitOf("complete:answer"), status: "paused", pausedReason: "continuations" } });
  for (const status of ["done", "dropped"] as const) {
    // Somebody at the web page who is neither the requester (it was asked from a chat channel) nor an agent.
    for (const by of [PERSON, "web"]) {
      const tasks = boardWith(paused());
      const questions = new QuestionWatch();
      questions.followTasks(tasks);
      const pending = questions.ask({ taskId: "t7", agentId: ASSIGNEE, agentName: "Mia", conversation: "main", question: "Which draft?" }).question;
      const moved = tasks.update("t7", { status }, by, undefined, NOW)!;
      assert.equal(moved.coerced, undefined, `${by} → ${status}`);
      assert.equal(tasks.get("t7")!.status, status);
      assert.deepEqual([tasks.get("t7")!.pursuit!.status, tasks.get("t7")!.pursuit!.pausedReason], ["cleared", "person"], "nothing is left to resume");
      assert.equal(questions.waits(pending.id), false);
      assert.deepEqual(questions.closedIn(ASSIGNEE, "main"), [pending]);
    }
    for (const by of [ASSIGNEE, OTHER_AGENT]) {
      const tasks = boardWith(paused());
      assert.match(tasks.update("t7", { status }, by, undefined, NOW)!.coerced ?? "", /continuation is paused/, `${by} → ${status}`);
      assert.equal(tasks.get("t7")!.pursuit!.status, "paused");
    }
  }
  // While it runs, nobody ends it this way: it is stopped, which says what is cut off.
  const running = boardWith(card("doing", "none", { pursuit: { ...pursuitOf("complete:answer"), status: "active" } }));
  assert.match(running.update("t7", { status: "done" }, "web", undefined, NOW)!.coerced ?? "", /ordinary request/);
  // A goal the person set keeps its gate.
  const goal = boardWith(card("blocked", "paused:stalled"));
  assert.match(goal.update("t7", { status: "done" }, "web", undefined, NOW)!.coerced ?? "", /goal gate/);
});

test("a person closes an ordinary request held for authorization without reviving its mandate or continuation", () => {
  const task = card("doing", "active:answer", { waitingOn: undefined });
  const tasks = boardWith(task);
  const world = { mayDrive: () => false };
  const questions = new QuestionWatch();
  questions.followTasks(tasks);
  const pending = questions.ask({ taskId: task.id, agentId: ASSIGNEE, agentName: "Mia", conversation: "main", question: "UTC or local?" }).question;
  assert.equal(tasks.revalidate(task.id, PERSON, world, NOW).status, "stale");
  const mandate = tasks.get(task.id)!.mandate;
  assert.equal(tasks.get(task.id)!.pursuit?.status, "active", "a stale mandate is a hold, not a pursuit status change");
  assert.match(tasks.update(task.id, { status: "done" }, ASSIGNEE, undefined, NOW)!.coerced ?? "", /ordinary request/);
  assert.equal(questions.waits(pending.id), true);
  assert.equal(tasks.update(task.id, { status: "done" }, "web", undefined, NOW)!.coerced, undefined);
  const closed = tasks.get(task.id)!;
  assert.equal(closed.status, "done");
  assert.deepEqual([closed.pursuit?.status, closed.pursuit?.pausedReason], ["cleared", "person"]);
  assert.deepEqual(closed.mandate, mandate, "closing is not re-authorization");
  assert.equal(questions.waits(pending.id), false);
  assert.deepEqual(questions.closedIn(ASSIGNEE, "main"), [pending]);
  assert.equal(tasks.revalidate(task.id, PERSON, { mayDrive: () => true }, NOW).status, "ok");
  assert.equal(dispatchablePursuit(tasks.get(task.id)!), false, "restored authorization cannot wake the closed request");
});

// A card has one holder from the moment it has one (INV-3290). Said of every status, and of every status reached from every
// other, because the first version of this rule read "open" as never started: doing → open → someone else → back let the
// turn that was doing the work go on as if nothing had happened. No walk through the statuses changes who holds a card.
test("no walk through the statuses lets a held card change hands; a card nobody holds is taken as before", () => {
  for (const first of TASK_STATUSES) for (const second of TASK_STATUSES) for (const by of ["principal-user", "ada", "bob"]) {
    const store = new TaskStore(null);
    const card = store.create({ title: "report", requester: "principal-user", assigneeId: "ada" })!;
    for (const status of [first, second]) {
      store.update(card.id, { status }, "principal-user");
      for (const assigneeId of ["bob", null]) {
        const tried = store.update(card.id, { assigneeId }, by)!;
        assert.match(tried.coerced ?? "", /stays theirs/, `${first} → ${second}, at ${store.get(card.id)!.status}, by ${by}, to ${assigneeId}`);
        // Together with a status, too: the move is one write, and the write is refused whole.
        const before = store.get(card.id)!;
        assert.match(store.update(card.id, { assigneeId, status: before.status === "open" ? "doing" : "open", note: "handing over" }, by)!.coerced ?? "", /stays theirs/);
        const after = store.get(card.id)!;
        assert.deepEqual([after.status, after.history.some(line => line.note === "handing over")], [before.status, false], "nothing of a refused write is kept");
      }
      assert.equal(store.get(card.id)!.assigneeId, "ada");
    }
  }
  const store = new TaskStore(null);
  const free = store.create({ title: "anyone's", requester: "principal-user" })!;
  assert.equal(store.update(free.id, { assigneeId: "bob", status: "doing" }, "bob")!.coerced, undefined);
  assert.equal(store.get(free.id)!.assigneeId, "bob");
  assert.equal(store.update(free.id, { assigneeId: "bob" }, "principal-user")!.coerced, undefined, "naming the holder it has is no change");
});

test("a put-off that says who pressed is still only a put-off: the nudge count is kept", async () => {
  const { snoozesNudge } = await import("./task-ageing.ts");
  const nudged = { aging: { nudges: 1 } } as never;
  assert.equal(snoozesNudge(nudged, { snoozeUntil: "2099-01-01" }), true);
  assert.equal(snoozesNudge(nudged, { snoozeUntil: "2099-01-01", operator: undefined } as never), true, "the page's route hands the attribution with every write");
  assert.equal(snoozesNudge(nudged, { snoozeUntil: "2099-01-01", operator: "p-ada" } as never), true);
  assert.equal(snoozesNudge(nudged, { snoozeUntil: "2099-01-01", status: "doing" } as never), false, "a put-off with another change is not");
});
