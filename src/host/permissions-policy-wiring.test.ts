import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { askingPersonIn } from "./ask-every-step.ts";
import { PolicyGate } from "./policy.ts";

const tempDirs: string[] = [];
function makeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "lumen-perm-gate-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const limits = { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off" as const };
const gateIn = (home: string, askingPerson?: (principalId: string | undefined, agentId: string | undefined) => string | undefined) =>
  new PolicyGate({ path: join(home, "policy.jsonl"), limits, ...(askingPerson ? { askingPerson } : {}) });
const req = (principalId?: string, tool = "bash", input: Record<string, unknown> = { command: "ls" }, extra: Record<string, unknown> = {}) =>
  ({ kind: "tool" as const, agentId: "a1", agentName: "Ada", ...(principalId !== undefined ? { principalId } : {}), tool, input, ...extra });

describe("a person's \"ask me before every step\" (INV-2791, INV-2820)", () => {
  it("is held by the gate alone: set there, read there, and the same after a restart", () => {
    const home = makeHome();
    const gate = gateIn(home);
    assert.equal(gate.check(req("u-alice")).allow, true, "the default asks only about what matters");
    assert.equal(gate.setAskMode("u-alice", "always_ask", "u-alice")?.defaultMode, "always_ask");
    const asked = gate.check(req("u-alice"));
    assert.equal(asked.allow, false);
    assert.equal(asked.approval?.everyStep, true, "the card says it asks because the person chose every step");
    assert.equal(gate.check(req("u-alice", "AskUser", { question: "Proceed?" })).allow, true, "talking to the person is not a step");
    assert.equal(gate.check(req("u-bob")).allow, true, "another person keeps their own choice");
    // Nothing beside the policy record: a second gate over the same file reads the same choice.
    assert.equal(existsSync(join(home, "permissions-prefs.json")), false);
    assert.equal(gateIn(home).askMode("u-alice").defaultMode, "always_ask");
    gate.setAskMode("u-alice", "important_only", "u-alice");
    assert.equal(gate.check(req("u-alice", "bash", { command: "pwd" })).allow, true);
    assert.equal(gateIn(home).askMode("u-alice").defaultMode, "important_only");
  });

  it("carries an earlier permissions-prefs.json over once, and never reads it again", () => {
    const home = makeHome();
    const file = join(home, "permissions-prefs.json");
    writeFileSync(file, JSON.stringify({ principals: { default: { defaultMode: "always_ask", updatedAt: "2026-12-01T00:00:00.000Z" }, "u-bob": { defaultMode: "bogus" } } }));
    const gate = gateIn(home);
    assert.equal(gate.askMode(undefined).defaultMode, "always_ask");
    assert.equal(gate.askMode(undefined).updatedAt, "2026-12-01T00:00:00.000Z");
    assert.equal(existsSync(file), false, "renamed, so it is not a second source");
    assert.equal(existsSync(`${file}.migrated`), true);
    gate.setAskMode(undefined, "important_only", "operator");
    assert.equal(gateIn(home).askMode(undefined).defaultMode, "important_only", "the record, not the old file, decides after the move");
  });

  it("does not ask before an agent hands its own task back, and still asks before it moves another", () => {
    const gate = gateIn(makeHome());
    gate.setAskMode(undefined, "always_ask", "operator");
    // Dispatch marks a hand-back of the task the turn serves (run-later-gate.ts); the gate cannot know the task itself.
    assert.equal(gate.check(req(undefined, "Tasks", { action: "submit", id: "t1" }, { handsBack: true })).allow, true);
    assert.equal(gate.check(req(undefined, "Tasks", { action: "submit", id: "t2" })).allow, false);
  });

  it("lets a routine's own check run, so always-ask does not fail it into a pause; the routine's turn still asks", () => {
    const gate = gateIn(makeHome());
    gate.setAskMode(undefined, "always_ask", "operator");
    assert.equal(gate.check(req(undefined, "bash", { command: "sh ./check.sh /state" }, { routineCheck: true })).allow, true);
    assert.equal(gate.check(req(undefined, "bash", { command: "sh ./work.sh" })).allow, false);
  });

  it("on an organisation, applies a member's choice to their agent's runs nobody started; a personal installation has one person", () => {
    const home = makeHome();
    let mode: "organisation" | "single-machine" = "organisation";
    const roster = () => ({ installation: () => ({ mode }) });
    const members: Record<string, "everyone" | string[]> = { a1: ["u-alice"], shared: "everyone" };
    const gate = gateIn(home, askingPersonIn(agentId => members[agentId]!, roster));
    gate.setAskMode("u-alice", "always_ask", "u-alice");
    assert.equal(gate.check(req(undefined)).allow, false, "a timed run of Alice's own agent is under her choice");
    // From her chat account the request carries her roster id, found once at that door; the gate looks nothing up (INV-3420).
    assert.equal(gate.check(req("feishu:ou_alice", "bash", { command: "date" }, { personId: "u-alice" })).allow, false, "her chat account, admitted as her, is under her choice");
    assert.equal(gate.check(req("feishu:ou_alice", "bash", { command: "date" })).allow, true, "the name alone, with no person found for it, is not her");
    assert.equal(gate.check(req("u-bob", "bash", { command: "id" })).allow, true, "Bob driving it is under Bob's");
    assert.equal(gate.check({ ...req(undefined, "bash", { command: "uname" }), agentId: "shared" }).allow, true, "a shared box's unattended run is nobody's choice");
    mode = "single-machine";
    gate.setAskMode("u-owner", "always_ask", "u-owner");
    assert.equal(gate.askMode(undefined).defaultMode, "always_ask", "the one person's choice, whichever door set it");
    assert.equal(gate.check({ ...req(undefined, "bash", { command: "whoami" }), agentId: "shared" }).allow, false);
  });
});
