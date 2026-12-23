/**
 * Tests for picking a turn back up after the process ended underneath it.
 *
 * Three claims. A turn that began and never ended is *known* to have been interrupted rather than
 * guessed at. Resuming re-executes nothing — it reopens the conversation and lets the agent read
 * its own history. And a turn that kills the process is not retried forever, because a crash loop
 * that restarts itself is worse than a task that stopped.
 */

import { test } from "node:test";
import { routineResult } from "./run-result.ts";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  changedPromptSegments,
  giveUpNote,
  MAX_RESUMES,
  resumePrompt,
  TurnLedger,
  type InterruptedTurn,
} from "./resume.ts";

function ledgerPath(): { path: string; cleanup: () => void } {
  const dir = tempDir("agentbox-turns-");
  return { path: join(dir, "turns.jsonl"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a turn that began and never ended is the one that was interrupted", () => {
  const { path, cleanup } = ledgerPath();
  try {
    const ledger = new TurnLedger(path);
    ledger.begin({ id: "t1", agentId: "ada", about: "write the report", causedBy: ["m1"] });
    ledger.end("t1", "done");
    ledger.begin({ id: "t2", agentId: "ada", about: "deploy the thing", causedBy: ["m2"] });
    // t2 never ends: the process died here.

    // A fresh process reads the file, which is the only reason this is a fact and not a guess.
    const outstanding = new TurnLedger(path).interrupted();
    assert.deepEqual(
      outstanding.map((turn: InterruptedTurn) => turn.id),
      ["t2"]
    );
    assert.equal(outstanding[0]?.about, "deploy the thing");
    assert.equal(outstanding[0]?.attempt, 1);
    // The turns one message set off and how they ended, for a routine's result (INV-1404, INV-2153): t2 has no end yet,
    // and the same agent's other turn is not m2's.
    assert.deepEqual(new TurnLedger(path).turnsOf("m1"), { ids: new Set(["t1"]), ends: [{ how: "done" }] });
    assert.deepEqual(new TurnLedger(path).turnsOf("m2"), { ids: new Set(["t2"]), ends: [] });

    // The end line carries how the turn ended as a value, and what it was for; a later process reads all three (INV-3423).
    ledger.end("t2", "incomplete", new Date(), "spend_limit", undefined, undefined, { outcome: { how: "budget", which: "spend_limit" }, workId: "w2", taskId: "k2" });
    assert.deepEqual(new TurnLedger(path).turnsOf("m2").ends, [{ how: "incomplete", category: "spend_limit", outcome: { how: "budget", which: "spend_limit" } }]);
    assert.deepEqual(new TurnLedger(path).executionRecords().records.filter(record => record.id === "t2" && record.event === "end").map(record => [(record as { workId?: string }).workId, (record as { taskId?: string }).taskId]), [["w2", "k2"]]);
    // A turn the process stopped under: resumed as t4, which the host then gives up. The run reads the last attempt's end only.
    ledger.begin({ id: "t3", agentId: "ada", about: "send the digest", causedBy: ["m3"] });
    ledger.end("t3", "resumed");
    ledger.begin({ id: "t4", agentId: "ada", about: "send the digest", resumeOf: "t3" });
    assert.equal(new TurnLedger(path).outcomeOf("m3"), undefined, "handed on and still open: no ending is known yet");
    ledger.abandon("t4", "given-up");
    assert.deepEqual(new TurnLedger(path).turnsOf("m3"), { ids: new Set(["t3", "t4"]), ends: [{ how: "given-up", outcome: { how: "interrupted", by: "host", reason: "given-up" } }] });
    // A turn continued in place keeps its id (resumeOf names itself): the end it wrote before going on is not how it ended,
    // and the one it writes after is. Read as "handed on", its failure vanished and the run counted as done.
    ledger.begin({ id: "t5", agentId: "ada", about: "send the digest", causedBy: ["m5"] });
    ledger.end("t5", "continued");
    ledger.begin({ id: "t5", agentId: "ada", about: "send the digest", resumeOf: "t5" });
    assert.deepEqual(new TurnLedger(path).turnsOf("m5").ends, [], "going again: no ending yet");
    assert.equal(routineResult(new TurnLedger(path).turnsOf("m5").ends), "unreported", "and a run with no ending on record is not done");
    ledger.end("t5", "failed", new Date(), "provider", undefined, undefined, { outcome: { how: "failed", class: "provider", error: "upstream unavailable" }, workId: "w5" });
    assert.deepEqual(new TurnLedger(path).outcomeOf("m5"), { how: "failed", class: "provider", error: "upstream unavailable" });
    assert.equal(routineResult(new TurnLedger(path).turnsOf("m5").ends), "failed");
  } finally {
    cleanup();
  }
});

test("every ending is told where it is recorded, a restart's among them, with how", () => {
  const { path, cleanup } = ledgerPath();
  try {
    const ledger = new TurnLedger(path), told: string[] = [];
    ledger.onEnd = (id, how) => told.push(`${id}:${how}`);
    ledger.begin({ id: "t1", agentId: "ada", about: "write the report", causedBy: ["m1"] });
    ledger.end("t1", "done");
    ledger.begin({ id: "t2", agentId: "ada", about: "deploy the thing", causedBy: ["m2"] });
    // The process dies under t2. The next one gives it up: no turn ran, so no bus event says it ended, and this does.
    const next = new TurnLedger(path); next.onEnd = (id, how) => told.push(`${id}:${how}`);
    next.end(next.interrupted()[0]!.id, "given-up");
    assert.deepEqual(told, ["t1:done", "t2:given-up"]);
  } finally { cleanup(); }
});

test("however a turn ends, it is not outstanding", () => {
  const { path, cleanup } = ledgerPath();
  try {
    const ledger = new TurnLedger(path);
    for (const [id, how] of [
      ["t1", "done"],
      ["t2", "failed"],
      ["t3", "aborted"],
    ] as const) {
      ledger.begin({ id, agentId: "ada", about: id });
      ledger.end(id, how);
    }
    // A failure and an abort are ends. Leaving them open would have the next startup resume
    // something that already reported itself, which reads as the agent repeating itself for no
    // reason.
    assert.deepEqual(new TurnLedger(path).interrupted(), []);
  } finally {
    cleanup();
  }
});

test("attempts accumulate across resumptions, which is the crash-loop guard", () => {
  const { path, cleanup } = ledgerPath();
  try {
    const ledger = new TurnLedger(path);
    ledger.begin({ id: "t1", agentId: "ada", about: "the thing that kills us" });
    // The resumption closes the old entry and opens a linked one, so exactly one turn is ever
    // outstanding no matter how many times this happens.
    ledger.end("t1", "resumed");
    ledger.begin({
      id: "t2",
      agentId: "ada",
      about: "the thing that kills us",
      resumeOf: "t1",
      attempt: 2,
    });

    const outstanding = new TurnLedger(path).interrupted();
    assert.equal(outstanding.length, 1);
    assert.equal(outstanding[0]?.attempt, 2);
    assert.ok(MAX_RESUMES >= 2, "and two attempts is enough to tell a restart from a poison turn");
  } finally {
    cleanup();
  }
});

test("a clean shutdown marks its open turns, and the marker survives replay", () => {
  // The measured failure (2026-09-01): two operator restarts inside one minute spent a
  // healthy turn's whole resume budget and it was given up on. The marker is what lets
  // the resume tell "the operator ended the process" from "this turn ended the process".
  const { path, cleanup } = ledgerPath();
  try {
    const ledger = new TurnLedger(path);
    ledger.begin({ id: "t1", agentId: "ada", about: "healthy long task" });
    ledger.markClean("t1");

    const outstanding = new TurnLedger(path).interrupted();
    assert.equal(outstanding.length, 1);
    assert.equal(outstanding[0]?.cleanExit, true, "the interruption is known to be on purpose");

    // A crash-interrupted turn carries no marker — the budget still applies to it.
    ledger.begin({ id: "t2", agentId: "bob", about: "the thing that kills us" });
    const both = new TurnLedger(path).interrupted();
    assert.equal(both.find(turn => turn.id === "t2")?.cleanExit, undefined);

    // The marker belongs to the interruption, not the work: once t1 resumes as a new
    // turn and that one is crash-interrupted, the new turn is judged on its own.
    ledger.end("t1", "resumed");
    ledger.begin({ id: "t3", agentId: "ada", about: "healthy long task", resumeOf: "t1", attempt: 1 });
    const after = new TurnLedger(path).interrupted();
    assert.equal(after.find(turn => turn.id === "t3")?.cleanExit, undefined);
  } finally {
    cleanup();
  }
});

test("a torn last line costs one turn, not the file", () => {
  const { path, cleanup } = ledgerPath();
  try {
    writeFileSync(
      path,
      `${JSON.stringify({ id: "t1", event: "begin", agentId: "ada", at: "2026-08-20T10:00:00.000Z", attempt: 1, about: "real" })}\n` +
        `{"id":"t2","event":"begin","agentId":"ada","at":"2026`
    );
    const outstanding = new TurnLedger(path).interrupted();
    assert.deepEqual(outstanding.map(turn => turn.id), ["t1"]);
  } finally {
    cleanup();
  }
});

test("no ledger configured means no file and nothing outstanding", () => {
  // `null`, not `undefined`: a default parameter fires on an explicit `undefined` too.
  const ledger = new TurnLedger(null);
  ledger.begin({ id: "t1", agentId: "ada", about: "x" });
  assert.deepEqual(ledger.interrupted(), []);
});

test("a resumed turn is told what it may not assume", () => {
  const prompt = resumePrompt("deploy the release", "2026-08-20T10:00:00.000Z");
  // Not a person asking: an agent that thinks someone is waiting asks clarifying questions nobody
  // will answer.
  assert.match(prompt, /\[resumed\]/);
  assert.match(prompt, /Nobody re-sent this/);
  assert.match(prompt, /deploy the release/);

  // The load-bearing sentence. The natural reading of an interrupted log is "it failed", and acting
  // on that undoes work that succeeded.
  assert.match(prompt, /unknown is what it means — it may well have succeeded/);
  assert.match(prompt, /check the state of anything you may have been part-way through/i);
  assert.match(prompt, /prefer looking over redoing/);
});

test("giving up says why, and says a person is needed", () => {
  const note = giveUpNote("deploy the release", 2);
  assert.match(note, /interrupted 2 times/);
  assert.match(note, /not being picked up again/);
  // The distinction that matters to whoever reads it: this is probably the work, not the machine.
  assert.match(note, /likely to be in this work rather than in the machine/);
  assert.match(note, /needs a person to look/);
});

test("a work id survives every resume of the same work", () => {
  const { path, cleanup } = ledgerPath();
  try {
    const ledger = new TurnLedger(path);
    // Three attempts at one piece of work: the process died twice underneath it.
    ledger.begin({ id: "t1", agentId: "ada", about: "the long one", workId: "w1" });
    ledger.end("t1", "resumed");
    ledger.begin({ id: "t2", agentId: "ada", about: "the long one", workId: "w1", resumeOf: "t1", attempt: 2 });
    ledger.end("t2", "resumed");
    ledger.begin({ id: "t3", agentId: "ada", about: "the long one", workId: "w1", resumeOf: "t2", attempt: 3 });

    const outstanding = new TurnLedger(path).interrupted();
    // The point of the whole field: three turn ids, one work id. A cost report keyed on turn
    // id sees three unrelated short turns where there was one long piece of work.
    assert.deepEqual(outstanding.map(turn => turn.id), ["t3"]);
    assert.equal(outstanding[0]?.workId, "w1");
    assert.equal(outstanding[0]?.attempt, 3);
  } finally {
    cleanup();
  }
});

test("interrupted() carries every field a resumption has to pass on", () => {
  const { path, cleanup } = ledgerPath();
  try {
    const ledger = new TurnLedger(path);
    ledger.begin({
      id: "t1",
      agentId: "ada",
      about: "in a side thread",
      workId: "w9",
      personCanAnswer: true,
      goal: { taskId: "t-goal", workId: "w9", seq: 3, personSeq: 1 },
      conversation: "feishu:oc_1",
    });
    const [turn] = new TurnLedger(path).interrupted();
    // Named individually because this shape has already lost a field once: resumeOf is written
    // into the record and dropped from what interrupted() returns, so the lineage exists on disk
    // and never reaches the code that resumes. A workId that did the same would make the whole
    // field a no-op that still typechecks.
    assert.equal(turn?.workId, "w9");
    assert.equal(turn?.personCanAnswer, true, "the explicit capability survives the recovery record");
    assert.deepEqual(turn?.goal, { taskId: "t-goal", workId: "w9", seq: 3, personSeq: 1 });
    assert.equal(turn?.conversation, "feishu:oc_1");
    assert.equal(turn?.agentId, "ada");
  } finally {
    cleanup();
  }
});

test("a ledger written before workId existed still replays", () => {
  const { path, cleanup } = ledgerPath();
  try {
    // Exactly what an older build wrote: no workId anywhere.
    writeFileSync(
      path,
      `${JSON.stringify({ id: "old", event: "begin", agentId: "ada", at: new Date(0).toISOString(), attempt: 1, about: "before the field" })}\n`
    );
    const [turn] = new TurnLedger(path).interrupted();
    assert.equal(turn?.id, "old");
    // Absent, not invented. A synthesised id would join this turn's rows to nothing while
    // looking like a real grouping, which is worse than admitting the record predates the field.
    assert.equal(turn?.workId, undefined);
  } finally {
    cleanup();
  }
});

test("a begin record says which model, which build and which prompt produced the turn (R24)", () => {
  const root = tempDir("agentbox-resume-stamp-");
  try {
    const path = join(root, "turns.jsonl");
    const memoryProjection = {
      personal: { method: "model", body: ["a".repeat(64)], index: [], excluded: 2 },
      shared: { method: "empty", body: [], index: [], excluded: 0 },
    };
    new TurnLedger(path).begin({
      id: "t-stamp",
      agentId: "a1",
      about: "stamped",
      model: "MiniMax-M3",
      build: { version: "0.31.0", commit: "abc1234" },
      promptHash: "0123456789abcdef",
      contextEpoch: 3,
      contextMode: "clean",
      memoryProjection,
    });
    const record = JSON.parse(readFileSync(path, "utf8").trim()) as Record<string, unknown>;
    assert.equal(record.model, "MiniMax-M3");
    assert.deepEqual(record.build, { version: "0.31.0", commit: "abc1234" });
    assert.equal(record.promptHash, "0123456789abcdef");
    assert.equal(record.contextEpoch, 3);
    assert.equal(record.contextMode, "clean");
    assert.deepEqual(record.memoryProjection, memoryProjection);
    // Still an open turn to the resumer, which ignores the stamp.
    assert.equal(new TurnLedger(path).interrupted()[0]?.contextEpoch, 3);
    assert.equal(new TurnLedger(path).interrupted()[0]?.contextMode, "clean");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── custody is per conversation (INV-435) ─────────────────────────────────────────
import { openTurnFor } from "./resume.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("an open turn is matched by agent and conversation, and the main conversation is the ledger's absent one", () => {
  const open = [
    { id: "t1", agentId: "a1", at: "2026-09-11T10:00:00.000Z", about: "x", attempt: 0 },
    { id: "t2", agentId: "a1", at: "2026-09-11T10:01:00.000Z", about: "y", attempt: 0, conversation: "feishu-oc_room" },
    { id: "t3", agentId: "a2", at: "2026-09-11T10:02:00.000Z", about: "z", attempt: 0, conversation: "feishu-oc_other" },
  ];
  assert.equal(openTurnFor(open, "a1", "feishu-oc_room")?.id, "t2");
  assert.equal(openTurnFor(open, "a1", "main")?.id, "t1");
  // The case that held up deliveries: the agent has a turn open elsewhere, none here.
  assert.equal(openTurnFor(open, "a1", "feishu-oc_third"), undefined);
  assert.equal(openTurnFor(open, "a1")?.id, "t1", "no conversation: the coarse question");
  assert.equal(openTurnFor(open, "a3"), undefined);
});

test("the previous turn's prompt fingerprint is found per agent and conversation (INV-782)", () => {
  const { path, cleanup } = ledgerPath();
  try {
    const ledger = new TurnLedger(path);
    const a = { stable: "aaaaaaaaaaaaaaaa", volatile: "1111111111111111", tools: "tttttttttttttttt" };
    const b = { ...a, volatile: "2222222222222222" };
    const side = { ...a, tools: "ssssssssssssssss" };
    assert.equal(ledger.lastPromptFingerprint("ada"), undefined, "nothing yet");
    ledger.begin({ id: "t0", agentId: "ada", about: "before the field existed" });
    assert.equal(ledger.lastPromptFingerprint("ada"), undefined, "an old record without one is skipped");
    ledger.begin({ id: "t1", agentId: "ada", about: "one", promptFingerprint: a });
    ledger.begin({ id: "t2", agentId: "ada", about: "side", conversation: "feishu-oc_room", promptFingerprint: side });
    ledger.begin({ id: "t3", agentId: "ada", about: "two", promptFingerprint: b, promptChanged: ["volatile"] });
    ledger.begin({ id: "t4", agentId: "bob", about: "bob", promptFingerprint: side });

    const reread = new TurnLedger(path);
    assert.deepEqual(reread.lastPromptFingerprint("ada"), b, "the latest in the main conversation");
    assert.deepEqual(reread.lastPromptFingerprint("ada", "feishu-oc_room"), side);
    assert.equal(reread.lastPromptFingerprint("ada", "feishu-oc_other"), undefined);
    assert.deepEqual(changedPromptSegments(a, b), ["volatile"]);
    assert.deepEqual(changedPromptSegments(a, side), ["tools"]);
    assert.deepEqual(changedPromptSegments(a, a), []);
    assert.deepEqual(changedPromptSegments(a, { ...side, stable: "bbbbbbbbbbbbbbbb" }), ["stable", "tools"], "fixed order");

    const written = readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { id: string; promptChanged?: string[] });
    assert.deepEqual(written.find(record => record.id === "t3")?.promptChanged, ["volatile"]);
  } finally {
    cleanup();
  }
});

// The turn whose end fills the ledger is the one a waiting run reads next: its end must not vanish with the lines it archived.
test("a run's ending is still read right after its own end moved the ledger's settled lines to the archive (INV-3423)", async () => {
  const before = process.env.AGENTBOX_TURN_LEDGER_COMPACT_AT;
  process.env.AGENTBOX_TURN_LEDGER_COMPACT_AT = "3";
  const { TurnLedger: Small } = await import(`./resume.ts?compact=${Date.now()}`) as typeof import("./resume.ts");
  const dir = tempDir("agentbox-ledger-archive-"), path = join(dir, "turns.jsonl");
  try {
    const ledger = new Small(path);
    ledger.begin({ id: "a1", agentId: "ada", about: "first", causedBy: ["m1"] });
    ledger.end("a1", "done", new Date(), undefined, undefined, undefined, { outcome: { how: "completed", as: "done" }, workId: "w1" });
    ledger.begin({ id: "a2", agentId: "ada", about: "the digest", causedBy: ["m2"] });
    ledger.end("a2", "failed", new Date(), "provider", undefined, undefined, { outcome: { how: "failed", class: "provider", error: "upstream unavailable" }, workId: "w2" });
    assert.equal(readFileSync(path, "utf8"), "", "the live file was emptied by that end");
    assert.deepEqual(ledger.outcomeOf("m2"), { how: "failed", class: "provider", error: "upstream unavailable" });
    assert.equal(routineResult(ledger.turnsOf("m2").ends), "failed", "not unreported, and not done");
    assert.deepEqual([...ledger.turnsOf("m2").ids], ["a2"], "and its cost is still charged to it");
  } finally {
    if (before === undefined) delete process.env.AGENTBOX_TURN_LEDGER_COMPACT_AT; else process.env.AGENTBOX_TURN_LEDGER_COMPACT_AT = before;
    rmSync(dir, { recursive: true, force: true });
  }
});
