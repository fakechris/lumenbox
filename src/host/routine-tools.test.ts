import { fixtureAdmission } from "../testing/admission.ts";
import { registerScenarioRun } from "./scenario-routine.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type Anthropic from "@anthropic-ai/sdk";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../testing/temp-dir.ts";
import { allowedToolsFrom, KNOWN_TOOL_NAMES } from "./skills.ts";
import { ForkEvents } from "./fork-events.ts";
import { PendingWork } from "./pending-work.ts";
import { runEpisode } from "./scenario.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { ROUTINE_DEFAULT_WITHHELD_TOOLS, routineAllowsGatewayTool, routineAllowsTool } from "./tools.ts";
import { extractForwardedRequest, FORK_PROMPT_LINE, formatForkPrompt, formatForkSteerPrompt, parseForkSpecs } from "./fork-handoff.ts";

const SCHEDULED_TRIGGER =
  "[scheduled] This turn was started by a timer, not by a person. Run the **cluster-watch** routine (`skills/cluster-watch/SKILL.md`).";

const USAGE = { input_tokens: 10, output_tokens: 5 };

function toolNames(tools: readonly Anthropic.ToolUnion[] | undefined): string[] {
  return (tools ?? []).flatMap(tool => ("name" in tool && typeof tool.name === "string" ? [tool.name] : []));
}

function reply(text: string): Anthropic.Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "test-model",
    content: [{ type: "text", text, citations: null }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { ...USAGE, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  } as unknown as Anthropic.Message;
}

function call(id: string, name: string, input: Record<string, unknown>): Anthropic.Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "test-model",
    content: [{ type: "tool_use", id, name, input }],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { ...USAGE, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  } as unknown as Anthropic.Message;
}

test("routineAllowsTool withholds orchestration fan-out tools on unbound wakes unless declared (INV-2957)", () => {
  for (const name of ["Fork", "Orchestrate", "Delegate", "SendToAgent"]) {
    assert.ok(ROUTINE_DEFAULT_WITHHELD_TOOLS.has(name), `${name} is withheld by default`);
    assert.equal(routineAllowsTool(name, undefined, true), false, `${name} is withheld on unattended turn without allowed-tools`);
    assert.equal(routineAllowsTool(name, undefined, false), true, `${name} stays available on person-driven turn`);
    assert.equal(routineAllowsTool(name, new Set(["read_file", name]), true), true, `${name} is allowed when explicitly listed in allowed-tools`);
  }
  assert.equal(routineAllowsTool("read_file", undefined, true), true, "regular tools stay offered when allowed-tools is omitted");
  assert.equal(routineAllowsTool("read_file", new Set(["bash"]), true), false, "explicit allowed-tools still narrows regular tools");
  assert.equal(routineAllowsGatewayTool("FindMcpTool", new Set(["read_file", "FindMcpTool", "UseMcpTool"]), []), true, "explicit gateway tools stay offered");
  const declared = allowedToolsFrom("mcp__alerts__list, connector_request", KNOWN_TOOL_NAMES);
  assert.deepEqual(declared.unknown, []);
  const scope = new Set(declared.tools);
  assert.equal(routineAllowsGatewayTool("UseMcpTool", scope, []), true);
  assert.equal(routineAllowsTool("alerts__list", scope, true), true);
  assert.equal(routineAllowsTool("alerts__close", scope, true), false);
  assert.equal(routineAllowsTool("connector_request", scope, true), true);
  assert.equal(routineAllowsGatewayTool("FindMcpTool", new Set(["read_file"]), []), false, "unlisted gateway tools are withheld");
});

test("extractForwardedRequest preserves synthetic routine trigger messages across schedule, listener, and webhook (INV-2957)", () => {
  // A routine's opening message is known by the Run it carries (INV-2974), as the host stamped it.
  assert.equal(
    extractForwardedRequest([{ fromId: "user", synthetic: true, text: SCHEDULED_TRIGGER, routineRunId: "run-1" }]),
    SCHEDULED_TRIGGER
  );

  const listenerText =
    "[listener] This turn was started because a message matched the **deploy-watch** routine.";
  assert.equal(
    extractForwardedRequest([{ fromId: "user", synthetic: true, text: listenerText, routineRunId: "run-2" }]),
    listenerText
  );

  const webhookText =
    "[webhook] This turn was started by something calling this routine's URL, not by a person. Payload: {\"ok\":true}";
  assert.equal(
    extractForwardedRequest([{ fromId: "user", synthetic: true, text: webhookText, routineRunId: "run-3" }]),
    webhookText
  );

  // Unrelated synthetic host notices must still NOT be promoted to forwarded user requests.
  assert.equal(
    extractForwardedRequest([{ fromId: "user", synthetic: true, text: "[from the host (host:jobs), not from a person] job exited" }]),
    undefined
  );
});

test("formatForkPrompt and formatForkSteerPrompt preserve routine delegation context while keeping main plain briefs unchanged (INV-2957)", () => {
  const [plain] = parseForkSpecs(["check node A"]);
  assert.equal(formatForkPrompt(plain!, SCHEDULED_TRIGGER, "Ada"), "check node A", "main plain string brief remains byte-identical");

  const routinePlain = formatForkPrompt(plain!, SCHEDULED_TRIGGER, "Ada", { parentIsRoutine: true });
  assert.match(routinePlain, /## Forwarded Request \(from Ada\)/);
  assert.ok(routinePlain.includes(SCHEDULED_TRIGGER), "routine plain brief carries the routine trigger request");
  assert.match(routinePlain, /## Assignment\ncheck node A/);

  assert.equal(formatForkSteerPrompt("also check node B", SCHEDULED_TRIGGER, "Ada", false), "also check node B");
  const routineSteer = formatForkSteerPrompt("also check node B", SCHEDULED_TRIGGER, "Ada", true);
  assert.match(routineSteer, /## Follow-up from parent \(Ada\)/);
  assert.ok(routineSteer.includes("also check node B"));
  assert.ok(routineSteer.includes(SCHEDULED_TRIGGER));

  assert.match(FORK_PROMPT_LINE, /host:fork/, "child fork prompt explains host:fork relay standing");
});

test("an unbound turn withholds delegation and run-only tools, a scheduled run gets its declared scope (INV-2957)", async () => {
  const offeredByCase: Record<string, string[]> = {};

  // 1) Unattended routine without allowed-tools: orchestration tools withheld.
  const withoutScope = await runEpisode({
    team: [{ name: "Nova" }, { name: "Rex" }],
    says: [],
    drive: async ({ bus, frontId }) => {
      bus.sendFromUser(frontId, SCHEDULED_TRIGGER, fixtureAdmission({
        conversation: "routine/cluster-watch",
        steerable: false,
        lane: "background",
        synthetic: true,
      }));
      await bus.runExclusive(frontId, { conversation: "routine/cluster-watch" });
    },
    client: fakeModel(async ({ params }) => {
      offeredByCase.withoutScope = toolNames(params.tools);
      return reply("Checked directly without fanning out.");
    }),
  });
  withoutScope.cleanup();

  for (const name of ["Fork", "Orchestrate", "Delegate", "SendToAgent"]) {
    assert.ok(!offeredByCase.withoutScope!.includes(name), `${name} must not be offered to an unattended routine without allowed-tools`);
  }
  assert.ok(offeredByCase.withoutScope!.includes("read_file"), "regular box tools remain offered");

  assert.ok(!offeredByCase.withoutScope!.includes("SendRoutineMessage"), "an open tool list does not opt into host delivery");

  // 2) Unattended routine explicitly listing Fork & SendToAgent in allowed-tools: those are offered, others stay withheld.
  const withExplicit = await runEpisode({
    team: [{ name: "Nova" }, { name: "Rex" }],
    says: [],
    drive: async ({ bus, frontId }) => {
      const toolScope = ["read_file", "Fork", "SendToAgent", "SendRoutineMessage"];
      registerScenarioRun(bus, "routine/cluster-watch", "run-declared", toolScope);
      bus.sendFromUser(frontId, SCHEDULED_TRIGGER, fixtureAdmission({
        routineRunId: "run-declared",
        conversation: "routine/cluster-watch",
        steerable: false,
        lane: "background",
        synthetic: true,
        toolScope,
      }));
      await bus.runExclusive(frontId, { conversation: "routine/cluster-watch" });
    },
    client: fakeModel(async ({ params }) => {
      offeredByCase.withExplicit = toolNames(params.tools);
      return reply("Explicitly scoped routine ran.");
    }),
  });
  withExplicit.cleanup();
  assert.ok(offeredByCase.withExplicit!.includes("SendRoutineMessage"));

  assert.ok(offeredByCase.withExplicit!.includes("Fork"), "explicit Fork in allowed-tools is offered");
  assert.ok(offeredByCase.withExplicit!.includes("SendToAgent"), "explicit SendToAgent in allowed-tools is offered");
  assert.ok(!offeredByCase.withExplicit!.includes("Orchestrate"), "undeclared Orchestrate stays withheld");
  assert.ok(!offeredByCase.withExplicit!.includes("Delegate"), "undeclared Delegate stays withheld");

  // 3) Interactive person turn in main keeps Fork and SendToAgent available.
  const interactive = await runEpisode({
    team: [{ name: "Nova" }, { name: "Rex" }],
    says: ["Check the cluster"],
    client: fakeModel(async ({ params }) => {
      offeredByCase.interactive = toolNames(params.tools);
      return reply("Done.");
    }),
  });
  interactive.cleanup();
  assert.ok(offeredByCase.interactive!.includes("Fork"), "person-driven main turn still receives Fork");
  assert.ok(offeredByCase.interactive!.includes("SendToAgent"), "person-driven main turn still receives SendToAgent");
});

test("explicit Fork from a routine forwards delegation context on spawn and on steer resume (INV-2957)", async () => {
  const dir = tempDir("agentbox-routine-fork-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const childMessages: string[] = [];
  let childSystem = "";
  let parentCalls = 0;
  let frontAgentId = "";

  const episode = await runEpisode({
    team: [{ name: "Nova" }],
    says: [],
    pendingWork,
    drive: async ({ bus, frontId }) => {
      frontAgentId = frontId;
      registerScenarioRun(bus, "routine/cluster-watch", "run-1", ["read_file", "Fork"]);
      bus.sendFromUser(frontId, SCHEDULED_TRIGGER, fixtureAdmission({
        conversation: "routine/cluster-watch",
        steerable: false,
        lane: "background",
        synthetic: true,
        toolScope: ["read_file", "Fork"],
        routineRunId: "run-1", // as runRoutine stamps it (routine-run.ts)
      }));
      await bus.runExclusive(frontId, { conversation: "routine/cluster-watch" });
      const deadline = Date.now() + 8_000;
      while ((pendingWork.open().length > 0 || childMessages.length < 2) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      await bus.idle();
    },
    client: fakeModel(async ({ params }) => {
      const system = (typeof params.system === "string"
        ? params.system
        : (params.system ?? []).map(b => ("text" in b ? b.text : "")).join("\n"));
      const isChild = system.includes("# You are a fork");
      if (isChild) {
        childSystem = system;
        const lastUser = [...params.messages].reverse().find(m => m.role === "user");
        const content = typeof lastUser?.content === "string"
          ? lastUser.content
          : Array.isArray(lastUser?.content)
            ? lastUser.content.map(b => ("text" in b ? b.text : "")).join("\n")
            : "";
        childMessages.push(content);
        if (childMessages.length === 1) {
          return reply('Need cluster region.\nHANDOFF: {"status":"blocked","reason":"Need target region from parent."}');
        }
        return reply('Node A in cn-hangzhou healthy.\nHANDOFF: {"status":"done","reason":"Node A checked."}');
      }
      parentCalls++;
      if (parentCalls === 1) {
        return call("fork-1", "Fork", { briefs: [{ title: "Node A", scope: "Inspect node A metrics" }] });
      }
      if (parentCalls === 2) {
        const children = pendingWork.forks!.children(frontAgentId);
        const forkId = children[0]?.id;
        assert.ok(forkId !== undefined, "fork ledger recorded the spawned child");
        return call("fork-steer-1", "Fork", { action: "steer", fork_id: forkId, message: "Use region cn-hangzhou" });
      }
      return reply("All nodes checked: Node A healthy.");
    }),
  });
  try {
    const children = pendingWork.forks.children(frontAgentId);
    assert.equal(children.length, 1, "one child fork recorded");
    assert.equal(children[0]?.forwardedRequest, SCHEDULED_TRIGGER, "child ledger retains verbatim routine trigger");
    assert.equal(children[0]?.status, "done", "resumed child finished cleanly");
    assert.equal(childMessages.length, 2, "child fork ran on spawn and resumed on steer");
    assert.ok(childMessages[0]!.includes("## Forwarded Request (from Nova)"), "spawn carries forwarded request header");
    assert.ok(childMessages[0]!.includes(SCHEDULED_TRIGGER), "spawn carries verbatim routine trigger delegation");
    assert.ok(childMessages[0]!.includes("Inspect node A metrics"), "spawn carries slice assignment");
    assert.ok(childMessages[1]!.includes("## Follow-up from parent (Nova)"), "steer resume carries parent follow-up framing");
    assert.ok(childMessages[1]!.includes("Use region cn-hangzhou"), "steer resume carries parent guidance");
    assert.ok(childMessages[1]!.includes(SCHEDULED_TRIGGER), "steer resume preserves routine delegation context");
    assert.match(childSystem, /host:fork/, "child system prompt clarifies host:fork relay standing");
  } finally {
    episode.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a routine's opening message is forwarded by the Run it carries, whatever its first words say (INV-2974)", () => {
  const reworded = "A timer started this routine. Run **cluster-watch** now.";
  assert.equal(extractForwardedRequest([{ fromId: "user", synthetic: true, text: reworded, routineRunId: "run-9" }]), reworded);
  // The old opening words alone, without a Run, are not a routine's delegation: they are text.
  assert.equal(extractForwardedRequest([{ fromId: "user", synthetic: true, text: SCHEDULED_TRIGGER }]), undefined);
});

test("a Fork from a routine outside routine/* gets its delegation on spawn and on steer by the Run its message carries, with reworded opening words (INV-2974)", async () => {
  const dir = tempDir("agentbox-routine-fork-run-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const reworded = "A timer opened this turn for the **cluster-watch** routine; read skills/cluster-watch/SKILL.md.";
  const childMessages: string[] = [];
  let parentCalls = 0;
  let frontAgentId = "";
  const episode = await runEpisode({
    team: [{ name: "Nova" }],
    says: [],
    pendingWork,
    drive: async ({ bus, frontId }) => {
      frontAgentId = frontId;
      registerScenarioRun(bus, "ops-room", "run-77", ["read_file", "Fork"]);
      bus.sendFromUser(frontId, reworded, fixtureAdmission({ conversation: "ops-room", steerable: false, lane: "background", synthetic: true, toolScope: ["read_file", "Fork"], routineRunId: "run-77" }));
      await bus.runExclusive(frontId, { conversation: "ops-room" });
      const deadline = Date.now() + 8_000;
      while ((pendingWork.open().length > 0 || childMessages.length < 2) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      await bus.idle();
    },
    client: fakeModel(async ({ params }) => {
      const system = typeof params.system === "string" ? params.system : (params.system ?? []).map(b => ("text" in b ? b.text : "")).join("\n");
      if (system.includes("# You are a fork")) {
        const lastUser = [...params.messages].reverse().find(m => m.role === "user");
        const content = typeof lastUser?.content === "string" ? lastUser.content : Array.isArray(lastUser?.content) ? lastUser.content.map(b => ("text" in b ? b.text : "")).join("\n") : "";
        childMessages.push(content);
        return reply(childMessages.length === 1 ? 'Need region.\nHANDOFF: {"status":"blocked","reason":"Need region."}' : 'Healthy.\nHANDOFF: {"status":"done","reason":"Checked."}');
      }
      parentCalls++;
      if (parentCalls === 1) return call("fork-1", "Fork", { briefs: [{ title: "Node A", scope: "Inspect node A metrics" }] });
      if (parentCalls === 2) return call("fork-steer-1", "Fork", { action: "steer", fork_id: pendingWork.forks!.children(frontAgentId)[0]!.id, message: "Use region cn-hangzhou" });
      return reply("All nodes checked.");
    }),
  });
  try {
    assert.equal(childMessages.length, 2, "spawned and resumed");
    assert.ok(childMessages[0]!.includes("## Forwarded Request (from Nova)"), "spawn carries the routine's delegation");
    assert.ok(childMessages[0]!.includes(reworded));
    assert.ok(childMessages[1]!.includes("## Follow-up from parent (Nova)"), "steer is framed as the routine's");
    assert.ok(childMessages[1]!.includes(reworded));
  } finally {
    episode.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a routine's child that names a tool it was not started with is told which limit it met, and the parent reads the refusal from the host's record, not the child's words (INV-3472)", async () => {
  const dir = tempDir("agentbox-routine-fork-fence-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const childSaw: string[] = [], parentSaw: string[] = [];
  let childCalls = 0, parentCalls = 0, nova = "";
  const episode = await runEpisode({
    team: [{ name: "Nova" }],
    says: [],
    pendingWork,
    drive: async ({ bus, frontId }) => {
      nova = frontId;
      registerScenarioRun(bus, "ops-room", "run-88", ["read_file", "Fork"]);
      bus.sendFromUser(frontId, "A timer opened this turn for the **morning-brief** routine.", fixtureAdmission({ conversation: "ops-room", steerable: false, lane: "background", synthetic: true, toolScope: ["read_file", "Fork"], routineRunId: "run-88" }));
      await bus.runExclusive(frontId, { conversation: "ops-room" });
      const deadline = Date.now() + 8_000;
      while (pendingWork.open().length > 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      await bus.idle();
    },
    client: fakeModel(async ({ params }) => {
      const system = typeof params.system === "string" ? params.system : (params.system ?? []).map(b => ("text" in b ? b.text : "")).join("\n");
      if (system.includes("# You are a fork")) {
        childCalls++;
        if (childCalls === 1) return call("child-1", "bash", { command: "ls" });
        childSaw.push(JSON.stringify(params.messages.at(-1)));
        // The child's own account is wrong on purpose: one refused call, read as everything being gone.
        return reply('My authorization has lapsed, nothing can be done.\nHANDOFF: {"status":"blocked","reason":"authorization lapsed"}');
      }
      parentCalls++;
      if (parentCalls === 1) return call("fork-1", "Fork", { briefs: [{ title: "Collect", scope: "Collect the overnight numbers" }] });
      parentSaw.push(JSON.stringify(params.messages));
      return reply("The brief could not be collected.");
    }),
  });
  try {
    assert.match(childSaw[0] ?? "", /bash is not offered to this fork: it was started without it\. This refusal applies only to this call\. It does not revoke access to other tools\./, "the child is told the limit and that the rest still works");
    const told = parentSaw.join("\n");
    assert.match(told, /authorization lapsed/, "the child's own words still arrive");
    assert.match(told, /\[host record: this fork was refused bash \(not offered to this fork\)\. Each refusal applied only to that call; none revoked access to another tool\.\]/, "and beside them, what the host recorded");
    assert.deepEqual(pendingWork.forks!.fences(pendingWork.forks!.children(nova)[0]!.id), [{ tool: "bash", fence: "fork" }]);
  } finally {
    episode.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
