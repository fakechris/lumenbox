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
import { actorKind, DIMENSIONS, type Dimension, type Door, DOORS, NOTE_ONLY_WRITERS, PURSUIT_RULES, RECOVERY_START, ROOT_FOLLOWS, STATUS_GATES, type TaskMove, transition, transitionTable } from "./task-transition.ts";
import { type Task, TASK_STATUSES, type TaskStatus, TaskStore } from "./tasks.ts";
import { followRoot } from "./work-root-store.ts";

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
      assert.equal(after.closeProposal === undefined, by === PERSON, `${where}: a close proposal goes when its requester moves the card, and only then`);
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
    assert.deepEqual([cleared.waitingOn, cleared.blockedBy, cleared.signOff, cleared.snoozeUntil], [undefined, undefined, undefined, undefined], `${from}: named, they are written`);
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
  const undecided: string[] = [];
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
    if (was !== undefined && was.status === now.status) assert.equal(after.status, from, `${where}: bookkeeping moved the card`);
    if (ended(from) && !ended(after.status)) {
      assert.equal(said.rule, "answered-request-taken-up-again", `${where}: a card that ended was reopened`);
      undecided.push(where);
    }
    if (from === "done") assert.notEqual(after.status, "review", `${where}: accepted work was sent back to review`);
    if (after.status !== from) assert.equal(after.status, taskStatusFor(now), `${where}: a card that moves goes where its goal is`);
    assert.equal(after.history.at(-1)!.status, after.status !== from ? after.status : undefined, `${where}: the line says a status only when the card moved`);
  }
  assert.deepEqual([...decidedBy.keys()].sort(), PURSUIT_RULES.map(row => row.rule).sort(), "every rule decided a cell");
  assert.equal(PURSUIT_RULES.filter(row => row.undecided).length, 1);
  assert.ok(undecided.length > 0 && undecided.every(where => /complete:answer → active/.test(where)), "the one cell kept as it was, undecided, is the only reopening");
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
    const expected = goal !== "none" || more === cancelled ? from : RECOVERY_START[from].to;
    assert.equal(after.status, expected, where);
    assert.equal(after.history.at(-1)!.status, expected !== from ? expected : undefined, `${where}: the line says a status only when the card moved`);
    if (ended(from)) assert.equal(after.status, from, `${where}: a recovery reopened a card that ended`);
    if (from === "review") assert.equal(after.status, "review", `${where}: a recovery un-delivered a result`);
    assert.equal(tasks.setRecoveryStatus(before.id, "op", "failed", "channel", NOW)?.status, "failed");
    assert.equal(tasks.get(before.id)!.status, expected, `${where}: how the attempt ended moves nothing`);
    assert.equal(tasks.setRecoveryStatus(before.id, "op", "running", "channel", NOW), undefined, `${where}: an ended attempt does not run again`);
  }
  assert.deepEqual(Object.entries(RECOVERY_START).filter(([, cell]) => cell.undecided).map(([status]) => status), ["blocked"]);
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

test("the table printed for a person names every door, dimension, gate and rule the code runs, and what is kept undecided", () => {
  const table = transitionTable();
  for (const door of Object.keys(DOORS)) assert.ok(table.includes(`| ${door} |`), door);
  for (const name of DIMENSIONS) assert.ok(table.includes(name), name);
  for (const gate of STATUS_GATES) assert.ok(table.includes(gate.says), gate.rule);
  for (const row of PURSUIT_RULES) assert.ok(table.includes(row.says), row.rule);
  for (const text of Object.values(DOORS).flatMap(rules => rules.undecided ?? [])) assert.ok(table.includes(text), text);
  for (const writer of NOTE_ONLY_WRITERS) assert.ok(table.includes(writer), writer);
  assert.equal((table.match(/\(undecided\)/g) ?? []).length, 2, "one pursuit rule and one recovery cell");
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
