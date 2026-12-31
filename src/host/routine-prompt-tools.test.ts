import { fixturePrompt } from "../testing/admission.ts";
/**
 * A routine is offered every tool its own prompt tells it to call (INV-2974).
 *
 * The prompt a run opens with says "call NothingToSay" when there is nothing to report and "use SendRoutineMessage" for
 * a message; a routine that declares `allowed-tools` is offered only those, plus what the host adds. The two must agree,
 * or a run with nothing to say ends in prose that is delivered to the chat instead of in a deliberate silence.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { catalogDataDir } from "./catalog.ts";
import { listenerPrompt, routineToolScope, triggerPrompt } from "./routine-prompt.ts";
import { runRoutine, type RoutineRunHost } from "./routine-run.ts";
import { allowedToolsFrom, KNOWN_TOOL_NAMES } from "./skills.ts";
import { webhookPrompt } from "./webhooks.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** Every built-in routine on the list or in a team (not the kept legacy ones), with its frontmatter. */
function builtInRoutines(): { name: string; head: string }[] {
  const root = join(catalogDataDir(), "templates");
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter(path => /(^|\/)routines\/[^/]+\/SKILL\.md$/.test(path) && !path.startsWith("legacy/"))
    .map(path => ({ name: path, head: /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(root, path), "utf8"))?.[1] ?? "" }));
}

const field = (head: string, key: string) => new RegExp(`^${key}:\\s*(.+)$`, "m").exec(head)?.[1]?.trim();

/** The prompt a routine opens with, as the host writes it for what starts it, from what it is offered (`undefined`: everything). */
function openingPrompt(head: string, offered: readonly string[] | undefined): string {
  const deliver = field(head, "deliver"), when = field(head, "deliver_when") as "always" | "changed" | undefined;
  if (field(head, "schedule") !== undefined) return triggerPrompt("X", "/skills/x/SKILL.md", "daily", deliver, undefined, when, offered);
  return [listenerPrompt("X", "/skills/x/SKILL.md", { text: "hi", sender: "a", chatKey: "c" }, offered), webhookPrompt({ skillName: "X", path: "/skills/x/SKILL.md", body: "{}", ...(offered !== undefined ? { offered } : {}) })].join("\n");
}

/** The tools a prompt tells the routine to call or use, by name. */
function toldToCall(prompt: string): string[] {
  return [...new Set([...prompt.matchAll(/\b(?:call|use|through)\s+`?([A-Z][A-Za-z]+)`?/g)].map(match => match[1]!))].filter(name => KNOWN_TOOL_NAMES.has(name));
}

/** Tools a routine is offered only when its own allowed-tools names them: the prompt may promise them only then. */
const ONLY_WHEN_DECLARED = ["NothingToSay", "SendRoutineMessage"];

test("a routine's prompt names exactly the tools it is offered: everything it is told to call is offered, and a tool it was not given is never promised (INV-2974)", () => {
  const routines = builtInRoutines();
  assert.ok(routines.length >= 7);
  const silent: string[] = [];
  for (const routine of routines) {
    const line = field(routine.head, "allowed-tools");
    const offered = line === undefined ? undefined : routineToolScope(allowedToolsFrom(line, KNOWN_TOOL_NAMES).tools);
    const prompt = openingPrompt(routine.head, offered);
    const told = toldToCall(prompt);
    for (const tool of told) assert.ok(offered === undefined || offered.includes(tool), `${routine.name}: its prompt tells it to call ${tool}, which it is not offered`);
    for (const tool of ONLY_WHEN_DECLARED) {
      if (offered !== undefined && !offered.includes(tool)) assert.ok(!prompt.includes(tool), `${routine.name}: ${tool} is not offered, so the prompt does not name it`);
    }
    if (told.includes("NothingToSay")) silent.push(routine.name.split("/").at(-2)!);
  }
  // The ones the bug named that the shelf carries declare NothingToSay and are told to use it; morning-affairs reports every run.
  for (const slug of ["morning-brief", "mention-check", "due-commitments", "nightly-audit", "morning-sales-brief", "friday-report"]) {
    assert.ok(silent.includes(slug), `${slug} is offered NothingToSay and told to use it`);
  }
  assert.ok(!silent.includes("morning-affairs"));
});

test("a routine that restricts its tools can always report how it went and ask a person for help, and is never handed SendRoutineMessage it did not declare (INV-2974)", () => {
  const scope = routineToolScope(["read_file"]);
  assert.ok(scope.includes("ReportRoutineOutcome"), "its outcome, and needsHuman for help");
  assert.ok(scope.includes("Checkpoint"));
  assert.ok(!scope.includes("SendRoutineMessage"), "business sending only by its own declaration");
  assert.ok(!scope.includes("NothingToSay"), "silence only by its own declaration");
  assert.ok(routineToolScope(["read_file", "SendRoutineMessage"]).includes("SendRoutineMessage"));
  const prompt = triggerPrompt("X", "/p", "daily", "dingtalk:c", undefined, undefined, scope);
  assert.ok(!prompt.includes("SendRoutineMessage") && !prompt.includes("NothingToSay"));
  assert.match(prompt, /ReportRoutineOutcome/);
});

test("a run of a routine that declares allowed-tools is offered what it declared plus the host's own tools (INV-2974)", async () => {
  const registry = new AgentRegistry(join(tempDir("routine-scope-"), "agents"));
  const mia = registry.create({ name: "Mia" });
  let offered: readonly string[] | undefined;
  const host: RoutineRunHost = {
    registry,
    usage: { spentByTurns: () => 0 },
    bus: { workAttention: undefined, pauseOf: () => undefined, dropAdmissionsWhere: () => 0, isActive: () => false, heard: undefined } as never,
    prompt: async (_agent, _text, options) => { offered = options.toolScope; },
    settleIn: async () => {},
  };
  await runRoutine(host, { agent: mia.id, prompt: "[scheduled] brief", slug: "morning-brief", deliver: "dingtalk:c", toolScope: ["WebSearch", "read_file", "NothingToSay"] });
  assert.deepEqual([...(offered ?? [])].sort(), ["Checkpoint", "NothingToSay", "ReportRoutineOutcome", "WebSearch", "read_file"]);
});

test("a schedule does not prescribe a sender, infer a transport or override a withheld tool", async () => {
  const { applyRoutineOutboundRoster } = await import("./routine-outbound.ts");
  for (const scope of [undefined, ["bash"], ["read_file"], ["SendRoutineMessage", "bash"]]) {
    const prompt = triggerPrompt("Daily", "/p", "daily", undefined, undefined, undefined, scope);
    assert.doesNotMatch(prompt, /SendRoutineMessage|never raw shell|no way to send/);
    assert.match(prompt, /Keep its sender and destination/);
  }
  assert.deepEqual(applyRoutineOutboundRoster({ resident: [], deferred: [] }, true), { resident: [], deferred: [] });
});

test("a person's question in a routine thread gets no run-only tools", async () => {
  const { Orchestrator } = await import("./orchestrator.ts");
  const { fakeModel } = await import("./testing/fake-model.ts");
  const root = tempDir("routine-person-");
  const previousHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const agent = registry.create({ name: "Mia" });
    const capture: import("./testing/fake-model.ts").ModelCapture = { params: [] };
    const orch = new Orchestrator({
      registry, useBox: false, inbox: null, mcp: null, hooks: null, extensions: null, pendingWork: null,
      client: fakeModel(() => ({
        id: "r", type: "message", role: "assistant", model: "test",
        content: [{ type: "text", text: "No active run." }], stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 4 },
      } as never), { capture }),
    });
    await orch.prompt(agent.id, "What happened?", { userId: "owner" }, fixturePrompt({ userId: "owner" }, { conversation: "routine/watch" }));
    const names = capture.params[0]?.tools?.flatMap(t => "name" in t ? [t.name] : []);
    assert.ok(names?.length);
    assert.ok(!names.includes("ReportRoutineOutcome"));
    assert.ok(!names.includes("SendRoutineMessage"));
  } finally {
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previousHome;
  }
});

test("a report owed to the owner separates earlier gaps from current delivery obligations", () => {
  const main = triggerPrompt("Inventory", "/inventory", "daily", "main", undefined, "always");
  assert.match(main, /earlier gap alone does not block/);
  assert.match(main, /unconfirmed delivery owed by this run blocked/);
  for (const destination of [undefined, "group"]) {
    const other = triggerPrompt("Inventory", "/inventory", "daily", destination, undefined, "always");
    assert.doesNotMatch(other, /earlier gap alone/);
    assert.match(other, /unverified delivery owed by this run as blocked/);
  }
});

test("all routine triggers work without instructing a file read outside the tool scope", () => {
  const path = "/skills/example/SKILL.md";
  const prompts = (scope: string[]) => [
    triggerPrompt("Example", path, "daily", undefined, undefined, undefined, scope),
    listenerPrompt("Example", path, { sender: "Ada", chatKey: "room", text: "hello" }, scope),
    webhookPrompt({ skillName: "Example", path, body: "{}", offered: scope }),
  ];
  for (const text of prompts(["ReadHistory"])) {
    assert.ok(!text.includes(path));
    assert.match(text, /routine instructions supplied/);
  }
  for (const text of prompts(["read_file"])) assert.ok(text.includes(path));
});

test("only the current visible routine supplies instructions, without exposing its body in the index", async () => {
  const { skillFrom, parseSkillFile, visibleTo, routineInstructions, renderSkills } = await import("./skills.ts");
  function installed(body: string) {
    const parsed = skillFrom("weekday", parseSkillFile(`---
description: Process incoming samples
scope: agent
owner: Ada
schedule: "@daily"
---
${body}`));
    assert.ok("skill" in parsed);
    return parsed.skill;
  }
  const original = installed("First version");
  const current = installed("Review the updated sample.");
  for (const skill of [original, current]) {
    assert.doesNotMatch(JSON.stringify(skill) + renderSkills([skill]), /First version|updated sample/);
    assert.match(routineInstructions(visibleTo([skill], "Bo"), "weekday"), /missing instructions/);
    assert.match(routineInstructions([skill], "another"), /missing instructions/);
  }
  assert.match(routineInstructions(visibleTo([current], "Ada"), "weekday"), /updated sample/);
});
