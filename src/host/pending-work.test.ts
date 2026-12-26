import { parentScope } from "./testing/recovery-owner.ts";
import { ForkEvents } from "./fork-events.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PendingWork } from "./pending-work.ts";
import { Inbox } from "../agents/inbox.ts";
import { TurnLedger } from "./resume.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function home(): { root: string; cleanup: () => void } {
  const root = tempDir("agentbox-pending-");
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("a fork is prepared before it is admitted, and open until the engine commits it (docs/32 §1)", () => {
  const { root, cleanup } = home();
  try {
    const path = join(root, "pending-work.jsonl");
    const ledger = new PendingWork(path);
    const id = ledger.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", parent: "main", child: "fork/main-x-1", brief: "  read   chapter one  ", workId: "w1", turnId: "t1" });
    const lines = () => readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line) as { event: string; id: string; brief?: string; inboxSeq?: number; how?: string });
    assert.deepEqual(lines().map(line => line.event), ["prepared"], "durable before anything else happens");
    assert.equal(lines()[0]?.brief, "read chapter one");
    assert.deepEqual(new PendingWork(path).open().map(fork => [fork.id, fork.admitted]), [[id, false]]);

    ledger.admitted(id, 7);
    assert.deepEqual(new PendingWork(path).open().map(fork => [fork.id, fork.admitted, fork.inboxSeq]), [[id, true, 7]]);

    ledger.commit([{ id, how: "done" }]);
    assert.deepEqual(new PendingWork(path).open(), [], "committed is settled");
    assert.deepEqual(lines().map(line => line.event), ["prepared", "admitted", "committed"]);
  } finally {
    cleanup();
  }
});

test("prepare throws when the record cannot be written, so the caller can refuse to start", () => {
  const { root, cleanup } = home();
  try {
    // A directory where the file should be: the append cannot succeed.
    const ledger = new PendingWork(root);
    assert.throws(() => ledger.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", parent: "main", child: "fork/main-x-1", brief: "b" }));
    // No ledger at all is not an error: forks simply go unrecorded.
    assert.match(new PendingWork(null).prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", parent: "main", child: "c", brief: "b" }), /^pw-/);
  } finally {
    cleanup();
  }
});

test("the sweep cancels every fork admission, ends the children's turns, tells the parent, then settles (docs/32 §1)", async () => {
  const { root, cleanup } = home();
  try {
    const path = join(root, "pending-work.jsonl");
    const inboxPath = join(root, "inbox.jsonl");
    const turnsPath = join(root, "turns.jsonl");
    type Msg = { text: string; conversation?: string };

    // The last process: one fork admitted and recorded, one admitted but never recorded (the
    // crash landed between the two appends), one prepared and never sent; the children's
    // turns begun; the parent's own turn open too.
    const before = new PendingWork(path);
    const inbox = new Inbox<Msg>(inboxPath);
    const seq2 = inbox.admit("a1", { text: "read chapter two", conversation: "fork/main-x-2" });
    const id2 = before.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", parent: "main", child: "fork/main-x-2", brief: "read chapter two" });
    before.admitted(id2, seq2);
    const id3 = before.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", parent: "main", child: "fork/main-x-3", brief: "chapter three" });
    inbox.admit("a1", { text: "chapter three", conversation: "fork/main-x-3" }); // admitted, never recorded
    const id4 = before.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", parent: "main", child: "fork/main-x-4", brief: "never sent" });
    inbox.admit("a1", { text: "the parent's own next message" }); // main: must survive
    const turns = new TurnLedger(turnsPath);
    turns.begin({ id: "child-2", agentId: "a1", about: "two", conversation: "fork/main-x-2" });
    turns.begin({ id: "child-3", agentId: "a1", about: "three", conversation: "fork/main-x-3" });
    turns.begin({ id: "main-turn", agentId: "a1", about: "the parent", conversation: "main" });

    // This process: the sweep runs before any replay.
    const delivered: { agentId: string; text: string; conversation: string }[] = [];
    const after = new PendingWork(path);
    const dropped = await after.sweep({
      dropForkAdmissions: () => new Inbox<Msg>(inboxPath).dropWhere(item => (item.message.conversation ?? "main").startsWith("fork/")),
      endForkTurns: how => new TurnLedger(turnsPath).endWhere(conversation => conversation.startsWith("fork/"), how),
      lastWordsOf: (_agent, conversation) => (conversation === "fork/main-x-2" ? "I had read half of it when" : undefined),
      deliver: (agentId, text, conversation) => {
        delivered.push({ agentId, text, conversation });
        return true;
      },
      keep(fork, text, settle) { this.deliver(fork.agentId, text, fork.parent, fork.workId, fork.id); settle(); },
      agentExists: () => true,
      jobStatus: async () => undefined,
    });
    assert.deepEqual(dropped.map(fork => fork.id), [id2, id3, id4]);
    assert.deepEqual(new PendingWork(path).open(), [], "all settled");

    // Every fork admission is gone — recorded or not — and the parent's own message is not.
    assert.deepEqual(new Inbox<Msg>(inboxPath).pending().map(item => item.message.text), ["the parent's own next message"]);
    // The children's turns are ended; the parent's is still interrupted.
    assert.deepEqual(new TurnLedger(turnsPath).interrupted().map(turn => turn.id), ["main-turn"]);

    // The parent is told about each, tagged, with last words where there were any, no path.
    assert.equal(delivered.length, 3);
    assert.ok(delivered.every(note => note.conversation === "main"));
    assert.match(delivered[0]!.text, new RegExp(`^\\[fork ${id2}\\] A fork you started was dropped by a restart`));
    assert.match(delivered[0]!.text, /Its last words: "I had read half of it when"/);
    assert.match(delivered[0]!.text, /nothing was re-run/);
    assert.doesNotMatch(delivered[0]!.text, /\.jsonl/);
    assert.match(delivered[1]!.text, /may never have been admitted/);
    const why = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line) as { event: string; why?: string }).filter(line => line.event === "dropped").map(line => line.why);
    assert.deepEqual(why, ["restart", "unrecorded", "unrecorded"]);
  } finally {
    cleanup();
  }
});

test("the sweep keeps its note and settles, whatever became of telling anybody; a fork whose report was on record before the process died is settled as reported, not dropped", async () => {
  const { root, cleanup } = home();
  try {
    const path = join(root, "pending-work.jsonl");
    const ledger = new PendingWork(path); ledger.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    const stuck = ledger.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", parent: "main", child: "fork/main-x-1", brief: "one" });
    ledger.admitted(stuck, 1);
    const late = ledger.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", parent: "main", child: "fork/main-x-2", brief: "two" });
    ledger.admitted(late, 2);
    // The second fork's report went on record and the process died before its row was closed.
    for (const [id, child] of [[stuck, "fork/main-x-1"], [late, "fork/main-x-2"]] as const) ledger.forks.spawned({ id, agentId: "a1", parent: "main", child, brief: "b" });
    ledger.forks.handed(late, "r1", "TWO_RESULT");
    // The third reported, was read, and was being steered when the process died: its row is open again, and nothing yet says it started.
    const steered = ledger.prepare({ data: { scope: parentScope("a1", "main"), background: true }, agentId: "a1", parent: "main", child: "fork/main-x-3", brief: "three" });
    ledger.forks.spawned({ id: steered, agentId: "a1", parent: "main", child: "fork/main-x-3", brief: "b" });
    ledger.forks.handed(steered, "r3", "THREE_RESULT"); ledger.commit([{ id: steered, how: "late" }]);
    ledger.reopen({ scope: parentScope("a1", "main"), id: steered, agentId: "a1", parent: "main", child: "fork/main-x-3", brief: "three" });

    const reborn = new PendingWork(path); reborn.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    const notes: string[] = [];
    const dropped = await reborn.sweep({
      dropForkAdmissions: () => 0,
      endForkTurns: () => 0,
      lastWordsOf: () => undefined,
      deliver: () => false,
      // Nobody can be told, and that holds nothing open: the note is kept and the row is settled.
      keep: (_fork, text, settle) => { notes.push(text); settle(); },
      agentExists: () => true,
      jobStatus: async () => undefined,
      refusal: fork => fork.id === steered ? undefined : "not this one",
      fail: (fork, why) => { notes.push(why); reborn.dropped(fork.id, "restart"); },
    });
    assert.deepEqual(reborn.resumable.map(fork => fork.id), [steered], "the steer is not lost in silence: told by the report it was opened over, not by a clock, the fork goes on");
    assert.deepEqual(dropped.map(fork => fork.id), [stuck]);
    assert.equal(notes.length, 1, "no dropped note for a fork that had reported");
    const events = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line) as { event: string; id: string; how?: string });
    assert.ok(events.some(entry => entry.event === "committed" && entry.id === late && entry.how === "late"));
    assert.equal(reborn.forks.get(late)!.handed!.text, "TWO_RESULT", "and its report is the one it made");
    assert.deepEqual(new PendingWork(path).open().map(fork => fork.id), [steered]);
  } finally {
    cleanup();
  }
});

test("inbox.drop counts only what was pending, and an unreadable ledger is reported rather than read as empty", () => {
  const { root, cleanup } = home();
  try {
    const inbox = new Inbox<{ text: string }>(join(root, "inbox.jsonl"));
    const a = inbox.admit("a1", { text: "a" });
    const b = inbox.admit("a1", { text: "b" });
    inbox.start([a]);
    assert.equal(inbox.drop(a), false, "already started: not counted");
    assert.equal(inbox.drop(999), false, "unknown: not counted");
    assert.equal(inbox.drop(b), true);
    assert.equal(inbox.drop(b), false, "twice: not counted twice");
    assert.deepEqual(inbox.pending(), []);

    assert.equal(new PendingWork(join(root, "absent.jsonl")).unreadable(), undefined);
    assert.match(new PendingWork(root).unreadable() ?? "", /EISDIR|illegal operation|directory/i);
  } finally {
    cleanup();
  }
});

test("after a restart a background fork is kept with its brief and its turn, counted, or ended as partial; a joined fork is dropped as before (INV-2644)", async () => {
  const { root, cleanup } = home();
  try {
    const path = join(root, "pending-work.jsonl");
    const ledger = new PendingWork(path);
    const start = (child: string, background: boolean) => {
      const id = ledger.prepare({ agentId: "a1", parent: "main", child, brief: child, data: { scope: parentScope("a1", "main"), background } });
      ledger.admitted(id, undefined);
      return id;
    };
    const goesOn = start("fork/main-x-1", true);
    const cannot = start("fork/main-x-2", true);
    const joined = start("fork/main-x-3", false);
    const cutShort = start("fork/main-x-4", false);
    ledger.detached(cutShort); // its join ended without it: it reports by message now
    assert.deepEqual(new PendingWork(path).open().map(fork => fork.background), [true, true, false, true]);

    const keptFrom: string[] = [];
    const failed: string[] = [];
    const notes: string[] = [];
    const deps = (of: PendingWork) => ({
      dropForkAdmissions: (keep: (conversation: string) => boolean) => { keptFrom.push(...["fork/main-x-1", "fork/main-x-2", "fork/main-x-3", "fork/main-x-4"].filter(keep)); return 0; },
      endForkTurns: () => 0,
      lastWordsOf: () => undefined,
      deliver: (_a: string, text: string) => { notes.push(text); return true; },
      keep: (_fork: unknown, text: string, settle: () => void) => { notes.push(text); settle(); },
      agentExists: () => true,
      jobStatus: async () => undefined,
      refusal: (fork: { id: string }) => (fork.id === cannot ? "its brief was lost before it began" : undefined),
      fail: (fork: { id: string }, why: string) => { failed.push(`${fork.id}: ${why}`); of.commit([{ id: fork.id, how: "partial", why }]); },
    });

    // The one that cannot go on ends as partial there and then, whoever could or could not be told; the rest are settled or kept.
    const first = new PendingWork(path);
    assert.deepEqual((await first.sweep(deps(first))).map(fork => fork.id), [joined], "only the joined fork is dropped");
    assert.deepEqual(keptFrom, ["fork/main-x-1", "fork/main-x-4"], "what goes on keeps its queued brief and its turn; nothing else in fork/* does");
    assert.deepEqual(first.resumable.map(fork => [fork.id, fork.resumes]), [[goesOn, 1], [cutShort, 1]]);
    assert.equal(notes.length, 1, "one dropped note, for the joined fork");
    assert.deepEqual(new PendingWork(path).open().map(fork => fork.id), [goesOn, cutShort]);

    // The next start has nothing more to say of it; the forks that go on are counted again.
    const second = new PendingWork(path);
    assert.deepEqual(await second.sweep(deps(second)), []);
    assert.deepEqual(failed, [`${cannot}: its brief was lost before it began`], "ended once, not once per start");
    assert.deepEqual(second.resumable.map(fork => [fork.id, fork.resumes]), [[goesOn, 2], [cutShort, 2]]);
    const events = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line) as { event: string; id: string; how?: string });
    assert.deepEqual(events.filter(entry => entry.id === cannot && entry.event === "committed").map(entry => entry.how), ["partial"]);

    // A fork that reported and is started again by a steer is open again under the id its parent knows, counted from nothing.
    second.commit([{ id: goesOn, how: "late" }]);
    second.reopen({ id: goesOn, agentId: "a1", parent: "main", child: "fork/main-x-1", brief: "one" });
    assert.deepEqual(new PendingWork(path).open().filter(fork => fork.id === goesOn).map(fork => [fork.background, fork.resumes]), [[true, 0]]);
  } finally {
    cleanup();
  }
});

test("a fork child's interrupted turn is not resumed with the others, ledger or no ledger: only when the fork ledger asks for it by name", () => {
  const { root, cleanup } = home();
  try {
    const turns = new TurnLedger(join(root, "turns.jsonl"));
    turns.begin({ id: "c", agentId: "a1", about: "slice", conversation: "fork/main-x-1" });
    turns.begin({ id: "m", agentId: "a1", about: "main", conversation: "main" });
    assert.deepEqual(turns.interrupted().map(turn => turn.id), ["m"]);
    assert.deepEqual(turns.interrupted({ includeForks: true }).map(turn => turn.id), ["c", "m"]);
  } finally {
    cleanup();
  }
});

test("a delegated job in the ledger: running stays open, exited commits, gone or interrupted is dropped with the log's path (docs/32 slice two)", async () => {
  const { root, cleanup } = home();
  try {
    const path = join(root, "pending-work.jsonl");
    const ledger = new PendingWork(path);
    const running = ledger.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", kind: "delegate", parent: "main", child: "job-aaaaaaaa", brief: "opencode: fix the tests" });
    const exited = ledger.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", kind: "delegate", parent: "main", child: "job-bbbbbbbb", brief: "opencode: lint" });
    const gone = ledger.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", kind: "delegate", parent: "main", child: "job-cccccccc", brief: "claude: docs" });
    const interrupted = ledger.prepare({ data: { scope: parentScope("a1", "main") }, agentId: "a1", kind: "delegate", parent: "main", child: "job-dddddddd", brief: "claude: build" });
    ledger.prepare({ agentId: "a1", kind: "delegate", parent: "main", child: "job-eeeeeeee", workId: "uncertain-work", brief: "ACP send acknowledgement lost", data: { scope: parentScope("a1", "main"), mode: "opening-session" } });
    for (const id of [running, exited, gone, interrupted]) ledger.admitted(id, undefined);
    assert.ok(ledger.open().every(work => work.kind === "delegate"));

    const notes: string[] = [];
    const dropped = await new PendingWork(path).sweep({
      dropForkAdmissions: () => 0,
      endForkTurns: () => 0,
      lastWordsOf: () => undefined,
      deliver: (_a, text) => { notes.push(text); return true; },
      keep(fork, text, settle) { this.deliver(fork.agentId, text, fork.parent, fork.workId, fork.id); settle(); },
      agentExists: () => true,
      jobStatus: async (_agent, jobId) =>
        jobId === "job-aaaaaaaa" ? { running: true }
        : jobId === "job-bbbbbbbb" ? { running: false, exit_code: 3, log_path: "/home/box/work/.jobs/job-bbbbbbbb.log" }
        : jobId === "job-dddddddd" ? { running: false, interrupted: true, log_path: "/home/box/work/.jobs/job-dddddddd.log" }
        : { running: false },
    });
    assert.deepEqual(dropped.map(work => work.child), ["job-cccccccc", "job-dddddddd"]);
    assert.deepEqual(new PendingWork(path).open().map(work => work.child), ["job-aaaaaaaa", "job-eeeeeeee"], "running jobs and unconfirmed ACP admissions survive restart for explicit cleanup");
    const events = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line) as { event: string; id: string; how?: string });
    assert.ok(events.some(entry => entry.event === "committed" && entry.id === exited && entry.how === "failed"), "exit 3 is failed");
    assert.equal(notes.length, 2);
    assert.match(notes[0]!, /is gone from the box/);
    assert.match(notes[1]!, /interrupted by a restart of the box daemon/);
    assert.match(notes[1]!, /job-dddddddd\.log — read_file it/);

    // The first observer commits; the next finds nothing open.
    assert.equal(new PendingWork(path).commitDelegate("job-aaaaaaaa", "done"), true);
    assert.equal(new PendingWork(path).commitDelegate("job-aaaaaaaa", "done"), false);
    assert.deepEqual(new PendingWork(path).open().map(work => work.child), ["job-eeeeeeee"], "settling the known job does not discard the unknown ACP admission");
  } finally {
    cleanup();
  }
});

test("after a restart an exited delegation is judged by its engine's report; without one, exit 0 is unknown (INV-908)", async () => {
  const { root, cleanup } = home();
  try {
    const path = join(root, "pending-work.jsonl");
    const ledger = new PendingWork(path);
    const quiet = ledger.prepare({ agentId: "a1", kind: "delegate", parent: "main", child: "job-00000001", brief: "pi: lint", data: { scope: parentScope("a1", "main"), engine: "pi" } });
    ledger.prepare({ agentId: "a1", kind: "delegate", parent: "main", child: "job-00000002", brief: "claude: docs", data: { scope: parentScope("a1", "main"), engine: "claude" } });
    const deps = {
      dropForkAdmissions: () => 0,
      endForkTurns: () => 0,
      lastWordsOf: () => undefined,
      deliver: () => true,
      keep: (_fork: unknown, _text: string, settle: () => void) => settle(),
      agentExists: () => true,
      jobStatus: async () => ({ running: false, exit_code: 0, log_path: "/log" }),
    };
    // No judge supplied: the exit code alone, and exit 0 says nothing about the work.
    await new PendingWork(path).sweep({ ...deps, jobStatus: async (_a: string, jobId: string) => (jobId === "job-00000001" ? { running: false, exit_code: 0 } : { running: true }) });
    const events = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line) as { event: string; id: string; how?: string; why?: string });
    const settled = events.find(entry => entry.event === "committed" && entry.id === quiet);
    assert.equal(settled?.how, "unknown");
    assert.match(settled?.why ?? "", /no completion report/);

    // With the host's judge, the judge settles it, and one it cannot settle stays open.
    const judged: string[] = [];
    await new PendingWork(path).sweep({ ...deps, settleExited: async fork => { judged.push(fork.child); return false; } });
    assert.deepEqual(judged, ["job-00000002"]);
    assert.deepEqual(new PendingWork(path).open().map(work => work.child), ["job-00000002"]);

    // The engine stays readable after the record is settled.
    assert.equal(new PendingWork(path).engineOf("job-00000001"), "pi");
    assert.equal(new PendingWork(path).engineOf("job-nope"), undefined);
  } finally {
    cleanup();
  }
});

test("neither legacy nor bound routine forks resume or tell a later window (INV-3122)", async () => {
  const path = join(tempDir("routine-forks-"), "pending.jsonl");
  const before = new PendingWork(path);
  for (const parent of ["routine/watch", "other"]) {
    const data = parent === "other" ? { background: true, execution: { root: "old", parent: "turn", boot: "gone", id: "fork" } } : { background: true };
    before.prepare({ agentId: "a1", parent, child: "fork/" + parent, brief: "old", data });
    before.prepare({ agentId: "a1", kind: "delegate", parent, child: "job/" + parent, brief: "old", data });
  }
  const after = new PendingWork(path);
  await after.sweep({
    agentExists: () => true, keep(fork, text, settle) { this.deliver(fork.agentId, text, fork.parent, fork.workId, fork.id); settle(); }, refusal: () => undefined,
    dropForkAdmissions: () => 0, endForkTurns: () => 0, lastWordsOf: () => undefined,
    deliver: () => assert.fail("no orphan wake"), jobStatus: async () => undefined,
  });
  assert.deepEqual(after.resumable, []);
  assert.deepEqual(new PendingWork(path).open(), []);
});
