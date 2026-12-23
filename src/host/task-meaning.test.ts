// What a task's lines meant is kept on the task (INV-2851), so nothing written after a line, and nothing the history
// has since let go of, changes what a reader is told. Each reader that used to work its answer out of the history is
// run here with the history filled past its cap by lines that have nothing to do with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CredentialWaits } from "./credential-waits.ts";
import { PendingWork } from "./pending-work.ts";
import { askOf } from "./person-ask.ts";
import { answerTyped, awaitsPerson, receiptOf, watchPersonWord } from "./person-word.ts";
import { inReviewSince, signOffReasons } from "./review-settle.ts";
import { currentFlag } from "./task-flag.ts";
import { blockedFor, choiceOf, waitOf } from "./task-meaning.ts";
import { taskStage } from "./task-stage.ts";
import { FIELDS, transition } from "./task-transition.ts";
import { sweepTaskWakes, TaskWakeMarks } from "./task-wakes.ts";
import { type Task, TASK_IDLE_MS, TASK_NUDGE_GAP_MS, TaskStore } from "./tasks.ts";

const T0 = new Date("2026-12-01T09:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const PERSON = "principal-chris", MIA = "mia";
const isAgent = (id: string) => id === MIA;
const STAGE = { undelivered: false, questionPending: false, active: false };

function board() {
  const tasks = new TaskStore(null);
  tasks.agents = { has: isAgent };
  const make = (title = "Ship the importer", more: Partial<Parameters<TaskStore["create"]>[0]> = {}) => tasks.create({ title, requester: PERSON, assigneeId: MIA, conversation: "main", now: T0, ...more })!;
  return { tasks, make };
}

/** Lines that have nothing to do with the work: a supervisor outside raising attention, over and over, until the history has let go of everything before them. */
function buried(tasks: TaskStore, id: string, from: number): Task {
  for (let n = 0; n < 35; n += 1) assert.equal(tasks.flag(id, "supervisor-1", `nobody has looked, check ${n}`, at(from + n)), "raised");
  const task = tasks.get(id)!;
  assert.equal(task.history.length, 30, "the history is at its cap");
  assert.ok(task.history.every(line => /^flagged for a person/.test(line.note ?? "")), "and holds nothing but the unrelated lines");
  return task;
}

test("an ask stays the ask, with its options and whom it waits on, when lines land after it and the history lets go of it", () => {
  const { tasks, make } = board(), task = make(), told: string[] = [];
  watchPersonWord(tasks, isAgent, (_task, text) => { told.push(text); });
  tasks.update(task.id, { status: "blocked", note: "Please tell me: which region to ship to first", options: ["EU", "US"] }, MIA, undefined, at(1));
  const asked = tasks.get(task.id)!.wait!;
  assert.deepEqual({ ...asked, id: "-" }, { id: "-", at: at(1).toISOString(), by: MIA, for: "blocked", on: PERSON, note: "Please tell me: which region to ship to first", options: ["EU", "US"] });
  assert.equal(asked.id, tasks.get(task.id)!.history.at(-1)!.id, "which ask it is: the id of the line that asked");

  const later = buried(tasks, task.id, 10);
  assert.equal(awaitsPerson(later, isAgent), true, "still in front of the person");
  assert.equal(receiptOf(later, isAgent), undefined, "a supervisor's lines are nobody's answer");
  assert.equal(askOf(later)?.title, "which region to ship to first", "the card still says what was asked");
  assert.deepEqual(choiceOf(later)?.options, ["EU", "US"], "with the answers it offered");
  assert.equal(taskStage(later, STAGE), "person/answer", "and its stage is still a question with options, not a bare block");
  assert.equal(told.length, 0);

  // The person answers by typing in the conversation: the newest ask that stands is found without the line that made it.
  answerTyped(tasks, MIA, { id: "m1", admissionKind: "person" as const, fromId: "user", fromName: "user", text: "EU first", priority: false, receivedAt: "", principalId: PERSON } as never, at(60).getTime());
  const answered = tasks.get(task.id)!;
  assert.deepEqual([receiptOf(answered, isAgent)?.what, receiptOf(answered, isAgent)?.text, receiptOf(answered, isAgent)?.heard], ["answered", "EU first", true]);
  assert.equal(answered.wait!.answer!.by, PERSON, "answered by whom, in which line, and that it was typed");
  assert.equal(answered.wait!.answer!.id, answered.history.at(-1)!.id);
  assert.equal(awaitsPerson(answered, isAgent), false);
  assert.equal(taskStage(answered, STAGE), "working/queued", "answered, it is no longer a question to choose on: the member's move, said by the stage (INV-3423)");

  const after = buried(tasks, task.id, 100);
  assert.equal(receiptOf(after, isAgent)?.text, "EU first", "the answer is still the card's line after it left the history");
  assert.equal(told.length, 0, "typed words are not delivered a second time, however many lines follow");
});

test("a word said on the card is delivered once, and is not said again when the history fills behind it", () => {
  const { tasks, make } = board(), task = make(), told: string[] = [];
  watchPersonWord(tasks, isAgent, (_task, text) => { told.push(text); });
  tasks.update(task.id, { signOff: true }, PERSON, undefined, at(1));
  tasks.deliveryCommand(task.id, "submit", MIA, { note: "Result: the importer runs.\nPlease check: the totals" }, undefined, at(2));
  tasks.update(task.id, { status: "doing", note: "the totals are off by one" }, PERSON, undefined, at(3));
  assert.equal(told.length, 1, "sent back with a reason: the member hears it");
  const after = buried(tasks, task.id, 10);
  assert.equal(told.length, 1, "and not again for any of the lines after");
  assert.deepEqual([receiptOf(after, isAgent)?.what, receiptOf(after, isAgent)?.text], ["returned", "the totals are off by one"]);
  assert.equal(after.wait!.left, at(3).toISOString(), "the card left where the ask put it when it was sent back");
});

test("every word a person writes on work that still waits reaches its member, also after the ask has left the history", () => {
  const { tasks, make } = board(), task = make(), told: string[] = [];
  watchPersonWord(tasks, isAgent, (_task, text) => { told.push(text); });
  tasks.update(task.id, { status: "blocked", note: "Halfway through the draft.", waitingOn: "the photographs" }, MIA, undefined, at(1));
  // One ask, forty words: the line that asked scrolls out of the thirty after the twenty-ninth.
  for (let n = 0; n < 40; n += 1) tasks.update(task.id, { note: `step ${n}` }, PERSON, undefined, at(2 + n));
  assert.ok(!tasks.get(task.id)!.history.some(line => line.status === "blocked"), "the ask is no longer in the history");
  assert.deepEqual(told.map(text => /step (\d+)/.exec(text)?.[1]), Array.from({ length: 40 }, (_, n) => String(n)), "each word once, in order, none lost when the ask scrolled out");
  assert.equal(receiptOf(tasks.get(task.id)!, isAgent)?.text, "step 39");
});

test("a turn that failed leaves a block the next turn's end closes, whatever was written in between (02-F9)", () => {
  const { tasks, make } = board(), task = make();
  tasks.update(task.id, { status: "doing" }, "channel", undefined, at(1));
  tasks.turnFailed(task.id, "the model did not answer", at(2));
  assert.equal(blockedFor(tasks.get(task.id)!), "channel-failure");
  // A supervisor flags it, the ageing sweep nudges it: neither is the failure being over, and neither hides it.
  tasks.flag(task.id, "supervisor-1", "blocked for an hour", at(3));
  assert.ok(tasks.recordNudge(task.id, "idle", at(4)));
  assert.equal(blockedFor(buried(tasks, task.id, 10)), "channel-failure", "the reason is the block's, not the last line's first word");
  // The retry succeeds and its turn ends.
  const closed = tasks.turnFinished(task.id, at(60))!;
  assert.equal(closed.task.status, "done", "the board says what the chat's card says");
  assert.equal(blockedFor(closed.task), undefined);

  // A block the member chose is not a failed turn, however its note begins.
  const parked = make("Parked on the person");
  tasks.update(parked.id, { status: "blocked", note: "failed: I could not find the invoice — which folder?" }, MIA, undefined, at(1));
  assert.equal(blockedFor(tasks.get(parked.id)!), undefined);
  assert.equal(tasks.turnFinished(parked.id, at(2))!.task.status, "blocked", "a status the agent chose survives its turn ending");
});

test("a due date's wake is owed until the agent or a person acts, not until the host writes any line (02-F17)", () => {
  const { tasks, make } = board();
  const due = at(60).toISOString(), ledger = new PendingWork(null), marks = new TaskWakeMarks(undefined);
  const first = make("Collect the figures"), waiting = make("Renew the contract", { blockedBy: [first.id] });
  tasks.update(waiting.id, { due, waitingOn: "the supplier's legal team" }, MIA, undefined, at(1));
  const sweep = (now: Date) => sweepTaskWakes({ tasks: tasks.list(), ledger, marks, isAgent }, now);
  assert.equal(sweep(at(30)), 0, "nothing is due yet");
  // The date passes. Before the sweep's next look, the host writes on the task: a mandate check, a supervisor's flag.
  tasks.revalidate(waiting.id, "principal-somebody-else", { mayDrive: id => id === "principal-somebody-else" }, at(61));
  assert.match(tasks.get(waiting.id)!.history.at(-1)!.note ?? "", /mandate stale/);
  buried(tasks, waiting.id, 62);
  assert.equal(sweep(at(120)), 1, "the wake is written: nobody has looked since the date");
  assert.equal(sweep(at(121)), 0, "once");

  // The agent itself worked on it after the date: that date is spent.
  const worked = make("Send the notices");
  tasks.update(worked.id, { due, waitingOn: "the printer" }, MIA, undefined, at(1));
  tasks.update(worked.id, { note: "the printer confirmed; sending now" }, MIA, undefined, at(70));
  buried(tasks, worked.id, 71);
  assert.equal(sweep(at(122)), 0, "whoever acted has seen it, and that is remembered after the line is gone");
});

test("a flag holds until the status moves, and a move the history has let go of still ended it", () => {
  const { tasks, make } = board(), task = make();
  tasks.flag(task.id, "supervisor-1", "nobody has looked for an hour", at(1));
  for (let n = 0; n < 35; n += 1) tasks.update(task.id, { note: `still working, step ${n}` }, MIA, undefined, at(2 + n));
  assert.equal(currentFlag(tasks.get(task.id)!)?.note, "nobody has looked for an hour", "notes are not a move: the flag holds");
  tasks.update(task.id, { status: "doing" }, MIA, undefined, at(50));
  assert.equal(currentFlag(tasks.get(task.id)!), undefined, "the status moved: the flag is over");
  for (let n = 0; n < 35; n += 1) tasks.update(task.id, { note: `carrying on, step ${n}` }, MIA, undefined, at(51 + n));
  const later = tasks.get(task.id)!;
  assert.ok(!later.history.some(line => line.status !== undefined), "the move is no longer in the history");
  assert.equal(currentFlag(later), undefined, "and the flag does not come back");
  assert.equal(later.flag?.moved, at(50).toISOString());
  assert.equal(tasks.flag(task.id, "supervisor-1", "nobody has looked for an hour", at(100)), "raised", "the same words later are a new flag, not the old one still held");
  assert.equal(currentFlag(tasks.get(task.id)!)?.at, at(100).toISOString());
});

test("a task put off is asked about again when the date comes, whatever the host wrote on it meanwhile; work on it starts the week over", () => {
  const day = 24 * 60, { tasks, make } = board();
  const idle = (title: string): Task => {
    const task = make(title);
    assert.ok(tasks.recordNudge(task.id, "idle", at(1)), "it was nudged once");
    tasks.update(task.id, { snoozeUntil: at(2 * day).toISOString() }, PERSON, undefined, at(2));
    return task;
  };
  const nudged = (now: Date) => tasks.age(now).filter(event => event.kind === "nudge").map(event => event.task.id);
  const soon = new Date(at(2 * day).getTime() + TASK_NUDGE_GAP_MS + 60_000);
  assert.ok(soon.getTime() - at(2).getTime() < TASK_IDLE_MS, "well inside the idle week");

  const quiet = idle("Put off, then only the host wrote");
  buried(tasks, quiet.id, 10);
  const worked = idle("Put off, then its agent worked on it");
  tasks.update(worked.id, { note: "found the missing figures" }, MIA, undefined, at(20));
  assert.deepEqual(nudged(soon), [quiet.id], "put off and untouched since: asked again; worked on since: a fresh week");
  assert.match(tasks.age(soon)[0]!.text, /still idle after being put off/);
});

test("work stopped for missing credentials is known by the reason it was stopped for, not by how its waiting-on line begins", () => {
  const { tasks, make } = board(), task = make();
  const waits = new CredentialWaits({
    tasks: () => tasks,
    check: () => ({ agent: { id: MIA, name: "Mia" }, coverage: { ok: false, items: [{ kind: "secret", id: "SUPPLIER_TOKEN", state: "missing", why: "not in the vault", where: { tab: "team", label: "Team secrets" }, by: ["supplier"] }] } }) as never,
    log: () => {},
  });
  assert.ok(waits.gate(task.id, "channel"));
  assert.equal(CredentialWaits.waiting(buried(tasks, task.id, 10)), true, "it still waits on them after anything else is written");
  // The member takes it up and parks it on a person; the old waiting-on words are still on the card.
  tasks.update(task.id, { status: "doing" }, "host", undefined, at(100));
  tasks.update(task.id, { status: "blocked", note: "Please tell me: which supplier account" }, MIA, undefined, at(101));
  const parked = tasks.get(task.id)!;
  assert.match(parked.waitingOn ?? "", /^credentials:/, "the words that were written for the first block are still there");
  assert.equal(CredentialWaits.waiting(parked), false, "but this block is the member's question, not the vault's");
});

test("a result in review knows since when, that a check left it to a person, and who has spoken, after the history lets go of the delivery", () => {
  const { tasks, make } = board(), task = make("Export the ledger", { signOff: true });
  tasks.deliveryCommand(task.id, "submit", MIA, { note: "Result: exported." }, undefined, at(1));
  tasks.update(task.id, { status: "review", decide: true, note: "File check none: no verdict; a person decides" }, "review-guard", undefined, at(2));
  const fresh = tasks.get(task.id)!;
  assert.deepEqual(signOffReasons(fresh, tasks, isAgent), ["asked", "undecided"]);
  const later = buried(tasks, task.id, 10);
  assert.equal(inReviewSince(later), at(1).getTime(), "in review since it was delivered, not since the oldest line remembered");
  assert.deepEqual(signOffReasons(later, tasks, isAgent), ["asked", "undecided"], "and still for a person to decide");
  assert.deepEqual(later.inReview, { at: at(1).toISOString(), decide: true, verdict: true, spoke: ["review-guard", "supervisor-1"] });
});

test("a record from before the fields is read by the legacy fallbacks, and its first write copies what they say onto it", () => {
  const old: Task = {
    id: "t1", title: "Name the product", status: "blocked", requester: PERSON, assigneeId: MIA, conversation: "main", createdAt: at(0).toISOString(), updatedAt: at(2).toISOString(),
    history: [
      { at: at(0).toISOString(), by: PERSON, status: "open", note: "created" },
      { at: at(1).toISOString(), by: MIA, status: "blocked", note: "Please tell me: what to call it", options: ["Lumen", "Halo"] },
      { at: at(2).toISOString(), by: PERSON, note: "call it Lumen" },
    ],
  };
  assert.equal(old.kept, undefined);
  assert.deepEqual([receiptOf(old, isAgent)?.what, receiptOf(old, isAgent)?.text, awaitsPerson(old, isAgent)], ["answered", "call it Lumen", false], "read from its lines, as before");
  const failed: Task = { ...old, id: "t2", history: [...old.history, { at: at(3).toISOString(), by: "channel", status: "blocked", note: "failed: timeout" }] };
  assert.equal(blockedFor(failed), "channel-failure");

  const moved = transition(old, { door: "update", changes: { note: "noted, thank you" } }, MIA, at(5), { agents: { has: isAgent } });
  assert.ok(!("refused" in moved));
  assert.equal(moved.task.kept, 1);
  assert.deepEqual([moved.task.wait?.note, moved.task.wait?.options, moved.task.wait?.answer?.text, moved.task.wait?.on], ["Please tell me: what to call it", ["Lumen", "Halo"], "call it Lumen", PERSON]);
  assert.equal(moved.task.actedAt, at(5).toISOString());
  assert.deepEqual(waitOf(moved.task, isAgent), moved.task.wait, "from then on the field is what readers get");
});

// The guard. Meaning read back out of a history is what this change removed: a reader that takes the newest line, or
// looks for a line by who wrote it or how its note begins, is wrong the day another line lands after it or the history
// is cut. What may still touch a history: task-history.ts (it writes it), task-legacy.ts (the fallbacks for old
// records), task-meaning.ts (reads only the lines a write just added), and the listed places below, each with why.
const HISTORY_READS: Record<string, { reads: number; why: string }> = {
  "host/task-delivery.ts": { reads: 1, why: "an identical hand-back repeated is one hand-back: compares the note just written" },
  "host/task-deps.ts": { reads: 1, why: "who closed a blocker, for the wake's wording (a plan closing its own cards wakes nobody)" },
  "host/task-attention.ts": { reads: 1, why: "who dropped a card and why, passed on as the reason its work root is cancelled" },
  "host/task-reply.ts": { reads: 1, why: "the newest line marked `reply`: a typed mark on the line, shown to a caller" },
  "host/task-deliverables.ts": { reads: 1, why: "the submission a deliverable is listed under: display" },
  "host/delivery-report.ts": { reads: 1, why: "the member's delivery note, quoted in the report to the person: display" },
  "host/review-dispatch.ts": { reads: 1, why: "the newest evidence, hashed into the delivery's version" },
  "host/org-knowledge-staleness.ts": { reads: 1, why: "when a task was dropped, to age what was learnt from it" },
  "host/golden.ts": { reads: 1, why: "an evaluation's report line: display" },
  "host/attention.ts": { reads: 1, why: "the turn id of the member's newest line, to link the item to its transcript" },
  "host/orchestrator.ts": { reads: 2, why: "the audit trigger and the pitfall writer read the line just written; the file is being changed for INV-2850 and was left alone" },
  "web/server.ts": { reads: 2, why: "the restart sweep; the file is at its size ceiling and was left alone" },
  "web/task-board-record.ts": { reads: 2, why: "what the board card shows as last said: display" },
  "web/mcp-contract.ts": { reads: 1, why: "legacy structured handoff fallback only, no note parsing" },
  "channels/board-view.ts": { reads: 1, why: "the chat board's last line: display" },
};

test("no production file reads meaning out of a task's history, beyond the listed places", () => {
  const src = join(import.meta.dirname, "..");
  // The newest line, a line found by a test on it, or the lines walked: `.map` and `.slice` (showing them) and `.length` are not meaning.
  const read = /\b\w*(?:task|card|record|held|changed)\w*\??\.history(?:\.(?:at|find|findLast|findIndex|findLastIndex|some|filter|forEach|reverse|every)\(|\[)|\[\.\.\.\w*(?:task|card|record)\w*\.history\]\.reverse/gi;
  const exempt = new Set(["host/task-history.ts", "host/task-legacy.ts", "host/task-meaning.ts"]);
  const found = Object.fromEntries((readdirSync(src, { recursive: true }) as string[])
    .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.endsWith(".sweep.ts") && !file.endsWith("-ui.ts")) // a sweep is a test
    .map(file => [relative(src, join(src, file)).replaceAll("\\", "/"), (readFileSync(join(src, file), "utf8").match(read) ?? []).length] as const)
    .filter(([file, count]) => count > 0 && !exempt.has(file)));
  const allowed = Object.fromEntries(Object.entries(HISTORY_READS).map(([file, entry]) => [file, entry.reads]));
  assert.deepEqual(found, allowed, "read the field (task-meaning.ts); a new field is written by transition and gets one legacy fallback in task-legacy.ts");
  for (const [file, entry] of Object.entries(HISTORY_READS)) assert.ok(entry.why.length > 20, `${file} says why`);
  // And a note is not parsed for what a line meant, outside the fallbacks: the reason a block was given is a field.
  const prefix = /\bnote\s*(?:\?\?\s*""\s*\))?\s*\.startsWith\(/g;
  const parsed = (readdirSync(src, { recursive: true }) as string[])
    .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.endsWith("-ui.ts") && /^(host|web|channels)\//.test(file.replaceAll("\\", "/")))
    .filter(file => /\bTask\b/.test(readFileSync(join(src, file), "utf8")) && prefix.test(readFileSync(join(src, file), "utf8")))
    .map(file => file.replaceAll("\\", "/"));
  assert.deepEqual(parsed.filter(file => !exempt.has(file)), [], "a note's first words are not a state");
});

test("the page reads what was asked and the answers offered from the fields, never from the newest line (INV-3422)", () => {
  const web = join(import.meta.dirname, "..", "web");
  // The newest line's options or its note, taken as the request: a flag, a nudge or anybody's remark written after the ask took the buttons away.
  const newest = /history[^;\n]*\)\s*\.options|\blast\.options\b|history[^;\n]*\.at\(-1\)\??\.(?:options|note)/g;
  const found = (readdirSync(web) as string[]).filter(file => file.endsWith("-ui.ts") && !file.endsWith(".test.ts"))
    .filter(file => newest.test(readFileSync(join(web, file), "utf8")));
  assert.deepEqual(found, [], "read row.choice and row.wait, which the board keeps with the request");
});

test("a request put to one person is theirs to answer and to put off: what anybody else writes on it is a remark (INV-3422)", () => {
  const ADA = "p-ada", BO = "p-bo";
  const { tasks, make } = board();
  const task = make("Sign the contract", { requester: ADA });
  tasks.update(task.id, { status: "blocked", note: "Which entity signs?", options: ["The parent", "The subsidiary"] }, MIA, undefined, at(1));
  assert.equal(waitOf(tasks.get(task.id)!, isAgent)?.on, ADA, "the wait says whom it is on");

  // Bo, who can open the conversation, writes on it: his words stay on the work and answer nothing.
  tasks.update(task.id, { note: "The subsidiary has the licence." }, BO, undefined, at(2));
  let now = tasks.get(task.id)!;
  assert.equal(now.history.at(-1)!.note, "The subsidiary has the licence.", "his remark is kept, for the member and for Ada to read");
  assert.equal(receiptOf(now, isAgent), undefined, "and is not Ada's answer");
  assert.equal(awaitsPerson(now, isAgent), true);
  assert.deepEqual(choiceOf(now)?.options, ["The parent", "The subsidiary"], "the answers offered still stand");

  // Nor does he set it aside for her.
  const put = tasks.update(task.id, { snoozeUntil: at(600).toISOString() }, BO, undefined, at(3))!;
  assert.match(put.coerced ?? "", /waits on p-ada/);
  assert.equal(tasks.get(task.id)!.snoozeUntil, undefined);
  assert.match(tasks.update(task.id, { status: "doing" }, BO, undefined, at(3))!.coerced ?? "", /waits on p-ada/, "nor moves the card off her list");
  assert.equal(tasks.get(task.id)!.status, "blocked");

  // Ada does both.
  assert.equal(tasks.update(task.id, { snoozeUntil: at(600).toISOString() }, ADA, undefined, at(4))!.coerced, undefined);
  tasks.update(task.id, { note: "The subsidiary" }, ADA, undefined, at(5));
  now = tasks.get(task.id)!;
  assert.deepEqual([receiptOf(now, isAgent)?.what, receiptOf(now, isAgent)?.by], ["answered", ADA]);
  assert.equal(choiceOf(now), undefined, "answered: nothing left to choose");
});

test("whom a wait is on is one person under any of their ids, when the host says so; a wait that names nobody is read as before (INV-3422)", () => {
  const { tasks, make } = board();
  tasks.sameActor = (kept, by) => kept === by || (kept === "p-ada" && by === "chat:ada");
  const task = make("Renew the domain", { requester: "p-ada" });
  tasks.update(task.id, { status: "blocked", note: "Which card?" }, MIA, undefined, at(1));
  tasks.update(task.id, { note: "The company card" }, "chat:ada", undefined, at(2));
  assert.equal(receiptOf(tasks.get(task.id)!, isAgent)?.by, "chat:ada", "her other sign-in is her");

  // An agent asked for this one, so its member's request names no person: whoever writes on it answers it, as before.
  const peer = tasks.create({ title: "Check the logs", requester: "agent-2", assigneeId: MIA, conversation: "main", now: T0 })!;
  tasks.agents = { has: id => id === MIA || id === "agent-2" };
  tasks.update(peer.id, { status: "blocked", note: "Which host?" }, MIA, undefined, at(3));
  assert.equal(waitOf(tasks.get(peer.id)!, id => id === MIA || id === "agent-2")?.on, undefined);
  tasks.update(peer.id, { note: "db-3" }, "p-bo", undefined, at(4));
  assert.equal(receiptOf(tasks.get(peer.id)!, id => id === MIA || id === "agent-2")?.what, "answered");
});

test("every kept field names its one legacy fallback, and the fallback exists", async () => {
  const legacy = await import("./task-legacy.ts") as Record<string, unknown>;
  for (const row of FIELDS) assert.equal(typeof legacy[row.legacy], "function", `${row.field}: ${row.legacy}`);
  const named = new Set(FIELDS.map(row => row.legacy));
  const exported = Object.keys(legacy).filter(name => name.startsWith("legacy") && name !== "legacySettlements");
  assert.deepEqual(exported.sort(), [...named].sort(), "one fallback per field, none without a field");
});

test("retire a legacy synthesized decision only when its own line records a handoff", () => {
  const choice = { id: "source", note: "没做完就停下了。继续、改计划，还是停下？", options: ["继续", "改计划", "停下"] };
  const task = { kept: 1, status: "blocked", choice, history: [{ id: "source", delivery: { action: "handoff" } }] } as unknown as Task;
  assert.equal(choiceOf(task), undefined);
  assert.deepEqual(choiceOf({ ...task, history: [] }), choice);
  assert.deepEqual(choiceOf({ ...task, choice: { ...choice, note: "Which next step?" } })?.options, choice.options);
});
