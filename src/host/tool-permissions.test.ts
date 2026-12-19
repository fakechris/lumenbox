/**
 * An agent's ask-before settings (INV-1664): how a chip's state is resolved, what a body may
 * carry, and — the claim that matters — that at the gate the organisation's policy outranks
 * the agent's setting, which outranks the group default, and that an agent's "allow" loosens
 * nothing. Plus the verdict each step carries for the chat, live and after a restart.
 */

import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PolicyGate, type PolicyLimits } from "./policy.ts";
import { RuleStore } from "./rules.ts";
import { agentRulesFor, groupOf, orgFloor, parseToolPermissions, permissionFor, type ToolPermissions } from "./tool-permissions.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("a tool's setting is its own chip, else its group's default, else allow; the talking tools are never asked", () => {
  const permissions: ToolPermissions = { groups: { desk: "ask", web: "ask" }, tools: { read_file: "allow", Delegate: "ask" } };
  assert.equal(groupOf("bash"), "desk");
  assert.equal(groupOf("notion__search"), "desk", "a connected service's tools ride with the desk");
  assert.equal(groupOf("browser_open"), "web");
  assert.equal(groupOf("Delegate"), "code");
  assert.equal(groupOf("CreateAgent"), "team");
  assert.equal(groupOf("RunOnHost"), "other");
  assert.deepEqual(permissionFor(permissions, "bash"), { permission: "ask", source: "group", group: "desk" });
  assert.deepEqual(permissionFor(permissions, "read_file"), { permission: "allow", source: "tool", group: "desk" }, "a chip overrides its group");
  assert.deepEqual(permissionFor(permissions, "Delegate"), { permission: "ask", source: "tool", group: "code" });
  assert.deepEqual(permissionFor(permissions, "CreateAgent"), { permission: "allow", source: "default", group: "team" });
  assert.equal(permissionFor(permissions, "AskUser").permission, "allow", "asking a person before asking a person is a loop");
  assert.equal(permissionFor(undefined, "bash").permission, "allow");
  // Only an ask makes a rule, scoped to the agent, named for where it came from.
  const [rule] = agentRulesFor({ id: "a-1", name: "Nova" }, permissions, "bash");
  assert.equal(rule?.id, "agent:Nova/desk");
  assert.deepEqual(rule?.agents, ["a-1"]);
  assert.equal(rule?.source, "agent");
  assert.deepEqual(agentRulesFor({ id: "a-1", name: "Nova" }, permissions, "read_file"), [], "an allow makes no rule, so it can lift nothing");
});

test("a body's toolPermissions is checked by name, not quietly dropped", () => {
  assert.deepEqual(parseToolPermissions({ groups: { web: "ask" }, tools: { bash: "ask", AskUser: "ask" } }), { groups: { web: "ask" }, tools: { bash: "ask" } });
  assert.equal(parseToolPermissions(null), null);
  assert.equal(parseToolPermissions({}), null, "nothing set is no setting");
  assert.match(String(parseToolPermissions({ groups: { kitchen: "ask" } })), /no tool group "kitchen"/);
  assert.match(String(parseToolPermissions({ tools: { bash: "off" } })), /"off" is the tool list's/);
  assert.match(String(parseToolPermissions([])), /must be an object/);
});

function world(limits: Partial<PolicyLimits> = {}, rules: Record<string, string> = {}) {
  const dir = tempDir("agentbox-toolperm-");
  const rulesDir = join(dir, "rules");
  mkdirSync(rulesDir);
  for (const [name, content] of Object.entries(rules)) writeFileSync(join(rulesDir, `${name}.md`), content);
  const permissions = new Map<string, ToolPermissions>(), held = new Map<string, ToolPermissions>();
  const make = () => {
    const gate = new PolicyGate({
      path: join(dir, "policy.jsonl"),
      rules: new RuleStore(rulesDir),
      limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off", ...limits },
    });
    // A turn reads the setting it began under (`held`, by turn id), the live one otherwise, as permissionsInEffect does.
    gate.agentPermissions = (agentId, turnId) => (turnId !== undefined ? held.get(turnId) : undefined) ?? permissions.get(agentId);
    return gate;
  };
  const call = (gate: PolicyGate, tool: string, callId: string, agentId = "a-1", input: Record<string, unknown> = { command: "ls" }) =>
    gate.check({ kind: "tool", agentId, agentName: agentId === "a-1" ? "Nova" : "Rex", tool, input, callId });
  return { permissions, held, make, call, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("at the gate: the organisation's policy, then the agent's setting, then the group default — and an agent's allow loosens nothing", () => {
  const ask = (tool: string) => `---\neffect: ask\ntool: ${tool}\n---\nThe operator reviews ${tool}.\n`;
  const w = world({ approvalRequiredTools: ["write_file"] }, { "review-edit": ask("edit_file"), "no-delete": "---\neffect: deny\ntool: RemoveFile\n---\nNever.\n" });
  try {
    const gate = w.make();
    // Group default asks for the desk; the agent's own chip allows read_file; edit_file is allowed by the agent but the operator asks.
    w.permissions.set("a-1", { groups: { desk: "ask" }, tools: { read_file: "allow", edit_file: "allow", write_file: "allow" } });
    const bash = w.call(gate, "bash", "c1");
    assert.equal(bash.allow, false, "the group default asks");
    assert.ok(!bash.allow && bash.approval !== undefined, "with a consent card");
    assert.match(!bash.allow ? bash.approval!.description : "", /^\[rule agent:Nova\/desk\]/, "and the card says whose setting asked");
    assert.equal(w.call(gate, "read_file", "c2", "a-1", { path: "/x" }).allow, true, "the agent's own chip outranks its group");
    assert.equal(w.call(gate, "edit_file", "c3", "a-1", { path: "/x" }).allow, false, "an operator's ask is not lifted by the agent's allow");
    assert.equal(w.call(gate, "write_file", "c4", "a-1", { path: "/x" }).allow, false, "nor is the installation's approval list");
    assert.equal(w.call(gate, "bash", "c5", "a-2").allow, true, "another agent's calls are its own business");
    // The verdicts the chat draws, with their reasons.
    assert.equal(gate.verdicts.get("c1")?.verdict, "waiting");
    assert.match(gate.verdicts.get("c1")!.basis, /the agent's setting \(Nova: ask before any desk tool\)/);
    assert.deepEqual([gate.verdicts.get("c2")?.verdict, gate.verdicts.get("c2")?.basis], ["allowed", "nothing asks for this"]);
    assert.match(gate.verdicts.get("c3")!.basis, /operator rule review-edit/);
    assert.match(gate.verdicts.get("c4")!.basis, /approval list/);
    // The person allows the card: the step's mark says so, and the agent's retry runs on that consent.
    gate.grant(bash.allow ? "" : bash.approval!.id);
    assert.equal(gate.verdicts.get("c1")?.verdict, "asked");
    assert.equal(w.call(gate, "bash", "c6").allow, true);
    assert.equal(gate.verdicts.get("c6")?.verdict, "asked");
    assert.match(gate.verdicts.get("c6")!.basis, /a person's approval, once/);
    // A rule's deny, whatever the agent says.
    w.permissions.set("a-1", { tools: { RemoveFile: "allow" } });
    assert.equal(w.call(gate, "RemoveFile", "c7", "a-1", {}).allow, false);
    assert.deepEqual([gate.verdicts.get("c7")?.verdict, gate.verdicts.get("c7")?.basis], ["refused", "operator rule no-delete refuses it"]);
    // After a restart the marks are read back from the ledger.
    const again = w.make();
    assert.equal(again.verdicts.get("c1")?.verdict, "asked", "the answered card is not 'waiting' after a restart");
    assert.equal(again.verdicts.get("c7")?.verdict, "refused");
    // The floors the dialog greys, with their sources.
    const floor = (tool: string) => orgFloor(tool, { id: "a-1", name: "Nova" }, gate.floorContext());
    assert.deepEqual(floor("edit_file"), { effect: "ask", source: "operator rule review-edit" });
    assert.deepEqual(floor("RemoveFile"), { effect: "deny", source: "operator rule no-delete" });
    assert.equal(floor("write_file")?.source, "the installation's approval list of tools that always ask");
    assert.equal(floor("RunOnHost")?.effect, "ask");
    assert.equal(floor("bash"), undefined, "nothing outside the agent's own setting asks about bash here");
  } finally {
    w.cleanup();
  }
});

test("a conditional tier or path cannot force an approval floor across every call", () => {
  const w = world({ tierGate: "enforce" }, { "scoped": "---\neffect: ask\ntool: read_file\npath: /one\n---\nReview reads under /one.\n" });
  try {
    const gate = w.make();
    const context = gate.floorContext();
    assert.equal(context.rules.length, 1);
    const floor = (tool: string) => orgFloor(tool, { id: "a-1", name: "Nova" }, context);
    for (const tool of ["read_file", "FeishuWrite", "PoppyRequest", "connector_request"]) assert.equal(floor(tool), undefined, tool);
    assert.equal(floor("DingTalkWrite")?.effect, "ask");
    const search = { action: "bitable_search" };
    assert.equal(w.call(gate, "FeishuWrite", "s1", "a-1", search).allow, true);
    assert.equal(w.call(gate, "FeishuWrite", "w1", "a-1", { action: "doc_append" }).allow, false);
    w.permissions.set("a-1", { tools: { FeishuWrite: "ask" } });
    assert.equal(w.call(gate, "FeishuWrite", "s2", "a-1", search).allow, false);
  } finally { w.cleanup(); }
});

test("full access: every call that would ask runs and is recorded as such; a deny, a scoped task and another agent are untouched", async () => {
  const ask = (tool: string) => `---\neffect: ask\ntool: ${tool}\n---\nThe operator reviews ${tool}.\n`;
  const w = world({ approvalRequiredTools: ["write_file"] }, { "review-edit": ask("edit_file"), "no-delete": "---\neffect: deny\ntool: RemoveFile\n---\nNever.\n" });
  try {
    const gate = w.make();
    w.permissions.set("a-1", { groups: { desk: "ask" }, fullAccess: true });
    const run = (tool: string, callId: string, extra: Record<string, unknown> = {}, agentId = "a-1") =>
      gate.check({ kind: "tool", agentId, agentName: agentId === "a-1" ? "Nova" : "Rex", tool, input: { path: "/x", command: "ls" }, callId, ...extra } as never);
    assert.equal(run("bash", "f1").allow, true, "its own ask setting");
    assert.equal(run("edit_file", "f2").allow, true, "an operator's ask rule");
    assert.equal(run("write_file", "f3").allow, true, "the installation's approval list");
    assert.equal(run("RunOnHost", "f4").allow, false, "a command on the person's own machine keeps its own approval");
    assert.equal(run("browser_act", "f5", { irreversible: "a payment button" }).allow, true, "what the box found cannot be undone");
    assert.equal(run("bash", "f6", { delegated: { jobId: "j1" } }).allow, true, "a delegated engine, which could not ask for consent");
    assert.equal(gate.pending().length, 1, "the only card is the host command's");
    assert.match(gate.pending()[0]!.description, /RunOnHost|ls/);
    // The record says what would have asked, in the chat's mark and in the ledger row.
    assert.equal(gate.verdicts.get("f2")?.verdict, "allowed");
    assert.match(gate.verdicts.get("f2")!.basis, /full access.*would have asked because of operator rule review-edit/);
    assert.equal(w.make().verdicts.get("f2")?.verdict, "allowed", "read back after a restart");
    // What full access never lifts.
    assert.equal(run("RemoveFile", "f7").allow, false, "an operator's deny");
    assert.equal(run("bash", "f8", { taskLevel: 2 }).allow, false, "a task a person scoped to a plan");
    assert.equal(run("bash", "f9", {}, "a-2").allow, true);
    w.permissions.set("a-2", { groups: { desk: "ask" } });
    assert.equal(run("bash", "f10", {}, "a-2").allow, false, "another agent still asks");
    // Off again: the next call asks, as it did before.
    w.permissions.set("a-1", { groups: { desk: "ask" } });
    assert.equal(run("bash", "f11").allow, false);
    // Switched off while a turn that began with it on is still running: that turn's next call asks too. Switched on while a
    // turn that began without it runs, that turn goes on asking until it ends.
    w.held.set("turn-on", { groups: { desk: "ask" }, fullAccess: true });
    assert.equal(run("bash", "f12", { turnId: "turn-on" }).allow, false, "off now is off for the turn already running");
    w.permissions.set("a-1", { groups: { desk: "ask" }, fullAccess: true });
    w.held.set("turn-off", { groups: { desk: "ask" } });
    assert.equal(run("bash", "f13", { turnId: "turn-off" }).allow, false, "on now is not taken by a turn that began without it");
    assert.equal(run("bash", "f14", { turnId: "turn-on" }).allow, true, "on for the turn and on now");

    // A confirmation no rule asked for (an Outbox draft, a fan-out, an extension's pause) is allowed by the host, a tick later.
    w.permissions.set("a-1", { fullAccess: true });
    const draft = gate.requestConfirmation({ agentId: "a-1", agentName: "Nova", description: "send the weekly report to the team" });
    const ended = gate.settlements.wait(draft).ended;
    assert.equal(gate.settlements.endingOf(draft.id), undefined, "not before the caller has recorded what waits on it");
    assert.deepEqual(await ended, { how: "allowed", by: "full access", scope: "once" });
    // A task scoped to a summary or a plan stops before acting: its confirmation waits for a person, as its tool call is refused.
    for (const taskLevel of [1, 2] as const) {
      const scoped = gate.requestConfirmation({ agentId: "a-1", agentName: "Nova", description: "approve the purchase", taskLevel });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(gate.settlements.endingOf(scoped.id), undefined, `L${taskLevel}`);
    }
    // Switched off after the grant was arranged and before it ran: it waits for a person.
    const raced = gate.requestConfirmation({ agentId: "a-1", agentName: "Nova", description: "post the summary" });
    w.permissions.set("a-1", {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(gate.settlements.endingOf(raced.id), undefined, "switched off before the grant ran");
    w.permissions.set("a-1", { fullAccess: true });
    // Switched on during a turn that began without it: a confirmation from that turn waits, as its tool calls ask.
    w.held.set("turn-without", {});
    const midTurn = gate.requestConfirmation({ agentId: "a-1", agentName: "Nova", description: "send the draft", turnId: "turn-without" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(gate.settlements.endingOf(midTurn.id), undefined, "on is taken from the next turn, for confirmations too");
    // And switched off, the next confirmation waits for a person.
    w.permissions.set("a-1", {});
    const after = gate.requestConfirmation({ agentId: "a-1", agentName: "Nova", description: "send the monthly report" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(gate.settlements.endingOf(after.id), undefined);
    w.permissions.set("a-1", { fullAccess: true });
    // Connecting a folder on this computer is the person's picker's alone.
    const folder = gate.requestConfirmation({ agentId: "a-1", agentName: "Nova", description: "connect a folder", local: { kind: "folder", folder: "" } as never });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(gate.settlements.endingOf(folder.id), undefined);
    assert.ok(gate.pending().some(approval => approval.id === folder.id));
  } finally {
    w.cleanup();
  }
});

test("full access is a body's true or false, and saving it is a version a person can read", () => {
  assert.deepEqual(parseToolPermissions({ fullAccess: true }), { fullAccess: true });
  assert.equal(parseToolPermissions({ fullAccess: false }), null, "off is no setting");
  assert.match(String(parseToolPermissions({ fullAccess: "yes" })), /fullAccess must be true or false/);
});

// Full access widens what the agent may do; it does not take a person's own choice to be asked away (release check of #1538).
test("full access leaves a person's own 'always ask me' in force, for calls and confirmations", async () => {
  const dir = tempDir("full-access-always-ask-");
  mkdirSync(join(dir, "rules"), { recursive: true });
  try {
    const gate = new PolicyGate({
      path: join(dir, "policy.jsonl"), rules: new RuleStore(join(dir, "rules")),
      limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["write_file"], approvalRequiredCommands: [], tierGate: "off" },
      approvalDefaultMode: principal => (principal === "p-careful" ? "always_ask" : "important_only"),
    });
    gate.agentPermissions = () => ({ fullAccess: true });
    const run = (principalId: string, callId: string) => gate.check({ kind: "tool", agentId: "a-1", agentName: "Nova", tool: "write_file", input: { path: "/x" }, callId, principalId } as never);
    assert.equal(run("p-default", "c1").allow, true, "a person with the default: full access acts");
    assert.equal(run("p-careful", "c2").allow, false, "a person who asked to be asked every time is asked");
    // Paired with an operator's allow rule for the same tool: the rule lifts the installation's list, never a person's own choice.
    writeFileSync(join(dir, "rules", "allow-writes.md"), "---\neffect: allow\ntool: write_file\n---\nWrites are fine here.\n");
    const ruled = new PolicyGate({
      path: join(dir, "policy-ruled.jsonl"), rules: new RuleStore(join(dir, "rules")),
      limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["write_file"], approvalRequiredCommands: [], tierGate: "off" },
      approvalDefaultMode: principal => (principal === "p-careful" ? "always_ask" : "important_only"),
    });
    for (const full of [true, false]) {
      ruled.agentPermissions = () => (full ? { fullAccess: true } : {});
      const call = (principalId: string, callId: string) => ruled.check({ kind: "tool", agentId: "a-1", agentName: "Nova", tool: "write_file", input: { path: "/x" }, callId: `${callId}-${full}`, principalId } as never).allow;
      assert.equal(call("p-default", "r1"), true, `the allow rule lifts the list (full access ${full})`);
      assert.equal(call("p-careful", "r2"), false, `and not the person's own "always ask me" (full access ${full})`);
    }
    const draft = gate.requestConfirmation({ agentId: "a-1", agentName: "Nova", description: "send the report", principalId: "p-careful" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(gate.settlements.endingOf(draft.id), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Poppy's approval goes to the gate with the turn and the task it serves, so full access and the task's scope read there as
// they do for any confirmation: an L2 task's purchase waits for a person (release check of #1538).
test("a Poppy approval carries its turn and its task's level to the gate", async () => {
  const { poppyConfirmation } = await import("./poppy-tools.ts");
  const seen: Record<string, unknown>[] = [];
  const ask = poppyConfirmation({ agent: { id: "a-1", profile: { name: "Nova" } }, caller: { userId: "p-1" }, turnId: "turn-7", taskLevel: 2,
    policy: { requestConfirmation: input => { seen.push(input); return { id: "ap-1" }; } } });
  ask({ agentId: "a-1", agentName: "Nova", description: "approve the order" });
  assert.deepEqual([seen[0]!.principalId, seen[0]!.turnId, seen[0]!.taskLevel], ["p-1", "turn-7", 2]);
});
