/** The tool roster (INV-1341): what rides in the list, what waits in the catalog, and that nothing is lost on the way. */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PolicyGate } from "./policy.ts";
import { Claims } from "./claims.ts";
import { declaredTools } from "./side-effects.ts";
import { catalogHint, orderChatTools, describeDeferred, lookupPair, RESIDENT_TOOLS, splitRoster } from "./tool-roster.ts";
import { buildTools, dispatchTool, PERSON_FACING_TOOLS, SILENCE_TOOL } from "./tools.ts";
import { turnRoster } from "./turn-roster.ts";
import { resolveProvider } from "./provider.ts";
import { runEpisode, type EpisodeOptions } from "./scenario.ts";
import { tr } from "../i18n/messages.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const everything = buildTools(true, true, undefined, true, true, true, true, false, ["feishu", "dingtalk"]);

test("a member setting up a shared Skill can recover from searching for AskUser and hand off device sign-in", async () => {
  const prompt = tr("ui.next.orgSkills.setupDraft", "en", { slug: "org-skill-hello", version: "1" });
  const code = "HELLO-1234";
  const episode = await runEpisode({
    team: [{ name: "Member assistant" }], says: [prompt],
    shell: async () => ({ stdout: `Device sign-in: ${code}`, stderr: "", exit_code: 0, timed_out: false }),
    script: ({ messages, offered }) => {
      assert.ok(offered.includes("AskUser"), "the member's own chat offers AskUser directly");
      const last = JSON.stringify(messages.at(-1)) ?? "";
      if (last.includes("already in your tool list")) {
        return { call: "AskUser", input: { question: `Use ${code} to sign in privately. Have you authorized the device?`, options: ["I authorized it"], default: "Leave setup paused." } };
      }
      if (last.includes(code)) return { call: "FindMcpTool", input: { tool: "AskUser", server: "built-in" } };
      if (last.includes("tool_result")) return { say: "Could not find the sign-in handoff." };
      return { call: "bash", input: { command: "hello login" } };
    },
  });
  try {
    assert.equal(episode.score.questions, 1, JSON.stringify(episode.observations));
    assert.ok(episode.observations.some(item => item.name === "AskUser:delivered" && JSON.stringify(item.input).includes(code)));
  } finally { episode.cleanup(); }
});

test("with every flag on, the list a model sees is at most 30 definitions, and every built-in is either resident or deferred — none dropped", () => {
  // The two lists a turn can be given (turn.ts): one a person is waiting on is never offered silence; one nobody is waiting on
  // is, and there Tell — the other tool that decides what reaches a person — waits behind the pair (INV-1853).
  const waited = everything.filter(tool => tool.name !== "NothingToSay");
  for (const [turn, list, unwaited] of [["a person is waiting on", waited, false], ["nobody is waiting on", everything, true]] as const) {
    const { resident, deferred } = splitRoster(list, unwaited);
    const sent = [...resident, ...lookupPair(0, deferred)];
    assert.ok(sent.length <= 30, `${sent.length} tools sent on a turn ${turn}`);
    assert.equal(resident.some(tool => tool.name === "Tell"), !unwaited, `Tell is ${unwaited ? "behind the pair" : "in the list"} on a turn ${turn}`);
    assert.equal(resident.length + deferred.length, list.length);
    assert.deepEqual(new Set([...resident, ...deferred].map(tool => tool.name)), new Set(list.map(tool => tool.name)));
    for (const tool of deferred) assert.ok(declaredTools().includes(tool.name), `${tool.name} keeps its tier`);
    assert.ok(deferred.length > 0 && deferred.every(tool => !RESIDENT_TOOLS.has(tool.name) || (unwaited && tool.name === "Tell")));
  }
  const offered = new Set(everything.map(tool => tool.name));
  for (const name of RESIDENT_TOOLS) assert.ok(offered.has(name) || declaredTools().includes(name), `${name} is a real tool`);
});

test("crossing the direct-tool budget on a callback does not replace the catalog or retain a revoked tool", () => {
  const roster = (granted: typeof everything, personCanAnswer: boolean) => turnRoster(granted, {
    stable: true, tailRoster: true, personIsHere: true, personCanAnswer, canNotifyChat: false, silenceOffered: !personCanAnswer,
    outcome: false, outbound: false, directMcp: [], externalCount: 0, audit: false,
  });
  const boundary = [
    ...everything.filter(t => !PERSON_FACING_TOOLS.has(t.name) && t.name !== SILENCE_TOOL).slice(0, 27),
    ...everything.filter(t => ["AskUser", "HandOverDesktop", "ShowUI", "Tell", SILENCE_TOOL].includes(t.name)),
  ];
  for (const list of [boundary, everything]) {
    const notice = roster(list, false), user = roster(list, true);
    assert.deepEqual(notice.schemas, user.schemas);
    assert.ok(user.schemas.length <= 30);
    for (const turn of [notice, user]) {
      assert.ok(turn.schemas.some(t => t.name === "FindMcpTool"));
      assert.ok([...turn.tools, ...turn.deferred].some(t => t.name === "Tell"));
    }
    if (notice.tools.some(t => t.name === "Tell")) {
      assert.ok(notice.gateway.some(t => t.name === "Tell"));
      assert.ok(!notice.deferred.some(t => t.name === "Tell"));
      assert.doesNotMatch(notice.catalog!, /\bTell\b/);
    }
    assert.ok(![...notice.tools, ...notice.deferred].some(t => t.name === "AskUser"));
    assert.ok(user.tools.some(t => t.name === "AskUser"));
    const noTell = roster(list.filter(t => t.name !== "Tell"), false);
    assert.ok(!noTell.gateway.some(t => t.name === "Tell"));
    const revoked = roster(list.filter(t => t.name !== "AskUser"), true);
    assert.ok(![...revoked.schemas, ...revoked.deferred].some(t => t.name === "AskUser"));
  }
});

test("a list already within budget is sent whole: a narrowed verifier keeps its four tools and gets no pair", () => {
  const four = everything.filter(tool => ["ReadKept", "bash", "list_dir", "read_file"].includes(tool.name));
  const { resident, deferred } = splitRoster(four);
  assert.equal(resident.length, 4);
  assert.deepEqual(deferred, []);
  assert.deepEqual(lookupPair(0, deferred), []);
});

test("the resident set keeps what is used, what faces the person, and the credential door; the deferred set has the once-a-month names", () => {
  for (const name of ["bash", "read_file", "edit_file", "Fork", "AskUser", "NothingToSay", "RunOnHost", "browser_act", "FeishuWrite"]) assert.ok(RESIDENT_TOOLS.has(name), name);
  const deferred = splitRoster(everything).deferred.map(tool => tool.name);
  for (const name of ["PackTemplate", "CreateAgent", "UpdateAgent", "Forget", "NoteSiteLearning", "browser_upload", "ClaimWork", "ReadHistory"]) assert.ok(deferred.includes(name), name);
});

test("the pair is offered only when something is behind it, and says what: externals over budget, built-ins by name", () => {
  assert.deepEqual(lookupPair(0, []), []);
  const { deferred } = splitRoster(everything);
  const pair = lookupPair(0, deferred);
  assert.deepEqual(pair.map(tool => tool.name), ["FindMcpTool", "UseMcpTool"]);
  assert.match(pair[0]!.description ?? "", /less-used built-in tools \(.*PackTemplate.*\) are behind this pair/);
  assert.doesNotMatch(pair[0]!.description ?? "", /external services are available/);
  assert.match(lookupPair(40, [])[0]!.description ?? "", /^40 tools from connected external services/);
});

test("the deferred catalog reads like the external one: a heading with a count, one line per tool, the full schema for one named tool, nothing for a server that is not built-in", () => {
  const { deferred } = splitRoster(everything);
  const all = describeDeferred(deferred)!;
  assert.match(all, /^## built-in \(\d+\)\n- /);
  assert.ok(all.split("\n").length === deferred.length + 1);
  assert.match(describeDeferred(deferred, { pattern: "template" })!, /PackTemplate/);
  assert.doesNotMatch(describeDeferred(deferred, { pattern: "template" })!, /\bForget\b/);
  assert.equal(describeDeferred(deferred, { server: "fixture" }), undefined);
  assert.match(describeDeferred(deferred, { server: "built-in" })!, /^## built-in/);
  const one = describeDeferred(deferred, { tool: "PackTemplate" })!;
  assert.match(one, /^PackTemplate\n/);
  assert.match(one, /input schema:\n\{/);
  assert.match(one, /Call it with UseMcpTool/);
  assert.equal(describeDeferred(deferred, { tool: "bash" }), undefined, "a resident tool is not in the catalog");
  assert.equal(describeDeferred([], {}), undefined);
});

test("a deferred built-in called through UseMcpTool is gated and dispatched as itself: the policy sees the inner name, and a rule on it is not escaped by the wrapper", async () => {
  const checked: string[] = [];
  const { deferred } = splitRoster(everything);
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } },
    registry: {} as never,
    bus: {} as never,
    box: undefined,
    deferredTools: deferred,
    policy: { check: (request: { tool: string }) => { checked.push(request.tool); return request.tool === "PackTemplate" ? { allow: false, reason: "PackTemplate is refused by rule" } : { allow: true }; } },
  } as unknown as Parameters<typeof dispatchTool>[2];
  const refused = await dispatchTool("UseMcpTool", { tool: "PackTemplate", arguments: {} }, context);
  assert.equal(refused.isError, true);
  assert.match(refused.text, /PackTemplate is refused by rule/);
  assert.deepEqual(checked, ["PackTemplate"], "the target is gated exactly once");
  const found = await dispatchTool("FindMcpTool", { tool: "PackTemplate" }, context);
  assert.match(found.text, /^PackTemplate\n/, "found without any external service connected");
  assert.deepEqual(checked, ["PackTemplate", "FindMcpTool"], "discovery checks its own observe tier, not the target action");
  assert.match(found.text, /start by preparing a private preview without a separate\s+confirmation/);
  assert.ok(found.text.includes("skill-drafts/<slug>.json"), "discovery has the recipe without the optional skill installed");
  assert.match(found.text, /Only the author submits the preview, and only an admin decides publication/);
  const missing = await dispatchTool("UseMcpTool", { tool: "bash" }, context);
  assert.equal(missing.isError, true, "a resident tool is not reachable through the pair; it is in the list");
});

test("searching for bash lists background job tools; looking up bash by name gives a direct-call hint", async () => {
  const { resident, deferred } = splitRoster(everything);
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } },
    registry: {} as never,
    bus: {} as never,
    box: undefined,
    offeredTools: resident,
    deferredTools: deferred,
  } as unknown as Parameters<typeof dispatchTool>[2];
  const matches = await dispatchTool("FindMcpTool", { pattern: "bash", server: "built-in" }, context);
  assert.match(matches.text, /^- Jobs:/m);
  const exact = await dispatchTool("FindMcpTool", { tool: "bash", server: "built-in" }, context);
  assert.match(exact.text, /^bash is already in your tool list/);
});

test("UseMcpTool keeps task autonomy on the target: L4 coordination and L2 observation need no approval; external calls still ask (INV-1992)", async t => {
  const dir = tempDir("deferred-policy-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const gate = new PolicyGate({ path: join(dir, "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [] } });
  let level: 2 | 4 = 4;
  let externalCalls = 0;
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } },
    registry: { teammates: () => [], list: () => [] }, bus: {}, box: undefined,
    deferredTools: everything.filter(tool => ["ClaimWork", "Fork", "Teammates"].includes(tool.name)),
    claims: new Claims(null), policy: gate,
    taskBinding: { taskId: "t1" }, tasks: { get: () => ({ id: "t1", status: "doing", level }), forAgent: () => [{ id: "t1", status: "doing", level }] },
    mcp: { owns: (name: string) => name === "server__tool", callDetailed: async () => { externalCalls++; return { text: "sent" }; } },
  } as unknown as Parameters<typeof dispatchTool>[2];
  const call = (tool: string, args = {}) => dispatchTool("UseMcpTool", { tool, arguments: args }, context);
  assert.match((await call("ClaimWork", { work: "Fix the parser" })).text, /Claimed/);
  assert.match((await call("Fork")).text, /at least one brief/, "the call reaches Fork's own input validation");
  assert.equal((await call("Teammates")).isError, undefined);
  assert.equal(gate.pending().length, 0);
  level = 2;
  assert.equal((await call("Teammates")).isError, undefined);
  assert.equal(gate.pending().length, 0);
  level = 4;
  const args = { command: "send", recipient: "Ada", why: "first payload" };
  const external = await call("server__tool", args);
  assert.ok(external.approval);
  assert.match(gate.pending()[0]!.description, /^Ada: server__tool /, "one decision on the actual service");
  assert.equal(externalCalls, 0);
  assert.equal(gate.pending().length, 1);
  assert.match(gate.pending()[0]!.description, /server__tool/);
  gate.grant(external.approval.id);
  for (const changed of [{ ...args, recipient: "Rex" }, { ...args, why: "different payload" }]) {
    const refused = await call("server__tool", changed);
    assert.ok(refused.approval, "the grant cannot authorize changed non-command arguments, including why");
    assert.notEqual(refused.approval.id, external.approval.id);
    assert.equal(externalCalls, 0);
  }
  assert.equal((await call("server__tool", args)).text, "sent");
  assert.equal(externalCalls, 1, "the full original arguments remain approved");
  assert.equal((await call("server__forged")).isError, true);
  assert.equal((await call("")).isError, true);
});

test("an offered lookup is usable without granting execution or parent reporting to the child", async () => {
  let active = true;
  const owner = { id: "run", state: "taken", toolScope: ["bash"] };
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } }, registry: {}, bus: {},
    routineParent: { agentId: "a1", conversation: "routine/demo", runId: "run" },
    routineOriginOf: () => owner, childTools: ["bash"], offeredTools: [{ name: "FindMcpTool" }], deferredTools: [],
    executionCheck: { current: () => active, tools: () => ["bash"] },
  } as unknown as Parameters<typeof dispatchTool>[2];
  const find = (tool: string) => dispatchTool("FindMcpTool", { tool }, context);
  assert.match((await find("ReportRoutineOutcome")).text, /parent records/);
  assert.match((await find("Checkpoint")).text, /No match/);
  assert.match((await dispatchTool("ReportRoutineOutcome", {}, context)).text, /parent records/);
  assert.match((await dispatchTool("write_file", {}, context)).text, /outside/);
  assert.match((await dispatchTool("UseMcpTool", { tool: "write_file" }, context)).text, /outside/);
  active = false;
  assert.match((await find("Checkpoint")).text, /no longer active/);
});

test("a changing discovery inventory can leave the lookup definition intact without obscuring the current names", () => {
  const { deferred } = splitRoster(everything);
  const tell = everything.find(t => t.name === "Tell")!;
  const first = lookupPair(0, deferred, false, true);
  assert.deepEqual(first, lookupPair(41, [...deferred, tell], false, true));
  assert.deepEqual(first, lookupPair(0, [], true, true));
  assert.deepEqual(lookupPair(0, [], false, true), []);
  assert.doesNotMatch(first[0]!.description!, /PackTemplate|\bTell\b/);
  assert.match(catalogHint(41, [...deferred, tell]), /41 tools.*PackTemplate.*\bTell\b/);
  assert.doesNotMatch(catalogHint(0, deferred), /\bTell\b/);
  assert.match(catalogHint(0, [], true), /connecting/);
});

test("reordering only permutes offered objects, including when external discovery finishes in a different order", () => {
  const make = (name: string) => ({ name, input_schema: { type: "object" as const } });
  const [a, z] = [make("one__a"), make("two__z")];
  const tools = [make("Tell"), make("bash"), make("read_file"), make("NothingToSay")];
  const scoped = [...tools, z, a];
  const after = orderChatTools(scoped, [z, a], PERSON_FACING_TOOLS, SILENCE_TOOL);
  assert.deepEqual(after, orderChatTools([...tools, a, z], [a, z], PERSON_FACING_TOOLS, SILENCE_TOOL));
  assert.deepEqual(after.map(t => t.name), ["bash", "read_file", a.name, z.name, "Tell", "NothingToSay"]);
  assert.equal(after.length, scoped.length);
  assert.ok(scoped.every(tool => after.includes(tool)));
  assert.equal(scoped[0]!.name, "Tell");
});

// Start the job while its request is live. A completed request cannot be reopened to manufacture a callback.
function workNotice(followUp: string) {
  let start: (() => void) | undefined;
  const drive: EpisodeOptions["drive"] = async ({ bus, frontId, say }) => {
    const attention = bus.workAttention!;
    start = () => attention.hold(attention.get(frontId, "main")!, "catalog-job");
    await say("Check the first item.");
    const work = attention.get(frontId, "main")!;
    assert.equal(work.wait, "dependency");
    attention.release(work, "catalog-job");
    assert.equal(bus.deliverSystem(frontId, "Work has finished.", "main", work).how, "queued");
    await bus.idle();
    await say(followUp);
  };
  return { drive, startJob() { start?.(); start = undefined; } };
}

test("a work notice preserves the common chat tools and moves the current catalog into the host context", async () => {
  const seen: { offered: string[]; catalog?: string }[] = [];
  const notice = workNotice("Check another item.");
  const episode = await runEpisode({
    team: [{ name: "Nova" }], says: [], provider: { ...resolveProvider("anthropic"), promptCaching: false },
    script: ({ offered, system }) => {
      notice.startJob();
      const catalog = system.split("\n").findLast(line => line.startsWith("FindMcpTool:"));
      seen.push({ offered, catalog });
      return { say: "Finished." };
    },
    drive: notice.drive,
  });
  try {
    assert.equal(seen.length, 3);
    const [first, notice, last] = seen;
    assert.deepEqual(first, last);
    assert.ok(first!.offered.includes("AskUser") && first!.offered.includes("Tell") && !first!.offered.includes(SILENCE_TOOL));
    assert.ok(!notice!.offered.includes("AskUser") && !notice!.offered.includes("Tell") && notice!.offered.includes(SILENCE_TOOL));
    assert.match(first!.catalog ?? "", /ReadHistory/);
    assert.doesNotMatch(first!.catalog!, /\bTell\b/);
    assert.match(notice!.catalog ?? "", /\bTell\b/);
    const count = first!.offered.indexOf("UseMcpTool") + 1;
    assert.ok(count > 1);
    assert.deepEqual(first!.offered.slice(0, count), notice!.offered.slice(0, count));
  } finally { episode.cleanup(); }
});

test("a cached GPT schema cannot ask a person during a callback or silence their follow-up", async () => {
  const turns: { offered: string[]; system: string; result: string; bytes: number }[] = [];
  const ask = { question: "Which version?", options: ["A", "B"], default: "A" };
  const notice = workNotice("Check another version.");
  const episode = await runEpisode({
    team: [{ name: "Nova" }], says: [], provider: { ...resolveProvider("openai"), model: "gpt-6.1-terra" },
    script: ({ offered, system, messages, toolSchemaBytes }) => {
      notice.startJob();
      turns.push({ offered, system, result: JSON.stringify(messages.at(-1)), bytes: toolSchemaBytes });
      switch (turns.length) {
        case 2: return { calls: [
          { call: "AskUser", input: ask },
          { call: "UseMcpTool", input: { tool: "AskUser", arguments: ask } },
        ] };
        case 4: return { call: SILENCE_TOOL, input: { reason: "No news" } };
        case 5: return { call: "AskUser", input: ask };
        default: return { say: "Finished." };
      }
    },
    drive: notice.drive,
  });
  try {
    assert.ok(turns[0]!.offered.includes("AskUser"));
    assert.ok(turns.every(t => t.bytes === turns[0]!.bytes));
    assert.match(turns[1]!.system, /Do not call these tools.*AskUser/);
    assert.match(turns[2]!.result, /not among the tools/);
    assert.match(turns[2]!.result, /unavailable/);
    assert.match(turns[3]!.system, /Do not call these tools.*NothingToSay/);
    assert.match(turns[4]!.result, /cannot end silently/);
    assert.equal(episode.score.questions, 1);
    assert.ok(episode.observations.some(item => item.name === "AskUser:delivered"));
  } finally { episode.cleanup(); }
});
