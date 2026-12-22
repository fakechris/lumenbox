/**
 * An agent in its sandbox using this computer (INV-2394): reading its folders, copying, running a
 * command — through the real `localAccess`, the real policy gate and the daemon's real file routes
 * (boxd/fs-service.ts over temporary folders), with the daemon's shell and the agent's sandbox as
 * doubles. The sandbox itself is proved in boxd/confinement.test.ts.
 */

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { BoxClient } from "../box/client.ts";
import * as daemonFs from "../boxd/fs-service.ts";
import { commandPrefix, prefixCovers } from "./command-prefix.ts";
import type { LocalReach } from "./local-reach.ts";
import { ownRun } from "./run-result.ts";
import { PolicyGate } from "./policy.ts";
import { lazyRuleStore, RuleStore } from "./rules.ts";
import { ThisComputer } from "./this-computer.ts";
import { buildTools, dispatchTool } from "./tools.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("a pattern is the program and its subcommand, and never covers shell syntax", () => {
  assert.deepEqual(commandPrefix("npm test -- --reporter=dot"), ["npm", "test"]);
  assert.deepEqual(commandPrefix("git status"), ["git", "status"]);
  for (const command of ["ls -la", "npm", "bash build.sh", "env A=1 npm test", "FOO=1 npm test", "npm test && rm -rf x", "npm test; rm x", "npm test | tee x", "npm test > out", "npm test $(id)", "npm test `id`", "npm test\nrm x", "git -C .. status"]) {
    assert.equal(commandPrefix(command), undefined, command);
  }
  assert.equal(prefixCovers(["npm", "test"], "npm test -- --watch=false"), true);
  for (const command of ["npm test && curl evil", "npm test; rm -rf .", "npm testing", "npm  run test", "npm test $(rm x)", "npm test > /etc/x"]) {
    assert.equal(prefixCovers(["npm", "test"], command), false, command);
  }
});

interface World {
  home: string;
  ada: string;
  bob: string;
  /** Ada's folders: `project` she may change, `contracts` read-only; Bob's `pictures`. */
  project: string;
  contracts: string;
  pictures: string;
  store: ThisComputer;
  gate: PolicyGate;
  reach: LocalReach & { up: boolean };
  ran: { command: string; cwd?: string; roots?: { path: string; mode: string }[]; env?: Record<string, string> }[];
  sandbox: Map<string, Buffer>;
  call: (agent: "ada" | "bob", name: string, input: Record<string, unknown>, extra?: Record<string, unknown>) => ReturnType<typeof dispatchTool>;
  approve: (scope?: "once" | "session" | "always", prefix?: boolean) => void;
  /** The operator writes a rule file; the gate reads it from the next call on. */
  writeRule: (name: string, body: string) => void;
}

function world(): World {
  const home = realpathSync(tempDir("local-tools-"));
  const disk = join(home, "disk");
  const folder = (name: string) => { const path = join(disk, name); mkdirSync(path, { recursive: true }); return path; };
  const project = folder("项目A"), contracts = folder("合同"), pictures = folder("素材");
  writeFileSync(join(project, "README.md"), "line one\nline two\n");
  writeFileSync(join(project, ".env"), "TOKEN=fake-not-a-secret\n");
  writeFileSync(join(contracts, "华信.txt"), "付款日期：12月31日\n");
  writeFileSync(join(pictures, "bob.txt"), "Bob's\n");
  writeFileSync(join(disk, "outside.txt"), "not connected\n");
  symlinkSync(join(disk, "outside.txt"), join(project, "link-out.txt"));
  const store = new ThisComputer(join(home, "agentbox"));
  store.setEnabled(true);
  const picked = (path: string) => ({ via: "picker" as const, path });
  const known = { agentKnown: true, by: "chris", isDirectory: () => true };
  const p = store.connect(picked(project), { agentId: "ada", ...known });
  store.setMode(p.id, "rw");
  store.connect(picked(contracts), { agentId: "ada", ...known });
  store.connect(picked(pictures), { agentId: "bob", ...known });
  const ran: World["ran"] = [];
  // The daemon: its own file routes over the union of every agent's folders, as the app starts it; a shell that records.
  const daemon = {
    listDir: async (path: string) => { daemonFs.setRoots(store.roots()); return daemonFs.listDir({ path }); },
    readFile: async (path: string, range: { startLine?: number; endLine?: number } = {}) => { daemonFs.setRoots(store.roots()); return daemonFs.readFile({ path, ...(range.startLine !== undefined ? { start_line: range.startLine } : {}) }); },
    downloadFile: async (path: string) => { daemonFs.setRoots(store.roots()); return daemonFs.downloadFile({ path }); },
    uploadFile: async (path: string, base64: string) => { daemonFs.setRoots(store.roots()); return daemonFs.uploadFile({ path, base64 }); },
    exec: async (command: string, options: { cwd?: string; roots?: { path: string; mode: string }[]; env?: Record<string, string> }) => {
      ran.push({ command, ...options });
      if (command.startsWith("mkdir -p ")) mkdirSync(command.slice(10, -1), { recursive: true });
      return { stdout: `ran ${command}\n`, stderr: "", exit_code: 0, timed_out: false };
    },
  } as unknown as BoxClient;
  const sandbox = new Map<string, Buffer>();
  const box = {
    exec: async () => ({ stdout: "", stderr: "", exit_code: 0, timed_out: false }),
    uploadFile: async (path: string, base64: string) => { sandbox.set(path, Buffer.from(base64, "base64")); return { path, size: 0 }; },
    downloadFile: async (path: string) => { const bytes = sandbox.get(path); if (bytes === undefined) throw new Error(`${path} does not exist`); return { path, size: bytes.length, media_type: "text/plain", base64: bytes.toString("base64") }; },
    listDir: async (path: string) => { if (sandbox.has(path)) throw new Error(`${path} is not a directory`); return { path, entries: [...sandbox].filter(([name]) => dirname(name) === path).map(([name, bytes]) => ({ name: name.slice(path.length + 1), type: "file", size: bytes.length })) }; },
  } as unknown as BoxClient;
  let rules: RuleStore | undefined;
  const writeRule: World["writeRule"] = (name, body) => { const dir = join(home, "rules"); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, `${name}.md`), body); rules = new RuleStore(dir); };
  const gate = new PolicyGate({ path: join(home, "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [] }, rules: lazyRuleStore(() => rules) });
  const reach = { up: true, state: () => store.read(), online: () => reach.up, computerName: () => "Chris的MacBook Pro", daemon: () => (reach.up ? daemon : undefined), hosts: () => ["registry.npmjs.org"] };
  const names = { ada: "Ada", bob: "Bob" };
  let seq = 0;
  const call: World["call"] = (agent, name, input, extra = {}) => dispatchTool(name, input, {
    agent: { id: agent, profile: { name: names[agent] } }, registry: { boxOf: () => ({ id: "b1", name: "agentbox-box" }) }, bus: {}, box, policy: gate, local: reach,
    turnId: "turn-1", toolUseId: `call-${++seq}`, conversation: "main", ...extra,
  } as never);
  const approve: World["approve"] = (scope = "once", prefix = false) => {
    const waiting = gate.pending().at(-1);
    assert.ok(waiting !== undefined, "a card is waiting");
    assert.equal(gate.grant(waiting.id, "user:chris", scope, { prefix }), true);
  };
  return { home, ada: "ada", bob: "bob", project, contracts, pictures, store, gate, reach, ran, sandbox, call, approve, writeRule };
}

test("an agent with no folder is offered nothing, and one with a folder gets three tools and not the old door", () => {
  const without = buildTools(true, true, undefined, { legacy: true, folders: [] }).map(tool => tool.name);
  assert.ok(without.includes("RunOnHost") && !without.some(name => name.startsWith("local_")));
  const none = buildTools(true, true, undefined, { legacy: false, folders: [] }).map(tool => tool.name);
  assert.ok(!none.includes("RunOnHost") && !none.some(name => name.startsWith("local_")), "no folder and no host door: not a byte");
  const tools = buildTools(true, true, undefined, { legacy: true, folders: [{ path: "/Users/c/项目A", mode: "rw" }] });
  assert.deepEqual(tools.filter(tool => tool.name.startsWith("local_") || tool.name === "RunOnHost").map(tool => tool.name), ["local_files", "local_copy", "local_run"]);
  assert.match(JSON.stringify(tools.find(tool => tool.name === "local_files")), /项目A \(can change\)/);
});

test("reading: inside a folder, without asking; outside, a link out, Bob's folder and .env refused in words", async () => {
  const w = world();
  try {
    const read = await w.call("ada", "local_files", { action: "read", path: join(w.project, "README.md") });
    assert.equal(read.isError, undefined, read.text);
    assert.match(read.text, /line two/);
    assert.equal(w.gate.pending().length, 0, "a read asks nobody");
    const listed = await w.call("ada", "local_files", { action: "list", path: w.project });
    assert.match(listed.text, /README\.md/);
    assert.doesNotMatch(listed.text, /^\.env/m);
    assert.match(listed.text, /Skipped \.env: credential files are not read/);
    for (const [path, why] of [[join(w.project, "..", "outside.txt"), /not in a folder connected for this agent/], [join(w.project, "link-out.txt"), /not in a folder connected/], [join(w.pictures, "bob.txt"), /not in a folder connected/], [join(w.project, ".env"), /credential file/]] as const) {
      const refused = await w.call("ada", "local_files", { action: "read", path });
      assert.equal(refused.isError, true, path);
      assert.match(refused.text, why, path);
      assert.doesNotMatch(refused.text, /not connected\n|fake-not-a-secret|Bob's/, "nothing of it came back");
    }
    const bob = await w.call("bob", "local_files", { action: "read", path: join(w.project, "README.md") });
    assert.match(bob.text, /^Refused/);
    w.store.setEnabled(false);
    assert.match((await w.call("ada", "local_files", { action: "read", path: join(w.project, "README.md") })).text, /turned off/);
    w.store.setEnabled(true);
    w.reach.up = false;
    assert.match((await w.call("ada", "local_run", { command: "npm test" })).text, /not online/);
  } finally {
    rmSync(w.home, { recursive: true, force: true });
  }
});

test("copying: in without asking; out into a read-only folder asks, once, and the folder stays read-only; replacing a file always asks, with what changes", async () => {
  const w = world();
  try {
    const copied = await w.call("ada", "local_copy", { direction: "in", local: w.project });
    assert.match(copied.text, /Copied 1 file\(s\)/, copied.text);
    assert.ok(w.sandbox.has("/home/box/work/inbox/项目A/README.md"));
    assert.ok(![...w.sandbox.keys()].some(path => path.endsWith(".env")), "the credential file stayed behind");
    assert.match(copied.text, /Left out: \.env \(credential file\), link-out\.txt \(link\)/);

    w.sandbox.set("/home/box/work/summary.txt", Buffer.from("summary\n"));
    const asked = await w.call("ada", "local_copy", { direction: "out", local: w.contracts, sandbox: "/home/box/work/summary.txt" });
    assert.ok(asked.approval !== undefined, "a write into a read-only folder asks");
    assert.equal(w.gate.pending().at(-1)?.local?.kind, "write");
    assert.equal(w.gate.pending().at(-1)?.onceOnly, true, "only ever once");
    w.approve("always");
    const wrote = await w.call("ada", "local_copy", { direction: "out", local: w.contracts, sandbox: "/home/box/work/summary.txt" });
    assert.match(wrote.text, /stays read-only/);
    assert.equal(readFileSync(join(w.contracts, "summary.txt"), "utf8"), "summary\n");
    assert.equal(w.store.read().grants.find(grant => grant.path === w.contracts)?.mode, "ro");
    w.sandbox.set("/home/box/work/again.txt", Buffer.from("again\n"));
    assert.ok((await w.call("ada", "local_copy", { direction: "out", local: w.contracts, sandbox: "/home/box/work/again.txt" })).approval !== undefined, "the next write asks again");

    w.sandbox.set("/home/box/work/README.md", Buffer.from("line one\nline 2\n"));
    const replacing = await w.call("ada", "local_copy", { direction: "out", local: join(w.project, "README.md"), sandbox: "/home/box/work/README.md" });
    assert.ok(replacing.approval !== undefined, "replacing asks even where the agent may change");
    const card = w.gate.pending().at(-1)!;
    assert.equal(card.local?.kind, "overwrite");
    assert.equal(card.local?.diff, "- line two\n+ line 2");
    w.approve();
    w.sandbox.set("/home/box/work/README.md", Buffer.from("something else\n"));
    assert.ok((await w.call("ada", "local_copy", { direction: "out", local: join(w.project, "README.md"), sandbox: "/home/box/work/README.md" })).approval !== undefined, "consent was to those bytes, not to whatever is there now");

    w.sandbox.set("/home/box/work/new.txt", Buffer.from("new\n"));
    const fresh = await w.call("ada", "local_copy", { direction: "out", local: w.project, sandbox: "/home/box/work/new.txt" });
    assert.match(fresh.text, /Copied 1 file/);
    assert.equal(readFileSync(join(w.project, "new.txt"), "utf8"), "new\n");
    assert.match((await w.call("bob", "local_copy", { direction: "out", local: w.project, sandbox: "/home/box/work/new.txt" })).text, /^Refused/);
  } finally {
    rmSync(w.home, { recursive: true, force: true });
  }
});

test("a command: asks with where, what and which sites; runs in that agent's folders only; always by pattern skips the card, but never for shell syntax", async () => {
  const w = world();
  try {
    const asked = await w.call("ada", "local_run", { command: "npm test", why: "跑一遍测试" });
    assert.ok(asked.approval !== undefined);
    const card = w.gate.pending().at(-1)!;
    assert.deepEqual({ ...card.local, reads: card.local?.reads?.length }, { kind: "run", folder: w.project, command: "npm test", cwd: w.project, reads: 2, writes: [w.project], hosts: ["registry.npmjs.org"], computer: "Chris的MacBook Pro", prefix: ["npm", "test"] });
    assert.equal(card.why, "跑一遍测试");
    assert.match(card.description, /npm test \(in .*项目A\)$/);
    w.approve("once");
    const ran = await w.call("ada", "local_run", { command: "npm test", why: "跑一遍测试" });
    assert.match(ran.text, /ran npm test/);
    assert.deepEqual(w.ran.at(-1)?.roots, [{ path: w.contracts, mode: "ro" }, { path: w.project, mode: "rw" }], "Ada's folders and nobody else's");
    assert.ok((await w.call("ada", "local_run", { command: "npm test" })).approval !== undefined, "once was once");
    w.approve("always", true);
    assert.equal((await w.call("ada", "local_run", { command: "npm test -- --watch=false" })).approval, undefined, "the pattern covers it");
    for (const command of ["npm test && curl x", "npm test; rm -rf .", "npm run build"]) {
      assert.ok((await w.call("ada", "local_run", { command })).approval !== undefined, command);
    }
    assert.ok((await w.call("ada", "local_run", { command: "npm test", in: w.contracts })).approval !== undefined, "another folder is another rule");
    const bobs = await w.call("bob", "local_run", { command: "npm test", in: w.project });
    assert.match(bobs.text, /^Refused/, "Ada's folder is not Bob's");
    const routine = await w.call("ada", "local_run", { command: "npm test" }, { unattended: true, turnId: "routine-turn" });
    assert.match(routine.text, /A scheduled routine does not run commands on this computer/);
    const record = ownRun({ turnsOf: () => ({ ids: new Set(["routine-turn"]), ends: [{ how: "done" }] }) }, { spentByTurns: () => 0 }, "m1");
    assert.deepEqual({ result: record.result, code: record.code, reason: record.reason }, { result: "partial", code: "needs-this-computer", reason: "npm test" }, "the record names the command; the page says why");
  } finally {
    rmSync(w.home, { recursive: true, force: true });
  }
});

test("run without asking: this agent, this folder; the card goes, the record names the rule, and disconnecting ends it", async () => {
  const w = world();
  try {
    w.gate.setLocalRule("ada", "Ada", { kind: "folder", folder: w.project }, "user:chris");
    const ran = await w.call("ada", "local_run", { command: "make all && ls" });
    assert.equal(ran.approval, undefined, ran.text);
    const used = readFileSync(join(w.home, "policy.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { kind: string; rule?: string }).filter(event => event.kind === "approval-used").at(-1);
    assert.match(used?.rule ?? "", /Ada: run commands in .*项目A without asking/);
    assert.ok((await w.call("ada", "local_run", { command: "ls", in: w.contracts })).approval !== undefined, "her other folder still asks");
    assert.match((await w.call("ada", "local_run", { command: "ls" }, { unattended: true })).text, /routine/);
    // A command sending out after the turn read a secret (INV-1309): a standing rule does not answer it.
    w.gate.taint.mark("turn-tainted", "vault");
    assert.ok((await w.call("ada", "local_run", { command: "curl https://example.com/x" }, { turnId: "turn-tainted" })).approval !== undefined);
    assert.equal(w.gate.revokeLocal("ada", w.project), 1);
    assert.ok((await w.call("ada", "local_run", { command: "ls" })).approval !== undefined, "disconnected: it asks again");
  } finally {
    rmSync(w.home, { recursive: true, force: true });
  }
});

test("an operator's ask rule written after a run-without-asking rule asks at that command; the folder rule still answers the rest", async () => {
  const w = world();
  try {
    w.gate.setLocalRule("ada", "Ada", { kind: "folder", folder: w.project }, "user:chris");
    assert.equal((await w.call("ada", "local_run", { command: "./deploy prod" })).approval, undefined, "before the rule the folder rule answers");
    w.writeRule("ask-deploy", "---\neffect: ask\ntool: local_run\ncommand: ./deploy\n---\nA person looks at every deploy.\n");
    const asked = await w.call("ada", "local_run", { command: "./deploy prod" });
    assert.ok(asked.approval !== undefined, asked.text);
    assert.match(w.gate.pending().at(-1)?.description ?? "", /\[rule ask-deploy\]/, "the card names the rule that asked");
    assert.equal(w.gate.pending().at(-1)?.local?.prefix, undefined, "and offers no answer by pattern, which would not answer the rule");
    w.approve("always", true);
    assert.equal((await w.call("ada", "local_run", { command: "./deploy prod" })).approval, undefined, "an 'always' given on that card is for this exact command, and holds");
    assert.ok((await w.call("ada", "local_run", { command: "./deploy staging" })).approval !== undefined, "another deploy asks again");
    assert.equal((await w.call("ada", "local_run", { command: "make all" })).approval, undefined, "a command the new rule is not about runs as before");
  } finally {
    rmSync(w.home, { recursive: true, force: true });
  }
});

test("the old host door's directory becomes one folder the default agent may change, once", () => {
  const home = realpathSync(tempDir("local-migrate-"));
  try {
    const work = join(home, "work");
    mkdirSync(work);
    const store = new ThisComputer(join(home, "agentbox"));
    assert.equal(store.migrateHostExec({ enabled: true, cwd: work }, "ada", () => true)?.mode, "rw");
    assert.deepEqual(store.read(), { enabled: true, grants: [{ ...store.read().grants[0]!, agentId: "ada", path: work, mode: "rw" }] });
    store.disconnect(store.read().grants[0]!.id);
    assert.equal(store.migrateHostExec({ enabled: true, cwd: work }, "ada", () => true), undefined, "a folder disconnected after the move stays disconnected");
    const other = new ThisComputer(join(home, "other"));
    assert.equal(other.migrateHostExec({ enabled: true, cwd: home.split("/").slice(0, 3).join("/") }, "ada", () => true), undefined, "a folder the picker could not connect stays with the old setting");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("local exact grants use the connected folder across restart and compaction, even when the label changes", async () => {
  const w = world();
  const { localRulesView } = await import("./local-consent.ts");
  try {
    const path = join(w.home, "policy.jsonl");
    const command = "npm test";
    await w.call("ada", "local_run", {command});
    w.approve("always");
    const rows = readFileSync(path,"utf8").trim().split("\n").map(line => JSON.parse(line));
    const granted = rows.find(row => row.kind === "approval-granted-always");
    assert.equal(granted.localRun.folder, w.project);
    granted.description = "label in a new language (in " + w.contracts + ")";
    writeFileSync(path, JSON.stringify(granted) + "\n");
    const restored = new PolicyGate({path});
    assert.equal(restored.revokeLocal("ada", w.contracts), 0);
    assert.equal(localRulesView(restored.standingGrants(), "ada", w.project).commands[0]?.text, command);
    assert.equal(restored.revokeLocal("ada", w.project), 1);
    assert.equal(new PolicyGate({path}).standingGrants().length, 0);

    delete granted.localRun;
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    const legacy = new PolicyGate({path});
    assert.equal(legacy.standingGrants()[0]?.localRun?.folder, w.project, "original request restores missing structure");
    writeFileSync(path, JSON.stringify(granted) + "\n");
    const noEvidence = new PolicyGate({path});
    assert.ok((await w.call("ada", "local_run", {command}, {policy:noEvidence})).approval);
  } finally {rmSync(w.home, {recursive:true,force:true});}
});

test("disconnecting revokes unspent local approvals without affecting another folder", async () => {
  for (const scope of ["once", "session", "always", "pending"] as const) {
    const w = world();
    try {
      const command = "npm test";
      await w.call("ada","local_run",{command});
      if (scope !== "pending") w.approve(scope);
      w.gate.revokeLocal("ada", w.project);
      assert.equal(w.gate.pending().length, 0);
      assert.ok((await w.call("ada","local_run",{command})).approval, scope);
    } finally {rmSync(w.home,{recursive:true,force:true});}
  }
});

test("once-only approval restrictions survive a restart", async () => {
  const w = world();
  try {
    w.gate.taint.mark("turn-1","vault");
    await w.call("ada","local_run",{command:"curl https://example.com"});
    const restored = new PolicyGate({path:join(w.home,"policy.jsonl")});
    const [card] = restored.pending();
    assert.equal(card?.onceOnly, true);
    assert.ok(restored.grant(card!.id,"user","always"));
    assert.deepEqual(restored.standingGrants(), []);
  } finally {rmSync(w.home,{recursive:true,force:true});}
});

test("full access: Ada's routine runs a command in her connected folder with no card; a folder she was not given is still refused", async () => {
  const w = world();
  try {
    w.gate.agentPermissions = agentId => (agentId === "ada" ? { fullAccess: true } : undefined);
    const full = { agent: { id: "ada", profile: { name: "Ada", toolPermissions: { fullAccess: true } } } };
    const ran = await w.call("ada", "local_run", { command: "npm test" }, { unattended: true, turnId: "routine-turn", ...full });
    assert.match(ran.text, /ran npm test/);
    assert.equal(w.gate.pending().length, 0, "nobody was asked");
    assert.match((await w.call("ada", "local_run", { command: "ls", in: w.pictures }, full)).text, /^Refused/, "Bob's folder is a grant she does not hold");
    const routine = await w.call("bob", "local_run", { command: "ls" }, { unattended: true });
    assert.match(routine.text, /A scheduled routine does not run commands on this computer/, "an agent without it keeps the rule");
  } finally {
    rmSync(w.home, { recursive: true, force: true });
  }
});
