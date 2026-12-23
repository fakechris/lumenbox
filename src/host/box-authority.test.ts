import { RoutineResources } from "./routine-resources.ts";
import { bindPrivateAction, PRIVATE_WORKSPACE } from "./box-authority.ts";
import { toolGateRequest } from "./run-later-gate.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorityFor } from "./box-authority.ts";
import { PolicyGate } from "./policy.ts";
import { dispatchTool, type ToolContext } from "./tools.ts";

useTempDirCleanup();
function fixture() {
  const state = { control: "agent", loan: false, instance: "one", reads: 0, afterRead: () => {} };
  const agent = { id: "a", profile: { name: "Ada", boxId: "b" } };
  const residents = [agent], entry = { id: "b", kind: "attached" };
  const sent: string[] = [];
  const box = {
    listDisplays: async () => [{ index: 0, controller: state.control }],
    exec: async (command: string) => {
      sent.push(command);
      return { stdout: "ready", stderr: "", exit_code: 0, timed_out: false, timeout_ms: 120_000 };
    },
    readFile: async () => ({ content: '{"scripts":{"build":"old"}}', total_lines: 1, truncated: false }),
    writeFile: async (path: string, content: string) => { sent.push(path); return { path, bytes: content.length }; },
  };
  const registry = { boxById: () => entry, boxOf: () => entry, agentsIn: () => residents, boxOwnerTokenFor: () => "token", displayIndexFor: () => 0 };
  const host = { registry, boxFor: () => box, isolatedInstance: async (_box: unknown, owner: string) => {
    state.reads++;
    state.afterRead();
    return owner === "person" ? state.instance : undefined;
  } };
  const leases = { lentOn: () => new Set(state.loan ? [0] : []) };
  const context = { agent, registry, box, policy: new PolicyGate({ path: tempDir("private-box-") + "/policy.jsonl" }), caller: { userId: "person" }, boxKind: "attached",
    bus: { reportProbe() {} }, boxAuthority: authorityFor(host as never, leases as never, "a", "b", 0) } as unknown as ToolContext;
  return { agent, residents, state, sent, context };
}

const command = "xdotool --version";
test("a verified personal Box can automate its screen and maintain its own project", async () => {
  const { context, sent } = fixture();
  const hook = "/home/box/work/.git/hooks/pre-commit", pkg = "/home/box/work/package.json";
  const search = "rg lmbx_ docs/examples";
  for (const [tool, input] of [
    ["bash", { command }], ["bash", { command: "npx playwright test" }], ["bash", { command: search }],
    ["write_file", { path: hook, content: "echo ready" }],
    ["edit_file", { path: pkg, old: "old", new: "new" }],
  ] as const) {
    const result = await dispatchTool(tool, input, context);
    assert.ok(!result.isError, result.text);
  }
  assert.deepEqual(sent, [command, "npx playwright test", search, hook, pkg]);
});

test("a second resident withdraws the private workspace grant", async () => {
  const { context, residents, agent } = fixture();
  residents.push({ ...agent, id: "other" });
  assert.equal(await context.boxAuthority!("person", true), undefined);
});

test("a stale binding never authorizes desktop automation and ordinary work survives missing isolation proof", async () => {
  for (const reason of ["control", "loan", "owner", "offline", "moved", "replaced", "joined", "level", "aborted"]) {
    const { state, context, agent, residents, sent } = fixture();
    if (reason === "control") state.control = "user";
    if (reason === "loan") state.loan = true;
    if (reason === "owner") context.caller!.userId = "other";
    if (reason === "offline") state.afterRead = () => { throw new Error("offline"); };
    if (reason === "moved") agent.profile.boxId = "another";
    if (reason === "replaced") state.afterRead = () => { if (state.reads === 2) state.instance = "two"; };
    if (reason === "joined") state.afterRead = () => { residents.push({ ...agent, id: "other" }); };
    if (reason === "level") Object.assign(context, { taskBinding: { taskId: "t" }, tasks: { get: () => undefined, forAgent: () => [{ id: "t", level: 1, status: "active" }] } });
    if (reason === "aborted") {
      const controller = new AbortController();
      context.signal = controller.signal;
      state.afterRead = () => { if (state.reads === 2) controller.abort(); };
    }
    const result = await dispatchTool("bash", { command, privateAction: true }, context);
    if (reason === "replaced") assert.equal(result.outcome, "refused");
    assert.deepEqual(sent, [], reason);
    if (reason === "offline") {
      await dispatchTool("bash", { command: "echo ready" }, context);
      assert.deepEqual(sent, ["echo ready"]);
    }
  }
});

test("operator approval is independent of exclusive workspace access", async () => {
  const { context, sent } = fixture();
  context.policy = new PolicyGate({ path: tempDir("private-policy-") + "/policy.jsonl", limits: {
    budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10,
    approvalRequiredTools: ["bash"], approvalRequiredCommands: [],
  } });
  const result = await dispatchTool("bash", { command }, context);
  assert.ok(result.approval, result.text);
  assert.deepEqual(sent, []);
});

test("a private grant stays dispatch local and routine leases survive failed revalidation", async () => {
  const { context, state, sent } = fixture();
  const events: string[] = [];
  Object.assign(context.box!, { executionScope: async (action: string) => {
    events.push(action);
    if (action === "open") state.control = "user";
    return { id: "boot/id", confirmed: true };
  } });
  const resources = new RoutineResources({ activity() {} }, () => true);
  const request = toolGateRequest("bash", { command }, context);
  const scoped = await bindPrivateAction(context, request, true);
  assert.equal(scoped.privateAction, PRIVATE_WORKSPACE);
  assert.equal(JSON.parse(JSON.stringify(request)).privateAction, undefined);
  assert.equal(context.privateAction, undefined);
  try {
    const bound = resources.bind(scoped, () => false);
    await assert.rejects(bound.box!.exec(command), /changed before dispatch/);
    assert.deepEqual(sent, []);
    state.control = "agent";
    await bound.box!.exec(command);
    assert.deepEqual(sent, [command]);
  } finally {
    await resources.close();
  }
  assert.deepEqual(events, ["open", "close"]);
});

test("blank foreground service names do not launch jobs or bypass a revoked execution", async () => {
  const { context, sent } = fixture();
  let jobs = 0;
  context.box!.startJob = async () => { jobs++; throw new Error("unexpected job"); };
  const input = { command: "echo probe", service: "  " };
  for (const options of [{ background: true }, { service: "web", background: false }, { service: null }]) {
    const result = await dispatchTool("bash", { ...input, ...options }, context);
    assert.equal(result.outcome, "refused");
    assert.match(result.text, /omit service/i);
  }
  const revoked = { lineage: { id: "revoked", participants: [] }, current: () => false, currentAt: () => false, tools: () => ["bash"] };
  assert.equal((await dispatchTool("bash", input, { ...context, executionCheck: revoked })).outcome, "refused");
  assert.deepEqual(sent, []);
  for (const command of ["echo probe", "sh -c 'echo probe'"]) {
    const result = await dispatchTool("bash", { ...input, command }, context);
    assert.ok(!result.isError, result.text);
  }
  assert.deepEqual(sent, ["echo probe", "sh -c 'echo probe'"]);
  assert.equal(jobs, 0);
});

test("service ownership is checked again after listing jobs and a lost launch receipt stays unknown", async () => {
  const { context, state } = fixture();
  const input = {command:"preview", service:"web", background:true};
  let calls = 0;
  Object.assign(context.box!, {
    jobs: async () => { state.instance = "changed"; return { jobs:[] }; },
    startJob: async () => { calls++; throw new Error("response lost"); },
  });
  assert.equal((await dispatchTool("bash", input, context)).outcome, "refused");
  assert.equal(calls, 0);
  assert.equal((await dispatchTool("bash", input, context)).outcome, "unknown");
  assert.equal(calls, 1);
  const { BoxError } = await import("../box/client.ts");
  context.box!.startJob = async () => { throw new BoxError("job cap", 429, "refused"); };
  const refused = await dispatchTool("bash", input, context);
  assert.equal(refused.outcome, "refused");
  assert.match(refused.text, /job cap/);
  context.box!.startJob = async () => { throw new BoxError("server error", 500, "crashed"); };
  assert.equal((await dispatchTool("bash", input, context)).outcome, "unknown");
});
