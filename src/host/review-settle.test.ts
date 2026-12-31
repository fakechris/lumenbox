import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settleReviews, REVIEW_LAPSE_MS, settleDelivered, settleDeliveredBy, signOffReasons, signOffView, SETTLE_ACTOR, deliveredClose, type SettleWorld } from "./review-settle.ts";
import { TaskStore, type Task } from "./tasks.ts";

const DAY = 86_400_000;
const agents = new Set(["bob", "ada"]), isAgent = (id: string) => agents.has(id);

/** A person's request, worked by Bob and delivered: the shape of every card that asked to be accepted. */
function delivered(at = new Date("2026-11-17T08:00:00Z")) {
  const board = new TaskStore(null);
  const task = board.create({ title: "MCP 工具搜索方案选型", requester: "feishu:ou_chris", assigneeId: "bob", conversation: "feishu-oc_1", now: new Date(at.getTime() - 3_600_000) })!;
  board.update(task.id, { status: "doing" }, "bob", undefined, new Date(at.getTime() - 1_800_000));
  board.deliveryCommand(task.id, "submit", "bob", { evidence: ["brief written: weighted BM25"] }, undefined, at);
  // In review: where the earlier rule put every submission, and where a result still stands when the host or a check puts
  // it there. A plain submission no longer does (INV-3282, tested at the foot of this file); the rule below is what ends
  // or holds whatever is in review, however it got there.
  board.update(task.id, { status: "review" }, "channel", undefined, at);
  const world = (checking = false): SettleWorld => ({ board, isAgent: id => agents.has(id), checking: () => checking });
  return { board, id: task.id, world };
}

test("a delivered result nothing depends on ends on delivery, and the record says nobody accepted it (INV-1904)", () => {
  const { board, id, world } = delivered();
  assert.equal(board.get(id)!.status, "review");
  assert.deepEqual(signOffReasons(board.get(id)!, board, isAgent), []);
  settleDelivered(board, id, world());
  const ended = board.get(id)!, last = ended.history.at(-1)!;
  assert.equal(ended.status, "done");
  assert.equal(last.by, SETTLE_ACTOR);
  assert.equal(last.closed, "delivery", "an ending, never an acceptance");
  assert.match(last.note ?? "", /Not accepted by a person/);
  assert.deepEqual(signOffView(ended, board, isAgent), [], "nothing is asked of the person once it ended");
  // A person who says it is wrong sends it back: the assignee reopens it.
  assert.equal(board.update(id, { status: "doing", note: "Chris: the numbers on the card do not hold" }, "bob")!.task.status, "doing");
});

test("a result waits for the person exactly when their word changes something", () => {
  // Work that waits on it would start on something nobody looked at.
  const blocked = delivered();
  blocked.board.create({ title: "roll the chosen search out", requester: "feishu:ou_chris", assigneeId: "ada", blockedBy: [blocked.id] });
  assert.deepEqual(signOffReasons(blocked.board.get(blocked.id)!, blocked.board, isAgent), ["blocks"]);
  settleDelivered(blocked.board, blocked.id, blocked.world());
  assert.equal(blocked.board.get(blocked.id)!.status, "review");

  // The person asked to see it first.
  const asked = delivered();
  asked.board.update(asked.id, { signOff: true }, "bob");
  settleDelivered(asked.board, asked.id, asked.world());
  assert.equal(asked.board.get(asked.id)!.status, "review");
  assert.deepEqual(signOffReasons(asked.board.get(asked.id)!, asked.board, isAgent), ["asked"]);
  const named = delivered();
  named.board.update(named.id, { reviewerId: "feishu:ou_lee" }, "feishu:ou_chris");
  assert.deepEqual(signOffReasons(named.board.get(named.id)!, named.board, isAgent), ["asked"], "a person named to review it");
  named.board.update(named.id, { reviewerId: "ada" }, "feishu:ou_chris");
  assert.deepEqual(signOffReasons(named.board.get(named.id)!, named.board, isAgent), [], "an agent reviewer's check settles it, not the person");
  settleDelivered(named.board, named.id, named.world());
  assert.equal(named.board.get(named.id)!.status, "review", "but its verdict comes first");
  named.board.update(named.id, { status: "review", note: "verified complete by Ada; awaiting the requester's acceptance" }, "review-guard");
  settleDelivered(named.board, named.id, named.world());
  assert.equal(named.board.get(named.id)!.status, "done", "and once it has passed, nothing is left to ask");

  // Handed back unfinished — out of budget or stuck — is not a delivery (Devin on #734), and not a result to accept either:
  // the member has not asked the person for anything (docs/121 §5).
  const board = new TaskStore(null);
  const stuck = board.create({ title: "index the tools", requester: "feishu:ou_chris", assigneeId: "bob", signOff: true })!;
  board.update(stuck.id, { status: "doing" }, "bob");
  board.deliveryCommand(stuck.id, "handoff", "bob", { note: "incomplete (turn_budget): handed back" });
  const handed = board.get(stuck.id)!;
  assert.equal(handed.status, "blocked", "unfinished, even where acceptance was set up");
  assert.deepEqual([handed.history.at(-1)!.note, handed.history.at(-1)!.options], ["incomplete (turn_budget): handed back", undefined]);
  const legacy: Task = { ...handed, status: "review" }; // a review an older hand-back left: never ended as if delivered
  assert.equal(deliveredClose(legacy, { board, isAgent, checking: () => false }), undefined, "unfinished work never ends as if delivered");

  // "Show me first" holds when the turn ends, not only after an explicit submit; written criteria are asked for too.
  const shown = board.create({ title: "draft the brief", requester: "feishu:ou_chris", assigneeId: "bob", signOff: true })!;
  board.update(shown.id, { status: "doing" }, "bob");
  board.turnFinished(shown.id);
  assert.equal(board.get(shown.id)!.status, "review", "the turn ending submits it instead of closing it");
  const criteria = board.create({ title: "ship the brief", requester: "feishu:ou_chris", assigneeId: "bob", contract: { acceptance: "cites the benchmark" } })!;
  board.update(criteria.id, { status: "doing" }, "bob");
  board.turnFinished(criteria.id);
  assert.deepEqual(signOffReasons(board.get(criteria.id)!, board, isAgent), ["asked"]);

  // A check could not settle it: a person decides where acceptance was set up; elsewhere the check's words are worth a look.
  const undecided = delivered();
  undecided.board.update(undecided.id, { note: "reviewers disagree; a person decides", decide: true }, "review-guard");
  assert.deepEqual(signOffReasons(undecided.board.get(undecided.id)!, undecided.board, isAgent), []);
  undecided.board.update(undecided.id, { signOff: true }, "bob");
  assert.deepEqual(signOffReasons(undecided.board.get(undecided.id)!, undecided.board, isAgent), ["asked", "undecided"]);
  // A check that ran on this evidence and never moved the task — exhausted, interrupted — gave no verdict either (CodeRabbit on #734).
  const cut = delivered(), ran = { running: () => false, checked: () => true };
  cut.board.update(cut.id, { signOff: true }, "bob");
  assert.deepEqual(signOffReasons(cut.board.get(cut.id)!, cut.board, isAgent, ran), ["asked", "undecided"]);
  cut.board.update(cut.id, { status: "review", note: "verified complete by Ada" }, "review-guard");
  assert.deepEqual(signOffReasons(cut.board.get(cut.id)!, cut.board, isAgent, ran), ["asked"], "a check that moved it gave its verdict");

  // Neither a remark after delivery nor a file handed over asks for acceptance (docs/121 §5): a remark is a message to the
  // agent, a file is listed and opened.
  const remarked = delivered();
  remarked.board.update(remarked.id, { note: "数字不对，先别用" }, "feishu:ou_chris");
  const withFiles: Task = { ...remarked.board.get(remarked.id)!, deliverables: [{ id: "d1", name: "brief.md", path: "brief.md", size: 10, sha256: "x", at: "2026-11-17T08:00:00Z", by: "bob" }] as Task["deliverables"] };
  assert.deepEqual(signOffReasons(withFiles, remarked.board, isAgent), []);
  assert.match(deliveredClose(withFiles, remarked.world()) ?? "", /ended on delivery/);
});

test("delivery does not end what is not a person's plain request, or what a check is still reading", () => {
  const checking = delivered();
  settleDelivered(checking.board, checking.id, checking.world(true));
  assert.equal(checking.board.get(checking.id)!.status, "review", "the check speaks first");

  // Work an agent asked for, with a check a person authorized: delivered, it goes into review for that check (INV-3282).
  const board = new TaskStore(null);
  const authorized = { running: () => false, checked: () => false, authorized: () => true };
  board.agents = { has: (id: string) => agents.has(id) }; board.resultChecks = authorized;
  const piece = board.create({ title: "a piece for a teammate", requester: "ada", assigneeId: "bob" })!;
  board.deliveryCommand(piece.id, "submit", "bob", { evidence: ["done"] });
  assert.equal(board.get(piece.id)!.status, "review", "the submission itself put it there");
  settleDelivered(board, piece.id, { board, isAgent: (id: string) => agents.has(id), checking: () => false, checks: authorized });
  assert.equal(board.get(piece.id)!.status, "review", "an agent's own request is settled by the check record");
});

/** A task an agent made, delivered by `assignee`: for itself when the two are the same agent. */
function agentMade(assignee = "bob", extra: { signOff?: true; reviewerId?: string } = {}, dir: string | null = null) {
  const board = new TaskStore(dir);
  const task = board.create({ title: "sweep the alert rules", requester: "bob", assigneeId: assignee, ...extra })!;
  board.update(task.id, { status: "doing" }, assignee);
  board.update(task.id, { status: "review" }, "channel"); // as the earlier rule left every submission (see `delivered`)
  board.deliveryCommand(task.id, "submit", assignee, { evidence: ["42 rules read, 3 retired"] });
  const world = (checks?: SettleWorld["checks"]): SettleWorld => ({ board, isAgent, checking: () => false, ...(checks ? { checks } : {}) });
  return { board, id: task.id, world };
}
const manual = { running: () => false, checked: () => false, authorized: () => false };

test("a task an agent made, with nothing set up for acceptance and no check to come, ends on delivery (INV-2941)", () => {
  // For itself: nobody is named to accept it and no check will ever speak, so asking a person would ask for ever.
  const own = agentMade();
  assert.equal(own.board.get(own.id)!.status, "review");
  settleDelivered(own.board, own.id, own.world(manual));
  const ended = own.board.get(own.id)!, last = ended.history.at(-1)!;
  assert.deepEqual([ended.status, last.by, last.closed, last.origin], ["done", SETTLE_ACTOR, "delivery", "system"]);
  assert.match(last.note ?? "", /Not accepted by a person/);
  // For a teammate, the same.
  const piece = agentMade("ada");
  settleDelivered(piece.board, piece.id, piece.world());
  assert.equal(piece.board.get(piece.id)!.status, "done");

  // What still waits: work set up to be accepted, a check the person authorized, a named reviewer, a person's remark.
  const asked = agentMade("bob", { signOff: true });
  settleDelivered(asked.board, asked.id, asked.world(manual));
  assert.equal(asked.board.get(asked.id)!.status, "review", "set up to be accepted");
  const checked = agentMade();
  settleDelivered(checked.board, checked.id, checked.world({ ...manual, authorized: () => true }));
  assert.equal(checked.board.get(checked.id)!.status, "review", "an authorized check's record settles it");
  const named = agentMade("bob", { reviewerId: "ada" });
  named.board.update(named.id, { status: "review", note: "verified complete by Ada" }, "review-guard");
  settleDelivered(named.board, named.id, named.world(manual));
  assert.equal(named.board.get(named.id)!.status, "review", "a named reviewer's task stays as it was");
  const remarked = agentMade();
  remarked.board.update(remarked.id, { note: "let me read this before it closes" }, "feishu:ou_chris");
  assert.deepEqual(settleReviews(remarked.board, remarked.world(manual), new Date(Date.now() + 30 * DAY)), [], "a person wrote on it: theirs to close");
});

test("a result of this shape left waiting by an older version is ended once at start, and only once (INV-2941)", () => {
  const home = mkdtempSync(join(tmpdir(), "settle-stuck-")), dir = join(home, "tasks.jsonl");
  try {
    const before = agentMade("bob", {}, dir); // delivered and never settled: the rule of the day left it in review, told to wait
    before.board.update(before.id, { note: "No automatic check was authorized for this goal; the result awaits your inspection." }, "review-guard");
    const kept = before.board.create({ title: "rotate the key", requester: "bob", assigneeId: "bob", signOff: true })!;
    before.board.deliveryCommand(kept.id, "submit", "bob", { evidence: ["rotated"] });
    const restarted = new TaskStore(dir), world: SettleWorld = { board: restarted, isAgent, checking: () => false, checks: manual };
    assert.equal(restarted.get(before.id)!.status, "review");
    const ended = settleReviews(restarted, world, new Date());
    assert.equal(ended.length, 1);
    assert.match(ended[0]!, /sweep the alert rules.*ended on delivery/);
    assert.equal(restarted.get(kept.id)!.status, "review", "work set up to be accepted keeps waiting");
    const again = new TaskStore(dir);
    assert.deepEqual(settleReviews(again, { ...world, board: again }, new Date()), [], "a second start finds nothing to end");
    assert.equal(again.get(before.id)!.history.filter(change => change.closed === "delivery").length, 1);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a review nobody answered for a week ends unreviewed, unless work waits on it", () => {
  const at = new Date("2026-11-01T08:00:00Z");
  const { board, id, world } = delivered(at);
  board.update(id, { signOff: true }, "bob", undefined, at); // asked: it waits for the person, and still lapses
  assert.deepEqual(settleReviews(board, world(), new Date(at.getTime() + REVIEW_LAPSE_MS - DAY)), [], "six days is still asking");
  board.update(id, { snoozeUntil: new Date(at.getTime() + 10 * DAY).toISOString() }, "feishu:ou_chris", undefined, at);
  assert.deepEqual(settleReviews(board, world(), new Date(at.getTime() + 8 * DAY)), [], "not now means not now");
  const later = new Date(at.getTime() + 11 * DAY), ended = settleReviews(board, world(), later);
  assert.equal(ended.length, 1);
  assert.match(ended[0]!, /ended unreviewed: waited 11 days/);
  assert.equal(board.get(id)!.status, "done");
  assert.equal(board.get(id)!.history.at(-1)!.closed, "lapsed");

  const plain = delivered(at); // delivered before this rule, never moved since: the sweep ends it without waiting a week
  assert.equal(settleReviews(plain.board, plain.world(), at).length, 1);
  assert.equal(plain.board.get(plain.id)!.history.at(-1)!.closed, "delivery");

  const waited = delivered(at);
  waited.board.create({ title: "depends on it", requester: "feishu:ou_chris", assigneeId: "ada", blockedBy: [waited.id] });
  assert.deepEqual(settleReviews(waited.board, waited.world(), later), [], "downstream work keeps asking");
  assert.equal(waited.board.get(waited.id)!.status, "review");
});

test("a person's own acceptance is not marked as an ending", () => {
  const { board, id } = delivered();
  board.update(id, { signOff: true }, "bob");
  board.deliveryCommand(id, "accept", "feishu:ou_chris");
  assert.equal(board.get(id)!.status, "done");
  assert.equal(board.get(id)!.history.at(-1)!.closed, undefined);
});

test("a plain submission is a fact on the record: no review, and the task ends when the turn that delivered it does (INV-3282)", () => {
  const board = new TaskStore(null);
  board.agents = { has: (id: string) => id === "ada" || id === "bob" };
  board.create({ title: "Write it", requester: "p-chris", assigneeId: "ada" });
  board.update("t1", { status: "doing" }, "ada");
  const submitted = board.deliveryCommand("t1", "submit", "ada", { note: "written" }, "turn-1")!;
  assert.deepEqual([submitted.outcome, submitted.task.status, submitted.task.delivery?.submitted, submitted.task.delivery?.deliveredTurn], ["applied", "doing", true, "turn-1"]);
  let running = true;
  const world = { board, isAgent: (id: string) => id === "ada" || id === "bob", checking: () => false, turnRunning: (id: string) => running && id === "turn-1" };
  // While its turn runs nothing ends it: not the turn's end asked too early, not another turn's end, not the sweep now or long after.
  settleDeliveredBy(board, "turn-1", world); settleDeliveredBy(board, "turn-2", world);
  assert.deepEqual(settleReviews(board, world, new Date()), []);
  assert.deepEqual(settleReviews(board, world, new Date(Date.now() + 2 * REVIEW_LAPSE_MS)), []);
  assert.equal(board.get("t1")!.status, "doing", "still the agent's to work on: another file, another note");
  running = false;
  settleDeliveredBy(board, "turn-2", world);
  assert.equal(board.get("t1")!.status, "doing", "another turn's end is not this delivery's");
  settleDeliveredBy(board, "turn-1", world);
  const ended = board.get("t1")!;
  assert.deepEqual([ended.status, ended.history.at(-1)!.closed, ended.history.at(-1)!.by], ["done", "delivery", SETTLE_ACTOR]);
  assert.ok(!ended.history.some(line => line.status === "review"), "it was never in review");

  // Other work waiting on it is not a reason to ask a person: whoever waits is who looks, and is woken when it ends.
  board.create({ title: "The piece", requester: "ada", assigneeId: "bob" }); board.create({ title: "The whole", requester: "p-chris", assigneeId: "ada", blockedBy: ["t2"] });
  board.update("t2", { status: "doing" }, "bob");
  assert.equal(board.deliveryCommand("t2", "submit", "bob", { note: "piece done" }, "turn-3")!.task.status, "doing");
  settleDeliveredBy(board, "turn-3", world);
  assert.equal(board.get("t2")!.status, "done", "ended, so what waited on it can go on");

  // Work set up to be looked at goes into review on the submission, each for its own reason.
  for (const [why, extra] of [["asked to see it first", { signOff: true as const }], ["acceptance criteria", { contract: { acceptance: "the vendor confirms" } }], ["a reviewer is named", { reviewerId: "bob" }]] as const) {
    const task = board.create({ title: `Held: ${why}`, requester: "p-chris", assigneeId: "ada", ...extra })!;
    board.update(task.id, { status: "doing" }, "ada");
    assert.equal(board.deliveryCommand(task.id, "submit", "ada", { note: "done" }, "turn-4")!.task.status, "review", why);
  }
  settleDeliveredBy(board, "turn-4", world);
  assert.ok(board.list().filter(task => task.title.startsWith("Held")).every(task => task.status === "review"), "and its turn ending does not end it");
});

for (const route of ["submit", "turn end", "review", "sweep"] as const) {
  test(`automatic delivery through ${route} preserves the owner until its request drains`, () => {
    const board = new TaskStore(null);
    const world = { board, isAgent, checking: () => false };
    const task = board.create({ title: "Compare two samples", requester: "person", assigneeId: "ada",
      workRoot: { automatic: true, state: { id: "compare", owner: "ada", conversation: "main", generation: 1, epoch: 0,
        status: "waiting", wait: "dependency", messages: ["m"], peers: [], awaiting: [] } } })!;
    let pending = true;
    board.owes = work => work.id === "compare" && pending;
    const status = () => board.get(task.id)!.status;
    const submit = () => board.deliveryCommand(task.id, "submit", "ada", { note: "sample ready" }, route === "submit" ? undefined : "turn");
    assert.equal(submit()?.outcome, "applied");
    if (route === "review" || route === "sweep") {
      board.update(task.id, { status: "review" }, "channel");
      assert.equal(status(), "review");
    }
    const settle = () => {
      if (route === "turn end") settleDeliveredBy(board, "turn", world);
      if (route === "review") settleDelivered(board, task.id, world);
      if (route === "sweep") settleReviews(board, world, new Date(Date.now() + 2 * REVIEW_LAPSE_MS));
    };
    settle();
    board.turnFinished(task.id); // a separate automatic close must observe the same debt
    assert.notEqual(status(), "done");
    pending = false;
    if (route === "submit" || route === "turn end") board.turnFinished(task.id);
    else settle();
    assert.equal(status(), "done");
  });
}
