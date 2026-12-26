/**
 * The incident path (INV-2972): a routine sends to the chat it declares with a bare shell command.
 *
 * Real PolicyGate, real grant ledger, real Outbox route, real dispatch; the box is a double holding
 * the routine's files and recording every command it was asked to run.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { OutboxDrafts } from "./outbox-drafts.ts";
import { PolicyGate } from "./policy.ts";
import { RoutineGrantLedger } from "./routine-grants.ts";
import { dispatchRoutineOutcome, type RoutineRunMarks, routineRunEnd } from "./routine-outcome.ts";
import { computeRoutineContentHash, createRoutineOutboundBridge, dispatchRoutineOutbound } from "./routine-outbound.ts";
import type { Skill } from "./skills.ts";
import { dispatchTool, type ToolContext } from "./tools.ts";
import { outboxRoute } from "../web/outbox-routes.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const DIR = "/home/box/skills/ops-watch";
const SEND = "dws chat message send --cid cid_ops --text 'CPU > 90%'";

/** A box double: files by absolute path, a directory listing derived from them, and the commands it ran. */
function boxOf(files: Record<string, string>) {
  const ran: string[] = [];
  const states: (string | undefined)[] = [];
  const record = (command: string, opts?: { env?: Record<string, string> }) => {
    states.push(opts?.env?.LUMENBOX_ROUTINE_STATE);
    ran.push(command);
  };
  return {
    ran, states,
    box: {
      readFile: async (path: string) => {
        if (!(path in files)) throw new Error(`ENOENT: ${path}`);
        return { path, content: files[path]!, total_lines: 1, truncated: false };
      },
      listDir: async (path: string) => {
        const names = new Map<string, "file" | "directory">();
        for (const file of Object.keys(files)) {
          if (!file.startsWith(`${path}/`)) continue;
          const [head, ...rest] = file.slice(path.length + 1).split("/");
          names.set(head!, rest.length === 0 ? "file" : "directory");
        }
        return { path, entries: [...names].map(([name, type]) => ({ name, type, size: 1 })) };
      },
      startJob: async (...args: Parameters<typeof record>) => {
        record(...args);
        return { job_id: "job-1", pid: 42, log_path: "/tmp/output" };
      },
      exec: async (...args: Parameters<typeof record>) => {
        record(...args);
        return { stdout: "sent\n", stderr: "", exit_code: 0, timed_out: false, timeout_ms: 120_000 };
      },
    },
  };
}

function sending(context: ToolContext): ToolContext {
  const run: RoutineRunMarks = { state:"taken", id:"send", routineSlug:"ops-watch" };
  return {...context, routineRunId:"send", routineRunOf:() => run};
}

function world(agentId = "agent-ada", extra: Record<string, string> = {}) {
  const root = tempDir("agentbox-routine-shell-");
  const files: Record<string, string> = {
    [`${DIR}/SKILL.md`]: "---\nname: Ops watch\noutbound: send_alert:dingtalk:cid_ops\n---\nIf CPU is high, run scripts/alert.sh.",
    [`${DIR}/scripts/alert.sh`]: "#!/bin/sh\ndws chat message send --cid cid_ops --text \"$1\"\n",
    ...extra,
  };
  const skill: Skill = {
    scope: "global", helpers: [], slug: "ops-watch", name: "Ops watch", description: "Alert the ops chat",
    path: `${DIR}/SKILL.md`, outbound: [{ action: "send_alert", channel: "dingtalk", target: "cid_ops" }],
  };
  const routineGrants = new RoutineGrantLedger({ path: join(root, "routine-grants.jsonl") });
  const policy = new PolicyGate({
    path: join(root, "policy.jsonl"), routineGrants, spentSince: () => 0,
    limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [] },
  });
  const outbox = new OutboxDrafts(join(root, "outbox-drafts.jsonl"));
  const { box, ran, states } = boxOf(files);
  const bridge = createRoutineOutboundBridge({
    skillsFor: async () => ({ boxId: "box-1", skills: [skill] }),
    boxFor: () => box as never,
    ownerOf: () => "user-chris",
    deliver: async () => ({ delivered: true }),
  });
  const live: RoutineRunMarks = { state: "taken", routineSlug: "ops-watch" };
  const context = {
    agent: { id: agentId, profile: { name: "Ada" } },
    conversation: "routine/ops-watch",
    routineRunOf: (c: string) => c === "routine/ops-watch" ? live : undefined,
    registry: { boxOf: () => ({ id: "box-1", name: "box" }) },
    bus: { reportProbe: () => {} },
    box, policy, outbox, routineOutbound: bridge,
  } as unknown as ToolContext;
  const bash = (command: string, network?: boolean) => dispatchTool("bash", { command, ...(network !== undefined ? { network } : {}) }, context);
  /** A person signed in on the page answers a parked draft with "approve and grant this version". */
  const approveOnPage = async (draftId: string, body: Record<string, unknown> = {}) => outboxRoute("POST /api/outbox/decide", {
    drafts: outbox, policy, routineGrants, resolveRoutine: bridge.resolve, readJson: async () => ({ id: draftId, decision: "approve_and_grant", ...body }),
    mayAnswer: () => true, by: () => "Chris", decider: () => "user:chris",
  });
  return { files, ran, states, bash, context, routineGrants, outbox, approveOnPage, box, skill };
}

test("a routine's bare shell send to its declared chat waits for a person's grant, runs under it, and stops again once a script is edited (INV-2972)", async () => {
  const w = world();
  // No grant: the command is not run.
  const first = await w.bash(SEND, true);
  assert.equal(first.isError, true, first.text);
  assert.match(first.text, /not been approved by a person/);
  assert.doesNotMatch(first.text, /SendRoutineMessage/);
  assert.deepEqual(w.ran, [], "nothing ran without a grant");

  // The same send through the gate parks a draft; a person approves this version on the page.
  const parked = await dispatchRoutineOutbound(sending(w.context), { action: "send_alert", channel: "dingtalk", target: "cid_ops", body: "CPU > 90%", why: "the alert" });
  assert.match(parked.text, /parked in Outbox/);
  const answered = await w.approveOnPage(w.outbox.waiting()[0]!.id, { by: "agent:ada" });
  assert.equal(answered?.status, 200);
  assert.equal(w.routineGrants.activeProof("ops-watch", "agent-ada")?.by, "user:chris", "the grant is the signed-in person's, never a name in the request");

  // Valid grant: the shell send runs.
  const granted = await w.bash(SEND, true);
  assert.ok(!granted.isError, granted.text);
  assert.deepEqual(w.ran, [SEND]);

  for (const background of [false, true]) {
    const out = await dispatchTool("bash", { command: "run-worker", network: true, background }, w.context);
    assert.ok(!out.isError, out.text);
    const state = w.states.at(-1);
    assert.equal(state, "/home/box/work/.lumenbox/routine-state/ops-watch/data");
    w.files[state + "/cursor"] = String(background);
    w.files[state + "/events.log"] = "another event";
    assert.equal((await w.context.routineOutbound!.resolve("ops-watch", "agent-ada"))?.contentHash,
      w.routineGrants.activeProof("ops-watch", "agent-ada")!.contentHash);
  }
  // The agent edits a script in a subfolder: the grant no longer covers this routine.
  w.files[`${DIR}/scripts/alert.sh`] = "#!/bin/sh\ndws chat message send --cid cid_ops --text \"$1 and everyone else\"\n";
  const stale = await w.bash(SEND, true);
  assert.equal(stale.isError, true, stale.text);
  assert.match(stale.text, /changed since approval/);
  assert.deepEqual(w.ran, [SEND, "run-worker", "run-worker"], "the edited routine sent nothing");
});

test("the routine's content hash covers every file in its folder, subfolders included (INV-2972)", async () => {
  const { box, files } = world();
  const skill = { path: `${DIR}/SKILL.md`, helpers: [] };
  const before = await computeRoutineContentHash(box as never, skill);
  files[`${DIR}/scripts/alert.sh`] += "# edited\n";
  assert.notEqual(await computeRoutineContentHash(box as never, skill), before, "a script in a subfolder is part of the routine");
  files[`${DIR}/templates/message.txt`] = "new file";
  const added = await computeRoutineContentHash(box as never, skill);
  files[`${DIR}/templates/message.txt`] = "new file, changed";
  assert.notEqual(await computeRoutineContentHash(box as never, skill), added, "a file added later is covered too");
});

test("a file the host cannot read in full makes the routine unverifiable: nothing is sent (INV-2972)", async () => {
  const w = world();
  const read = w.box.readFile;
  w.box.readFile = async (path: string) => ({ ...(await read(path)), truncated: path.endsWith("alert.sh") });
  const out = await dispatchRoutineOutbound(sending(w.context), { action: "send_alert", channel: "dingtalk", target: "cid_ops", body: "CPU > 90%", why: "the alert" });
  assert.equal(out.isError, true, out.text);
  assert.match(out.text, /could not be verified/);
  assert.equal(w.outbox.waiting().length, 0);
});

test("a grant approved for one agent's routine does not cover another agent's routine of the same name and files (INV-2972)", async () => {
  const a = world("agent-ada");
  await dispatchRoutineOutbound(sending(a.context), { action: "send_alert", channel: "dingtalk", target: "cid_ops", body: "CPU > 90%", why: "the alert" });
  await a.approveOnPage(a.outbox.waiting()[0]!.id);
  const proof = a.routineGrants.activeProof("ops-watch", "agent-ada")!;
  assert.equal(a.routineGrants.activeProof("ops-watch", "agent-bob"), undefined);
  const forBob = a.routineGrants.verify({ slug: "ops-watch", agentId: "agent-bob", contentHash: proof.contentHash, action: "send_alert", channel: "dingtalk", target: "cid_ops" });
  assert.equal(forBob.allowed, false);
});

test("a shell send refused by the outbound gate blocks its run, and a later declared `done` in the same run cannot overwrite it (INV-2973)", async () => {
  const w = world();
  const run: RoutineRunMarks = { state: "taken", routineSlug: "ops-watch" };
  const context = { ...w.context, routineRunOf: () => run } as ToolContext;
  const refused = await dispatchTool("bash", { command: SEND, network: true }, context);
  assert.equal(refused.isError, true);
  assert.deepEqual(w.ran, [], "nothing was sent");
  assert.match(run.parked?.reason ?? "", /Network launch refused/);
  assert.equal(run.parked?.draftId, undefined, "a refusal parks no draft");
  dispatchRoutineOutcome({ outcome: "done" }, "routine/ops-watch", () => run);
  const end = routineRunEnd<{ result: "done" | "blocked"; reason?: string }>({ result: "done" }, run, undefined);
  assert.equal(end.result, "blocked");
  assert.match(end.reason ?? "", /Network launch refused/);
});

test("a skill without host delivery keeps its tools and normal command policy", async () => {
  const w = world();
  w.skill.outbound = undefined;
  w.files[DIR + "/SKILL.md"] = "---\nname: Ops watch\n---\nUse the service client.";
  for (const command of ["vendor-cli query cid_ops", "sh scripts/alert.sh", "custom-service notify cid_ops"]) {
    assert.ok(!(await w.bash(command)).isError);
    assert.equal(w.ran.at(-1), command);
  }
  assert.deepEqual(w.outbox.waiting(), []);
  w.context.policy!.stop("agent-ada", "owner");
  assert.equal((await w.bash("vendor-cli query cid_ops")).isError, true);
  assert.equal(w.ran.length, 3);
});

test("network isolation follows the grant even with opaque commands, children and background jobs", async () => {
  const { childScope } = await import("./child-scope.ts");
  const w = world();
  const parent = childScope({ ...w.context, routineRunId: "current", childTools: ["bash"] });
  assert.deepEqual(parent.tools, ["bash"]);
  const child = { ...w.context, conversation: "fork/one", routineParent: parent.routineParent, routineOriginOf: () => run };
  const run: RoutineRunMarks = { id: "current", state: "taken", routineSlug: "ops-watch", hostOutbound: true };
  for (const context of [w.context, child]) for (const background of [false, true]) {
    for (const command of ["printf cid_ops", "sh scripts/alert.sh", "report --destination $ROOM", "uptime"]) {
      const local = await dispatchTool("bash", { command, background }, { ...context, routineRunOf: () => run });
      assert.ok(!local.isError, local.text);
      assert.match(local.text, /Network isolated/);
      assert.match(w.ran.at(-1)!, /seccomp_load/);
      assert.equal(run.parked, undefined);
      const count = w.ran.length;
      const needsNetwork = await dispatchTool("bash", { command, background, network: true }, context);
      assert.equal(needsNetwork.isError, true);
      assert.equal(w.ran.length, count);
      if (context === child) { assert.ok(run.parked); delete run.parked; }
    }
  }
  assert.equal(w.outbox.waiting().length, 0);
  for (const secrets of [[], ["", "  "]]) {
    const result = await dispatchTool("bash", { command: "pwd", secrets }, w.context);
    assert.match(result.text, /Network isolated/);
  }
  const { routineShellGate } = await import("./routine-shell-outbound.ts");
  const { toolGateRequest } = await import("./run-later-gate.ts");
  for (const input of [{ close: true }, { cancel: true }]) {
    const ask = (session_id: string) => routineShellGate(toolGateRequest("Delegate", { ...input, session_id }, w.context), w.context);
    assert.ok("request" in await ask("existing"));
    assert.ok("refused" in await ask(""));
  }
  const host = await dispatchTool("bash", { command: "opaque" }, { ...w.context, boxKind: "host" });
  assert.equal(host.isError, true);
  const missing = await dispatchTool("bash", { command: "opaque", network: true }, {
    ...w.context, routineOutbound: undefined, routineRunOf: () => run,
  });
  assert.equal(missing.isError, true);
  assert.match(run.parked?.reason ?? "", /could not be verified/);
});

test("partial approval, withdrawal, a different box and a stop cannot unlock an opaque launch", async () => {
  const w = world();
  const first = w.skill.outbound![0]!;
  w.skill.outbound = [first, { ...first, target: "room2" }];
  const path = DIR + "/SKILL.md";
  w.files[path] = w.files[path]!.replace("cid_ops", "cid_ops,send_alert:dingtalk:room2");
  const { contentHash } = (await w.context.routineOutbound!.resolve("ops-watch", "agent-ada"))!;
  const proof = { agentId: "agent-ada", slug: "ops-watch", by: "user:chris", contentHash };
  w.routineGrants.approve({ ...proof, grants: [first] });
  assert.equal((await w.bash("worker", true)).isError, true);
  w.routineGrants.approve({ ...proof, grants: w.skill.outbound });
  assert.ok(!(await w.bash("worker", true)).isError);
  const foreign = { ...w.context, registry: { boxOf: () => ({ id: "elsewhere" }) } } as unknown as ToolContext;
  assert.equal((await dispatchTool("bash", { command: "worker", network: true }, foreign)).isError, true);
  const { routinePeerScope } = await import("./child-scope.ts");
  const constraints = routinePeerScope({ ...w.context, routineRunId: "current", childTools: ["bash"] });
  const parentRun: RoutineRunMarks & { id: string } = { id: "current", routineSlug: "ops-watch", state: "taken" };
  const peer = { ...w.context, routineOriginOf: () => parentRun, conversation: "main", agent: { ...w.context.agent, id: "peer" }, routineParent: constraints?.routineParent };
  const requireNetwork = () => dispatchTool("bash", { command: "work", network: true }, peer);
  assert.equal((await requireNetwork()).isError, true, "the origin's grant is not the peer's");
  w.routineGrants.approve({ ...proof, agentId: "peer", grants: w.skill.outbound });
  assert.ok(!(await requireNetwork()).isError);
  assert.equal(w.routineGrants.revoke(proof.slug, proof.by, undefined, proof.agentId), true);
  assert.equal((await requireNetwork()).isError, true, "the peer cannot lend its grant back");
  assert.equal((await w.bash("worker", true)).isError, true);
  w.routineGrants.approve({ ...proof, grants: w.skill.outbound });
  w.context.policy!.stop("agent-ada", "owner");
  assert.equal((await w.bash("worker", true)).isError, true);
  assert.deepEqual(w.ran, ["worker", "work"]);
});

test("dispatch repeats the live run scope on direct and gateway calls", async () => {
  const w = world();
  const run: RoutineRunMarks = { state: "taken", toolScope: ["ReadHistory", "ReportRoutineOutcome"] };
  const context = { ...w.context, routineRunOf: () => run };
  for (const name of ["Fork", "Orchestrate", "Delegate", "SendToAgent", "bash", "write_file", "Jobs", "ReadUnknown"]) {
    for (const call of [name, "UseMcpTool"]) {
      const result = await dispatchTool(call, { tool: name }, context);
      assert.equal(result.outcome, "refused");
      assert.match(result.text, /routine's scope/);
    }
  }
  assert.deepEqual(w.ran, []);
});

test("unapproved routes restrict network tools across both dispatch paths, independent of consent tier", async () => {
  const w = world();
  const run: RoutineRunMarks = { id: "current", state: "taken", routineSlug: "ops-watch", hostOutbound: true };
  let dispatched = 0;
  const context = { ...w.context, routineRunOf: () => run, mcp: {
    owns: (name: string) => name === "vendor__query",
    call: async () => { dispatched++; },
  }, fetchPage: () => { dispatched++; } } as unknown as ToolContext;
  for (const tool of ["WebSearch", "WebFetch", "ReadFeishuDoc", "connector_request", "DingTalkWrite", "FeishuWrite",
    "browser_open", "computer", "local_run", "RunOnHost", "vendor__query", "UseMcpTool"]) {
    const result = await dispatchTool(tool, { tool: "vendor__query", arguments: {}, method: "GET" }, context);
    assert.match(result.text, /not been approved by a person/, tool + " " + result.text);
  }
  assert.equal(dispatched, 0);
  assert.equal(w.ran.length, 0);
  assert.ok(run.parked);
});

test("child refusals mark only the originating live run even across work IDs", async () => {
  const { hostExtrasForTurn } = await import("./routine-outbound.ts");
  const { childScope } = await import("./child-scope.ts");
  const { observedReplay } = await import("./execution-observer.ts");
  for (const conversation of ["fork/one", "peer-ada", "main"]) {
    const w = world();
    const initial: RoutineRunMarks & { id: string } = { state: "taken", routineSlug: "ops-watch", id: "original", hostOutbound: true };
    let live = initial;
    const deps = { ...w.context, routineRunOf: (_conversation: string, _workId?: string) => live };
    const origin = childScope({ ...deps, routineRunId: live.id }).routineParent!;
    const child = { ...w.context, ...hostExtrasForTurn(deps, false, "child-work", origin), conversation };
    assert.equal(child.routineRunOf?.(origin.conversation), undefined, "no authority to declare the parent outcome");
    const replay = await observedReplay("browser_open", { url: "https://example.invalid" }, child, () => {});
    assert.match(replay.text, /not been approved/);
    assert.ok(initial.parked);
    delete initial.parked;
    assert.equal((await dispatchTool("bash", { command: "worker", network: true }, child)).isError, true);
    initial.declared = { outcome: "done" };
    const end = routineRunEnd<{ result: "done" | "blocked"; reason?: string }>({ result: "done" }, initial, undefined);
    assert.equal(end.result, "blocked");
    assert.match(end.reason!, /not been approved/);
    initial.state = "ended";
    live = { state: "taken", id: "replacement" };
    assert.equal((await dispatchTool("WebFetch", {}, child)).isError, true);
    assert.equal(live.parked, undefined, "a stale child cannot block a new run of the same slug");
  }
});

test("absence in a later catalog cannot erase a managed routine's policy, including after a damaged replay", async () => {
  const { appendFileSync } = await import("node:fs");
  const { RoutineRouteBindings } = await import("./routine-route-bindings.ts");
  const path = join(tempDir("route-replay-"), "routes");
  const w = world();
  const key = "box-1/ops-watch";
  let bindings = new RoutineRouteBindings(path);
  w.context.routineOutbound!.required = (_slug, _agent, declared) => bindings.required(key, declared);
  assert.equal((await w.bash("opaque", true)).isError, true);
  w.skill.outbound = undefined;
  w.files[DIR + "/SKILL.md"] = "---\nname: Ops watch\n---\nUpdated";
  bindings = new RoutineRouteBindings(path);
  assert.equal(bindings.required("another-box/ops-watch"), false);
  assert.equal((await w.bash("opaque", true)).isError, true);
  assert.ok(!w.ran.length);
  assert.match((await w.bash("pwd")).text, /Network isolated/);
  appendFileSync(path, "{torn");
  bindings = new RoutineRouteBindings(path);
  assert.equal((await w.bash("opaque", true)).isError, true);
  assert.throws(() => bindings.epoch(key), /unavailable/);
});

test("a failed first append leaves a recoverable restriction even with no bytes in the ledger", async () => {
  const { mkdirSync, rmdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const { RoutineRouteBindings } = await import("./routine-route-bindings.ts");
  const path = join(tempDir("bind-failure-"), "routes"), key = "watch@ops";
  const bindings = new RoutineRouteBindings(path);
  mkdirSync(path);
  assert.ok(bindings.required(key, true));
  assert.ok(bindings.unavailable);
  rmdirSync(path);
  const pending = readFileSync(path + ".pending");
  const recovered = new RoutineRouteBindings(path);
  const binding = recovered.active(key);
  assert.ok(binding);
  assert.equal(recovered.required(key, false), true);
  writeFileSync(path + ".pending", pending); // crash between append and unlink
  assert.equal(new RoutineRouteBindings(path).active(key), binding);
  assert.equal(readFileSync(path, "utf8").trim().split("\n").length, 1);
  writeFileSync(path + ".pending", "{");
  assert.ok(new RoutineRouteBindings(path).unavailable);
});

test("checks, runs and delegated scopes use the catalog slug even when conversation names collide", async () => {
  const { routineShellGate } = await import("./routine-shell-outbound.ts");
  const { routinePeerScope } = await import("./child-scope.ts");
  const w = world();
  const slug = "ops+watch", agentId = w.context.agent.id;
  w.skill.slug = slug;
  const { contentHash } = (await w.context.routineOutbound!.resolve(slug, agentId))!;
  w.routineGrants.approve({ agentId, slug, by: "user:chris", contentHash, grants: w.skill.outbound! });
  const request = { kind: "tool" as const, agentId, agentName: "Ada", tool: "bash", input: { command: "probe", network: true } };
  const run: RoutineRunMarks = { id: "current", state: "taken", routineSlug: slug, hostOutbound: true };
  const active = { ...w.context, routineRunId: "current", routineRunOf: () => run };
  const child = { ...w.context, conversation: "fork/other", routineOriginOf: () => run, routineParent: routinePeerScope(active)!.routineParent };
  for (const ctx of [{ ...w.context, check: { slug, hostOutbound: true } }, active, child]) {
    const verdict = await routineShellGate(request, ctx);
    assert.ok("request" in verdict && verdict.request.routineOutbound?.slug === slug);
  }
});

test("a previous host draft does not bind the skill sender or authorize replay (INV-3121)", async () => {
  const w = world();
  w.skill.outbound = undefined;
  w.files[DIR + "/SKILL.md"] = "---\nname: Ops watch\n---\nUse the service client.";
  const old = await dispatchRoutineOutbound(sending(w.context), {
    action: "send_alert", channel: "dingtalk", target: "cid_ops", body: "previous incident", why: "older host",
  });
  assert.match(old.text, /parked in Outbox/);
  const pending = w.outbox.waiting().map(d => d.id);
  assert.equal(pending.length, 1);
  assert.equal(w.outbox.waiting()[0]?.routine?.reason, "target_not_declared");
  const command = "vendor-client publish new-item";
  assert.ok(!(await w.bash(command, true)).isError);
  assert.deepEqual(w.ran, [command]);
  assert.deepEqual(w.outbox.waiting().map(d => d.id), pending);
  w.context.policy!.stop("agent-ada", "owner");
  assert.equal((await w.bash(command, true)).isError, true);
  assert.deepEqual(w.ran, [command]);
});

test("only host enforced isolation exempts an opaque launch after vault use", async () => {
  for (const background of [false, true]) {
    const {context, ran} = world();
    const c = {...context, conversation: "main", turnId: "t1"};
    c.policy!.taint.mark("t1", "vault");
    const local = await dispatchTool("bash", { command: "worker", network: false, background }, c);
    assert.ok(!local.isError, local.text);
    assert.match(ran[0]!, /seccomp_load/);
    for (const extra of [{}, { network: true }, { desktop: true, network: false }]) {
      const unverified = await dispatchTool("bash", { command: "worker", shellOffline: true, background, ...extra }, c);
      assert.ok(unverified.approval, unverified.text);
    }
    assert.equal(ran.length, 1);
  }
});

test("explicit L3 and L4 sandbox jobs stay offline or request network approval. An ordinary default task is unchanged", async () => {
  for (const level of [3, 4, undefined] as const) for (const background of [false, true]) {
    const {context, ran} = world();
    const task = { id: "task", status: "active", level: level ?? 4, levelBy: level ? "user" : "rule" };
    const tasks = { forAgent: () => [task], get: () => task } as unknown as ToolContext["tasks"];
    const c: ToolContext = {...context, conversation: "main", tasks, taskBinding: {taskId: task.id, role: "executor"}};
    const local = await dispatchTool("bash", {command: "worker", background}, c);
    assert.ok(!local.isError, local.text);
    assert.equal(ran[0]!.includes("seccomp_load"), level !== undefined);
    const online = await dispatchTool("bash", {command: "worker", background, network: true}, c);
    assert.equal(!!online.approval, level !== undefined, online.text);
    assert.equal(ran.length, level === undefined ? 2 : 1);
  }
});

test("an authorized service survives its run, is reused next window and stops through Jobs", async t => {
  const { JobService } = await import("../boxd/job-service.ts");
  const { RoutineResources } = await import("./routine-resources.ts");
  const jobs = new JobService(tempDir("box-service-"));
  t.after(() => { for (const job of jobs.list()) if (job.running) jobs.kill(job.job_id); });
  const w = world(), events: string[] = [];
  const box = Object.assign(w.box, {
    jobs: async () => ({ jobs: jobs.list() }),
    startJob: async (command: string, options: { jobId: string; actor: string; scope?: string }) => {
      assert.equal(options.scope, undefined);
      return jobs.start({command, jobId:options.jobId, actor:options.actor, nice:0, scrubbedEnv:process.env});
    },
    killJob: async (id: string) => jobs.kill(id),
    waitForJob: (args: Parameters<typeof jobs.wait>[0]) => jobs.wait(args),
  });
  const context = {...w.context, box:box as never, boxKind:"attached" as const, boxAuthority: async (p:string) => p === "owner" ? "instance" : undefined};
  Object.assign(context.registry, {boxOf: () => ({id:"box-1", members:["owner"]})});
  const input = { command:"sleep 60", service:"preview", background:true, network:true };
  const launch = async (id:string) => {
    const live: RoutineRunMarks = {id, state:"taken", routineSlug:"ops-watch", activity:e => events.push(e.kind)};
    const resources = new RoutineResources(live, () => true);
    live.resources = resources;
    const result = await dispatchTool("bash", input, { ...context, routineRunId:id, routineRunOf:() => live });
    assert.ok(await resources.close());
    return result;
  };
  assert.equal((await launch("unapproved")).isError, true);
  assert.equal(jobs.list().length, 0);
  const {contentHash} = (await context.routineOutbound!.resolve("ops-watch", "agent-ada"))!;
  w.routineGrants.approve({agentId:"agent-ada", slug:"ops-watch", by:"user:owner", contentHash, grants:w.skill.outbound!});
  for (const id of ["first","second"]) {
    const reply = await launch(id);
    assert.equal(reply.outcome, "ok", reply.text);
    assert.equal(reply.pendingJob, undefined);
    assert.equal(jobs.list().length, 1);
    assert.ok(jobs.list()[0]?.running);
  }
  assert.deepEqual(events, ["attempt","result","attempt","result"]);
  const job_id = jobs.list()[0]!.job_id;
  const result = await dispatchTool("Jobs", {action:"kill",job_id}, {...context, routineRunOf:undefined});
  assert.ok(!result.isError,result.text);
  assert.equal(jobs.get(job_id)?.running,false);
});

test("a check held offline only for want of a grant says it waits for the owner's review; any other restriction fails as itself and counts (INV-3117)", async () => {
  const { boxCheck } = await import("./routine-check.ts");
  const w = world();
  const commands: string[] = [];
  // The check's script fetches alerts: it answers only with the network, and fails like curl without it.
  const check = boxCheck({
    registry: { resolve: () => ({ id: "agent-ada", profile: { name: "Ada" } }), boxOwnerTokenFor: () => undefined },
    boxFor: () => ({ exec: async (command: string) => {
      commands.push(command);
      return command.includes("seccomp_load") ? { stdout: "", stderr: "curl: (6) Could not resolve host: alerts.example", exit_code: 6, timed_out: false }
        : { stdout: "run: 1 new alerts: a1\n", stderr: "", exit_code: 0, timed_out: false };
    } }),
    boxEntryOf: () => ({ kind: "docker" }),
    policy: w.context.policy!,
  }, () => w.context.routineOutbound!);
  const skill = { slug: "ops-watch", name: "Ops watch", path: `${DIR}/SKILL.md`, check: "check.sh", boxId: "box-1" };

  const waiting = await check(skill, "Ada");
  assert.equal(waiting.verdict, "waiting", "not a plain failure: the host knows the network was withheld");
  assert.match(waiting.said ?? "", /waiting for the owner to review this version's outbound permissions \(Automations → Outbound permissions\)[\s\S]*curl: \(6\)/);
  assert.match(commands.at(-1)!, /seccomp_load/, "and the network stays withheld");

  const { contentHash } = (await w.context.routineOutbound!.resolve("ops-watch", "agent-ada"))!;
  w.routineGrants.approve({ agentId: "agent-ada", slug: "ops-watch", by: "user:chris", contentHash, grants: w.skill.outbound! });
  assert.deepEqual(await check(skill, "Ada"), { verdict: "changed", said: "1 new alerts: a1" }, "granted, it runs with the network");
  assert.doesNotMatch(commands.at(-1)!, /seccomp_load/);

  // The agent edits the routine: the grant no longer covers this version (hash_mismatch), and the reason is back.
  w.files[`${DIR}/SKILL.md`] += "\nAlso mention the disk.";
  assert.equal((await check(skill, "Ada")).verdict, "waiting");
  assert.match(commands.at(-1)!, /seccomp_load/);

  // A grant for this version that leaves out a declared route (target_not_declared): approving the whole declaration fixes it.
  const second = { action: "send_alert" as const, channel: "dingtalk", target: "room2" };
  w.skill.outbound = [w.skill.outbound![0]!, second];
  w.files[`${DIR}/SKILL.md`] = w.files[`${DIR}/SKILL.md`]!.replace("cid_ops", "cid_ops,send_alert:dingtalk:room2");
  const partial = (await w.context.routineOutbound!.resolve("ops-watch", "agent-ada"))!.contentHash;
  w.routineGrants.approve({ agentId: "agent-ada", slug: "ops-watch", by: "user:chris", contentHash: partial, grants: [w.skill.outbound[0]!] });
  assert.equal((await check(skill, "Ada")).verdict, "waiting");

  // Restrictions no approval can lift: a failure is the check failing, says why it ran offline, and counts like any other.
  const elsewhere = await check({ ...skill, boxId: "box-2" }, "Ada");
  assert.equal(elsewhere.verdict, "failed", "the definition found is another box's: unverifiable, not awaiting approval");
  assert.match(elsewhere.said ?? "", /it ran without network \(The current routine definition or its outbound permissions could not be verified\.[^)]*\) and it exited 6/);
  assert.doesNotMatch(elsewhere.said ?? "", /waiting for the owner/);
  const unreadable = boxCheck({
    registry: { resolve: () => ({ id: "agent-ada", profile: { name: "Ada" } }), boxOwnerTokenFor: () => undefined },
    boxFor: () => ({ exec: async () => ({ stdout: "", stderr: "curl: (6)", exit_code: 6, timed_out: false }) }),
    boxEntryOf: () => ({ kind: "docker" }), policy: w.context.policy!,
  }, () => ({ ...w.context.routineOutbound!, declared: async () => { throw new Error("grant records unreadable"); } }));
  const broken = await unreadable(skill, "Ada");
  assert.equal(broken.verdict, "failed", "grant records that cannot be read are not something to approve");
  assert.match(broken.said ?? "", /could not be verified/);
});

test("grant records that cannot be read are unverifiable, never 'not granted yet': a check fails, counts and says why (INV-3117)", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { boxCheck } = await import("./routine-check.ts");
  const w = world();
  const { contentHash } = (await w.context.routineOutbound!.resolve("ops-watch", "agent-ada"))!;
  const granted = JSON.stringify({ at: "2026-12-21T09:00:00Z", kind: "routine-grant-approved", id: "g1", slug: "ops-watch", agentId: "agent-ada", contentHash, grants: w.skill.outbound, by: "user:chris" });
  const root = tempDir("agentbox-grants-unreadable-");
  const unreadable = join(root, "as-a-directory.jsonl"); mkdirSync(unreadable);
  const corrupt = join(root, "corrupt.jsonl"); writeFileSync(corrupt, granted + "\n{\"kind\":\"routine-grant-rev\n");
  const intact = join(root, "intact.jsonl"); writeFileSync(intact, granted + "\n");
  const checkWith = (path: string) => boxCheck({
    registry: { resolve: () => ({ id: "agent-ada", profile: { name: "Ada" } }), boxOwnerTokenFor: () => undefined },
    boxFor: () => ({ exec: async (command: string) => command.includes("seccomp_load")
      ? { stdout: "", stderr: "curl: (6) Could not resolve host", exit_code: 6, timed_out: false } : { stdout: "skip\n", stderr: "", exit_code: 0, timed_out: false } }),
    boxEntryOf: () => ({ kind: "docker" }),
    policy: new PolicyGate({ path: join(root, `policy-${path.split("/").at(-1)}`), routineGrants: new RoutineGrantLedger({ path }), spentSince: () => 0 }),
  }, () => w.context.routineOutbound!);
  const skill = { slug: "ops-watch", name: "Ops watch", path: `${DIR}/SKILL.md`, check: "check.sh", boxId: "box-1" };

  assert.deepEqual(await checkWith(intact)(skill, "Ada"), { verdict: "unchanged" }, "the same grant, readable: the check runs online");
  for (const [what, path, why] of [["an unreadable file", unreadable, /could not be read/], ["a record that does not parse", corrupt, /line 2 of .* is not a readable record/]] as const) {
    const answer = await checkWith(path)(skill, "Ada");
    assert.equal(answer.verdict, "failed", `${what}: a failure that counts, not waiting for an approval`);
    assert.match(answer.said ?? "", /it ran without network \(The outbound grant records cannot be verified/, what);
    assert.match(answer.said ?? "", why, what);
  }
});

test("a routine sees the ordinary jobs still holding its run, without borrowing a peer's jobs", async t => {
  const { PendingWork } = await import("./pending-work.ts");
  const { JobWatch } = await import("./job-watch.ts");
  const ledger = new PendingWork(join(tempDir("routine-wait-"), "pending.jsonl"));
  const w = world();
  const execution = { root: "this-run", id: "this-run", boot: "boot" };
  const live: RoutineRunMarks = { id: execution.root, execution, state: "taken", routineSlug: "ops-watch" };
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const box = Object.assign(w.box, {
    startJob: async (_command: string, { jobId }: { jobId: string }) => ({ job_id: jobId, pid: 1, log_path: "log" }),
    exec: async () => ({
      stdout: "", stderr: "", exit_code: 0, timed_out: false,
      still_running: { job_id: "overrun", pid: 2, log_path: "log" },
    }),
    waitForJob: async () => {
      await gate;
      return { running: false, exit_code: 0, log_path: "log", tail: "", reason: "exited" };
    },
  });
  const jobWatch = new JobWatch({ ledger: () => ledger, box: () => box as never, log() {}, wake: async () => {} });
  t.after(() => { finish(); jobWatch.stop(); });
  const context = { ...w.context, box: box as never, jobWatch, routineRunId: execution.root, routineRunOf: () => live };
  const report = async () => (await dispatchTool("ReportRoutineOutcome", { outcome: "blocked", reason: "Checking delivery" }, context)).text;
  const started = await dispatchTool("bash", { command: "sleep 30", background: true }, context);
  assert.ok(started.pendingJob, started.text);
  assert.match(started.text, /routine waits/i);
  const id = started.pendingJob.job_id;
  const overrun = await dispatchTool("bash", { command: "sleep 40", on_end: "record" }, context);
  assert.match(overrun.text, /routine waits/i);
  const owner = context.agent.id, conversation = "routine/ops-watch";
  for (const [agentId, root, parent, jobId] of [
    [owner, "other", conversation, "foreign-run"],
    ["peer", execution.root, conversation, "foreign-agent"],
    [owner, execution.root, "fork/child", "foreign-conversation"],
  ] as const) {
    jobWatch.watch({ agentId, conversation: parent, execution: { ...execution, root, id: jobId }, jobId, command: "private", onEnd: "record" });
  }
  const note = await report();
  assert.ok(note.includes(id), note);
  assert.match(note, /overrun/);
  assert.doesNotMatch(note, /foreign|private/);
  assert.equal(live.declared?.outcome, "blocked");
  finish();
  await new Promise(resolve => setImmediate(resolve));
  const cleared = await report();
  assert.ok(!cleared.includes(id));
  assert.doesNotMatch(cleared, /overrun|still waits/);
});
