import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PolicyGate, type PolicyRequest } from "../host/policy.ts";
import { answerApproval, answerFromChat } from "./approval-answer.ts";
import { consentsIn } from "./consent-in-thread.ts";
import { withSent } from "./sent-in-thread.ts";
import type { DisplayEntry } from "./transcript.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

// INV-2385: a consent card answered left a toast and nothing else, so "the step you approved earlier" could not be found.
test("an answered or ended consent is one line in the conversation that asked it, by time, read from the gate's record", () => {
  const dir = tempDir("consent-lines-"), path = join(dir, "policy.jsonl");
  let clock = Date.parse("2026-11-29T10:00:00Z");
  const at = (minutes: number) => new Date(Date.parse("2026-11-29T10:00:00Z") + minutes * 60_000).toISOString();
  const gate = new PolicyGate({ path, now: () => new Date(clock), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: ["rm "] } });
  const people = [{ id: "chris", name: "Chris", role: "admin" as const, identities: ["web:chris"] }, { id: "dee", name: "Dee", role: "driver" as const, identities: ["feishu:ou_dee"] }];
  const roster = { list: () => people, byId: (id: string) => people.find(person => person.id === id), signedIn: (signIn: string) => people.find(person => person.identities.includes(signIn)), resolve: (identity: string) => people.find(person => person.identities.includes(identity)) ?? { id: identity, name: identity, role: "viewer" as const, identities: [identity] } };
  const deps = { policy: gate, parked: () => false, deliverSystem: () => {} };
  const ask = (minute: number, command: string, callId: string) => {
    clock = Date.parse(at(minute));
    const decision = gate.check({ kind: "tool", agentId: "ada", agentName: "Ada", tool: "bash", input: { command }, callId } as PolicyRequest);
    assert.equal(decision.allow, false, command);
    return gate.pending().at(-1)!.id;
  };
  const answer = (minute: number, run: () => unknown) => { clock = Date.parse(at(minute)); assert.ok(run()); };
  try {
    const always = ask(1, "rm build/a.txt", "c1");
    answer(2, () => answerApproval(deps, { id: always, allow: true, scope: "always", decider: "user:chris" }));
    clock = Date.parse(at(3));
    const draft = gate.requestConfirmation({ agentId: "ada", agentName: "Ada", description: "Send the October summary to the finance group" }).id;
    answer(4, () => answerApproval(deps, { id: draft, allow: false, scope: "once", reason: "Not before the numbers are checked", decider: "user:dee device:phone-1" }));
    const fromChat = ask(5, "rm build/b.txt", "c3");
    answer(6, () => answerFromChat({ ...deps, personOf: identity => roster.signedIn(identity), mayAnswer: () => true, mayDrive: () => true }, { approvalId: fromChat, reply: "once", identity: "feishu:ou_dee" }));
    const lapsed = ask(7, "rm build/c.txt", "c4");
    answer(8, () => gate.end(lapsed, { how: "expired", by: "host", reason: "waited 25 hours for an answer; the limit is 24" }));
    const elsewhere = ask(9, "rm build/d.txt", "c5");
    answer(10, () => answerApproval(deps, { id: elsewhere, allow: true, scope: "once", decider: "user:chris" }));
    ask(11, "rm build/e.txt", "c6"); // still waiting: its card, no line

    const step = (minute: number, approvalId: string): DisplayEntry => ({ kind: "tools", at: at(minute), tools: [{ name: "bash", detail: "rm", gate: { verdict: "asked", basis: "", approvalId } }] });
    const said = (minute: number, text: string): DisplayEntry => ({ kind: "text", role: "assistant", text, at: at(minute) });
    const thread: DisplayEntry[] = [{ kind: "text", role: "user", text: "Clean the build folder", at: at(0) }, step(1, always), said(2.5, "Removed a."), step(5, fromChat), said(6.5, "Removed b."), step(7, lapsed), said(12, "c is still there.")];
    const lines = consentsIn(path, roster);
    const drawn = (viewer: string | undefined) => withSent(thread, [], lines("ada", "main", thread, viewer)).map(entry => entry.kind === "consent" ? `${entry.decision}:${entry.by.you === true ? "you" : entry.by.name ?? "-"}@${entry.by.door}${entry.reason !== undefined ? `(${entry.reason})` : ""}` : entry.kind);
    assert.deepEqual(drawn("web:chris"),
      ["text", "tools", "always:you@web", "text", "refused:Dee@phone(Not before the numbers are checked)", "tools", "once:Dee@feishu", "text", "tools", "expired:-@host", "text"],
      "each at the time it was decided, between the step that asked and what the agent did next; the confirmation no step waited on is in the conversation it was answered back to; another conversation's step has none here");
    assert.deepEqual(drawn("feishu:ou_dee").filter(line => line.includes(":")).slice(0, 2), ["always:Chris@web", "refused:you@phone(Not before the numbers are checked)"], "\"you\" is whoever reads it");
    const line = lines("ada", "main", thread, undefined)[0]!;
    assert.match(line.detail, /rm build\/a\.txt/, "the exact text the card showed");
    assert.deepEqual(line.by, { door: "web", name: "Chris", you: true }, "nobody signed in is the installation's one admin");
    assert.deepEqual(lines("ada", "feishu-1", [], undefined), [], "a conversation without the steps holds none of their lines");

    // After a restart the record is the same, and what is written later is read without reading the file again from the top.
    const reread = consentsIn(path, roster)("ada", "main", thread, "web:chris");
    assert.equal(reread.length, 4, "after a reload, the same four lines");
    appendFileSync(path, "{\"at\":\"2026-11-29T10:20:00.000Z\",\"kind\":\"approval-den"); // a line still being written
    assert.equal(lines("ada", "main", thread, "web:chris").length, 4, "half a line is not read");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a request for a folder on this computer is never \"allowed\" from a phone or a chat — that would connect nothing; put aside, the agent is told (INV-2394)", () => {
  const dir = tempDir("consent-folder-");
  try {
    const gate = new PolicyGate({ path: join(dir, "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [] } });
    const told: string[] = [];
    const deps = { policy: gate, parked: () => false, deliverSystem: (_agent: string, text: string, conversation: string) => { told.push(`${conversation}: ${text}`); } };
    const card = gate.requestConfirmation({ agentId: "ada", agentName: "Ada", description: "Ada: connect a folder on this computer", local: { kind: "folder", folder: "", conversation: "side-1" } });
    assert.equal(answerApproval(deps, { id: card.id, allow: true, scope: "once", decider: "user:chris device:phone-1" }), false);
    assert.equal(gate.pending().length, 1, "still waiting for the picker");
    assert.equal(answerApproval(deps, { id: card.id, allow: false, scope: "once", decider: "user:chris device:phone-1" }), true);
    assert.deepEqual(told, ["side-1: [The person did not connect a folder now. Do not ask again in this conversation; do without it, or say what cannot be done.]"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// INV-2873: a routine's run asked, ended, and nobody waited; its answer was posted into the main conversation as "make the same call
// again now", where it was held behind unrelated work or replayed there, spending a "once" grant the routine's next run needed.
test("an answer goes back to the work that asked; a turn with no work (a routine's run) gets none, and its next run's same call finds the grant", () => {
  const dir = tempDir("consent-return-"), path = join(dir, "policy.jsonl");
  const gate = new PolicyGate({ path, limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: ["rm "] } });
  const told: { conversation: string; work?: unknown; text: string }[] = [];
  const deps = { policy: gate, parked: () => false, deliverSystem: (_agent: string, text: string, conversation: string, work?: unknown) => { told.push({ conversation, text, ...(work !== undefined ? { work } : {}) }); } };
  const routineCall = { kind: "tool", agentId: "ada", agentName: "Ada", tool: "bash", input: { command: "rm -rf /tmp/weekly-report" } } as PolicyRequest;
  const ask = (request: PolicyRequest) => { const decision = gate.check(request); assert.ok(!decision.allow && decision.approval !== undefined); return decision.approval.id; };
  try {
    for (const scope of ["once", "session"] as const) {
      assert.ok(answerApproval(deps, { id: ask(routineCall), allow: true, scope, decider: "user:chris" }));
      assert.equal(told.length, 0, `allowed ${scope}: nothing is posted anywhere — no turn waits on it`);
      assert.equal(gate.check(routineCall).allow, true, `the routine's next run makes the same call and it is allowed (${scope})`);
    }
    assert.ok(answerApproval(deps, { id: ask({ ...routineCall, input: { command: "rm -rf /tmp/other" } } as PolicyRequest), allow: false, scope: "once", decider: "user:chris" }));
    assert.equal(told.length, 0, "refused: recorded, and nothing posted either");

    const work = { id: "w-1", owner: "ada", conversation: "feishu:oc_team", generation: 1, epoch: 0 };
    assert.ok(answerApproval(deps, { id: ask({ ...routineCall, input: { command: "rm -rf /tmp/draft" }, returnTo: { work, conversation: "feishu:oc_team" } } as PolicyRequest), allow: true, scope: "once", decider: "user:chris" }));
    assert.equal(told.length, 1);
    assert.deepEqual([told[0]!.conversation, told[0]!.work], ["feishu:oc_team", work], "a person's turn hears it in its own conversation, on its own work");
    assert.match(told[0]!.text, /rm -rf \/tmp\/draft/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
