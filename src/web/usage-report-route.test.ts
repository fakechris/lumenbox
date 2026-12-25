/** `GET /api/usage-report` on the real server: whose it is to read, and that what opens from a row adds up to the row (INV-3563). */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { AgentRegistry } from "../agents/registry.ts";
import { scheduleLogPath } from "../host/schedule.ts";
import { cmdUsageExport } from "../host/usage-cli.ts";
import type { UsageRecord } from "../host/usage.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import type { Reader } from "./reach.ts";
import { startWebServer } from "./server.ts";
import { sessionCookie, sessionKey } from "./session.ts";
import { selectionOf, usageReportOf, usageWorld } from "./usage-report-route.ts";

useTempDirCleanup();

const TOKEN = "usage-report-t0k";

test("the report is an Admin's; an agent they may not read stays in the total without a name; a row and what opens from it agree", async t => {
  const home = tempDir("usage-report-route-"), previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined, base = "";
  t.after(() => { stop?.(); if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous; });
  writeFileSync(join(home, "principals.json"), JSON.stringify({ installation: { mode: "organisation" },
    principals: [{ id: "p-ana", name: "Ana", role: "admin", identities: ["web:ana"] }, { id: "p-bo", name: "Bo", role: "driver", identities: ["web:bo"] }] }));
  const registry = new AgentRegistry(join(home, "agents")), ada = registry.create({ name: "Ada", boxId: registry.box.id }).id;
  const row = (seq: number, agentId: string, root: string, tokens: number, more = {}) => JSON.stringify({ seq, at: "2026-12-20T10:00:00.000Z", kind: "turn", agentId, agentName: agentId, conversation: "main", provider: "p", model: "m",
    round: 0, metering: "complete", inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, turnId: `t${seq}`, source: { origin: "request", root, role: "main" }, ...more });
  writeFileSync(join(home, "usage.jsonl"), [row(1, ada, "ask-1", 40), row(2, ada, "ask-1", 2, { conversation: "fork/x", source: { root: "ask-1", role: "fork", parent: { agentId: ada, conversation: "main" } } }),
    row(3, "agent-gone", "ask-gone", 8),
    // One of Ada's turns took in a message of the other request as well (INV-3588).
    row(4, ada, "ask-1", 3, { source: { origin: "shared", root: "ask-1", role: "main", works: ["ask-1", "ask-gone"] } })].join("\n") + "\n");
  stop = await startWebServer({ port: 0, host: "127.0.0.1", token: TOKEN, useBox: false, onLog: () => {}, onReady: url => { base = url; } });
  const as = (identity: string) => ({ cookie: sessionCookie(identity, sessionKey(TOKEN)).split(";")[0]! });
  const get = async (query: string, identity = "web:ana") => { const reply = await fetch(`${base}/api/usage-report?${query}`, { headers: as(identity) }); return { status: reply.status, body: await reply.json() as any }; };

  assert.equal((await get("", "web:bo")).status, 403);
  const { status, body } = await get("tz=Asia/Shanghai&group=agent");
  assert.equal(status, 200);
  assert.equal(body.totals.tokens, 53);
  assert.doesNotMatch(JSON.stringify(body), /(agent|ask)-gone/);
  assert.equal(body.record.cut, false);
  const line = body.ranking.find((one: { value: string }) => one.value === "root:ask-1"), tree = (await get("root=ask-1")).body, node = tree.nodes.find((one: { parent?: string }) => !one.parent);
  assert.deepEqual([line.tokens, node.within.tokens, node.own.tokens], [42, 42, 40]);
  assert.deepEqual(tree.shared.map((one: { turn: string; tokens: number; others: number }) => [one.turn, one.tokens, one.others]), [["t4", 3, 1]], "the shared turn shows under the request this reader may see");
  assert.doesNotMatch(JSON.stringify(tree), /(agent|ask)-gone/, "and the other piece of work is a number, never a name or an id");
  assert.equal((await get(`root=ask-1&node=${encodeURIComponent(node.id)}`)).body.calls[0].tokens, 40);
  assert.equal((await get("root=ask-1&f.role=fork")).body.totals.tokens, 2);
  // The list under a turn's calls is read off the same chain (INV-3591): the same execution under the same parent as in the tree.
  const under = await (await fetch(`${base}/api/transcript?agent=${ada}&conversation=main&calls=t1`, { headers: as("web:ana") })).json() as any, fork = tree.nodes.find((one: { role: string }) => one.role === "fork");
  assert.deepEqual(under.children.map((one: any) => [one.id, one.parent, one.role, one.tokens, one.unplaced]), [[fork.id, fork.parent, "fork", 2, true]]);
  assert.deepEqual([under.calls, under.received], [[], []], "with no call detail on file the list is still the record's");
  // The same work on one time axis, by either door (INV-3592): the turn it is opened from, or the work on the usage page.
  const axis = await (await fetch(`${base}/api/transcript?agent=${ada}&conversation=main&calls=t1&timeline=1`, { headers: as("web:ana") })).json() as any, byWork = (await get("root=ask-1&timeline=1")).body;
  assert.deepEqual(axis.rows.map((one: any) => [one.id, one.depth, one.parent, one.tokens]), [[node.id, 0, undefined, 40], [fork.id, 1, node.id, 2]]);
  assert.deepEqual(byWork, axis);
  assert.deepEqual((await get("root=ask-gone&timeline=1")).body.rows, [], "and an id somebody has opens no axis");
  // And as a trajectories file (INV-3593): the same executions under the same parent; nothing is written for work that is not this reader's, and the door is an Admin's.
  const file = (await get("root=ask-1&export=atif")).body, written = file.file.trim().split("\n").map((line: string) => JSON.parse(line));
  assert.deepEqual(written.filter((line: any) => line.type === "trajectory").map((line: any) => [line.trajectory_id, line.trajectory.parent_trajectory_id]), [[node.id, undefined], [fork.id, node.id]]);
  assert.deepEqual([file.left.executions, file.left.tokens.record, file.left.noStart], [2, 42, [fork.id]]);
  assert.deepEqual([(await get("root=ask-gone&export=atif")).body, (await get("root=ask-1&export=atif", "web:bo")).status], [{ gone: true }, 403]);
  // The command asks this door with the installation's own token: it writes the file and says what was not on record, and writes nothing when the door gives none.
  const said: string[] = [], deps = { base, token: () => TOKEN, out: (line: string) => said.push(line), err: (line: string) => said.push(line) }, to = join(home, "out", "one.atif.jsonl"), none = join(home, "out", "none.atif.jsonl");
  mkdirSync(dirname(to));
  assert.deepEqual([await cmdUsageExport(["ask-1", "--out", to], deps), await cmdUsageExport(["ask-none", "--out", none], deps), await cmdUsageExport([], deps)], [0, 1, 1]);
  assert.deepEqual([readFileSync(to, "utf8").trim().split("\n").length, existsSync(none), statSync(to).mode & 0o777], [written.length, false, 0o600], "for its writer to read, and nobody else");
  // A file already there is not written over, by the same work or another.
  writeFileSync(to, "kept\n");
  assert.deepEqual([await cmdUsageExport(["ask-1", "--out", to], deps), readFileSync(to, "utf8")], [1, "kept\n"]);
  assert.match(said.join("\n"), /2 execution\(s\), 0 model call\(s\)[^\n]*0 of 42 tokens[\s\S]*no starting tool call on record[\s\S]*No piece of work ask-none that is yours to read\. Nothing was written\.[\s\S]*Usage: agentbox usage export[\s\S]*is already there\. Nothing was written\./);
  assert.deepEqual((await get("root=ask-gone")).body.nodes, [], "an id somebody has does not open it");
  assert.deepEqual([(await get("root=ask-gone")).body.gone, (await get("root=ask-gone")).body.shared], [true, []], "nor does a turn it shared with what this reader may see");
});

test("a request is its owner's and its task's to show, and a run its agent's, whoever else helped; a right taken away closes what was open", async t => {
  const home = tempDir("usage-world-"), previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous; });
  mkdirSync(dirname(scheduleLogPath()), { recursive: true });
  writeFileSync(scheduleLogPath(), `${JSON.stringify({ at: "2026-12-20T09:00:00.000Z", slug: "bob:payroll", run: "run-secret", agent: "bob", trigger: "cron", outcome: "started" })}\n`);
  // Only the helper's calls are on file, and the helper is somebody this reader may read.
  const helped = (seq: number, root: string) => ({ seq, at: "2026-12-20T10:00:00.000Z", kind: "turn", agentId: "ada", agentName: "Ada", conversation: "dm/bob", provider: "p", model: "m", round: 0, metering: "complete",
    inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, turnId: `t${seq}`, source: { root, role: "colleague", parent: { agentId: "bob", conversation: "main" } } });
  const rows = [helped(1, "ask-secret"), helped(2, "run-secret")] as unknown as UsageRecord[];
  const task = { title: "Salary review", assigneeId: "bob", requester: "p-bo", workRoot: { state: { id: "ask-secret" } } };
  const host = { scheduler: { status: async () => [{ name: "Payroll" }], keyOf: () => "bob:payroll" }, tasks: { list: () => [task] }, pendingWork: undefined,
    bus: { workAttention: { byId: (id: string) => (id === "ask-secret" ? { id, owner: "bob" } : undefined) } } } as unknown as Parameters<typeof usageWorld>[0];
  let allowed = true;
  const mayRead = (id: string) => id === "ada" || allowed;
  const get = async (query: string, who: Reader | undefined = { personId: "p-ana", known: true }) => usageReportOf(new URLSearchParams(query), { everything: () => ({ sums: [], rows, cut: false, damaged: false }) },
    await usageWorld(host, who, { agent: mayRead, task: one => mayRead(one.assigneeId!) }), {}) as any;
  const open = ["root=ask-secret", "root=run-secret", "work=routine:bob:payroll", "root=ask-secret&node=at:ada/dm/bob"], filter = "f.work=root:ask-secret&f.agent=ada";
  assert.match(JSON.stringify(await get("")), /Salary review.*Payroll|Payroll.*Salary review/);
  for (const query of open) assert.equal((await get(query)).gone, undefined, query);
  assert.deepEqual((await get(filter)).goneFilters, []);
  allowed = false;
  const after = await get("");
  assert.equal(after.totals.tokens, 10);
  assert.doesNotMatch(JSON.stringify(after), /secret|salary|payroll/i);
  for (const query of open) { const got = await get(query); assert.equal(got.gone, true, query); assert.equal(got.totals.tokens, 0); assert.doesNotMatch(JSON.stringify(got), /secret|salary|payroll/i); }
  assert.deepEqual((await get(filter)).goneFilters, ["work"], "and the page is told which filter to drop");
  const owner = await get("", { personId: "p-ana", known: true, owner: true });
  assert.match(JSON.stringify(owner.ranking), /Salary review/, "the Owner of a single machine reads all of it");
  // Work with no record left, by an agent that was removed: nobody else's to see, and the Owner's under the name it had.
  rows.push({ ...rows[0]!, seq: 3, agentId: "removed", agentName: "Old helper", turnId: "t3", source: { origin: "request", root: "ask-old", role: "colleague" } } as UsageRecord);
  assert.doesNotMatch(JSON.stringify(await get("")), /Old helper|ask-old/);
  const kept = await get("", { personId: "p-ana", known: true, owner: true });
  assert.deepEqual([kept.names.removed, kept.ranking.some((one: { value: string }) => one.value === "root:ask-old")], ["Old helper", true]);
});

test("what cannot be read in a query is left out, never an error", () => {
  assert.deepEqual(selectionOf(new URLSearchParams("from=x&to=5&tz=Nowhere/City&by=odd&f.nothing=1&f.arm=")), { to: 5, timeZone: "UTC", by: "when", filters: { arm: [""] } });
});
