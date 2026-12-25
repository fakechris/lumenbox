/** `GET /api/spend`: an Admin's totals are whole, and what they may not read in them has no name (INV-3567). */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { AgentRegistry } from "../agents/registry.ts";
import { scheduleLogPath } from "../host/schedule.ts";
import type { Task } from "../host/tasks.ts";
import type { UsageRecord } from "../host/usage.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { startWebServer } from "./server.ts";
import { sessionCookie, sessionKey } from "./session.ts";
import { spendResponse } from "./spend-route.ts";
import { workSources } from "./work-source.ts";

useTempDirCleanup();

const row = (seq: number, agentId: string, tokens: number) => ({ seq, at: "2026-12-20T10:00:00.000Z", kind: "turn", agentId, agentName: `name-of-${agentId}`, conversation: "main", provider: "p", model: "m", round: 0,
  metering: "complete", inputTokens: tokens, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, turnId: `t${seq}`, workId: `w-${agentId}`, box: `box-of-${agentId}`, door: `door-of-${agentId}` });

/** A home with one agent and one that is gone, and a server on it. */
async function serve(t: { after: (run: () => void) => void }, principals: object, helped: (ada: string) => object[] = () => []) {
  const home = tempDir("spend-route-"), previous = process.env.AGENTBOX_HOME, token = "spend-t0k";
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined, base = "";
  t.after(() => { stop?.(); if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous; });
  writeFileSync(join(home, "principals.json"), JSON.stringify(principals));
  const registry = new AgentRegistry(join(home, "agents")), ada = registry.create({ name: "Ada", boxId: registry.box.id }).id;
  writeFileSync(join(home, "usage.jsonl"), `${[row(1, ada, 40), row(2, "gone", 60), ...helped(ada)].map(one => JSON.stringify(one)).join("\n")}\n`);
  mkdirSync(dirname(scheduleLogPath()), { recursive: true });
  writeFileSync(scheduleLogPath(), [ada, "gone"].map(agent => `${JSON.stringify({ at: "2026-12-20T09:00:00.000Z", slug: `${agent}:daily`, run: `w-${agent}`, agent, trigger: "cron", outcome: "started" })}\n`).join(""));
  stop = await startWebServer({ port: 0, host: "127.0.0.1", token, useBox: false, onLog: () => {}, onReady: url => { base = url; } });
  const ask = async (identity: string, path: string, body?: object) => {
    const reply = await fetch(base + path, { method: body ? "POST" : "GET", headers: { cookie: sessionCookie(identity, sessionKey(token)).split(";")[0]!, "content-type": "application/json", origin: base }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: reply.status, body: await reply.json() as any };
  };
  return { ada, ask };
}

test("an Admin reads the whole total, their own tasks, and nothing that names what is not theirs", async t => {
  const { ada, ask } = await serve(t, { installation: { mode: "organisation" },
    principals: [{ id: "p-ana", name: "Ana", role: "admin", identities: ["web:ana"] }, { id: "p-bo", name: "Bo", role: "driver", identities: ["web:bo"] }] });
  const secret = (await ask("web:bo", "/api/tasks", { title: "PRIVATE-TITLE" })).body.task.id, own = (await ask("web:ana", "/api/tasks", { title: "Ana's own" })).body.task.id;
  assert.equal((await ask("web:bo", "/api/spend")).status, 403);
  const { body } = await ask("web:ana", "/api/spend");
  assert.equal(body.report.totals.inputTokens, 100);
  assert.deepEqual(body.tasks.map((task: { id: string }) => task.id), [own]);
  assert.equal(body.tasksRestricted.n, 1);
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE-TITLE|of-gone/);
  assert.match(JSON.stringify(body), new RegExp(`name-of-${ada}`), "what they may read keeps its name");
  assert.equal((await ask("web:ana", `/api/spend?task=${own}`)).body.task.title, "Ana's own");
  const refused = await ask("web:ana", `/api/spend?task=${secret}`), none = await ask("web:ana", "/api/spend?task=t999");
  assert.deepEqual([refused.status, refused.body.code, Object.keys(refused.body)], [none.status, none.body.code, Object.keys(none.body)]);
  assert.equal((await ask("web:ana", "/api/spend?work=w-gone")).body.report.records, 0);
  assert.equal((await ask("web:ana", `/api/spend?work=w-${ada}`)).body.report.records, 1);
});

test("a colleague one may read does not open the work they helped with: whose it is decides, and unknown is nobody's to open", async t => {
  const { ada, ask } = await serve(t, { installation: { mode: "organisation" }, principals: [{ id: "p-ana", name: "Ana", role: "admin", identities: ["web:ana"] }] },
    id => [{ ...row(3, id, 40), workId: "w-gone" }, { ...row(4, id, 5), workId: "w-nobody-knows" }]);
  for (const work of ["w-gone", "w-nobody-knows", "w-never-was"]) {
    const { report } = (await ask("web:ana", `/api/spend?work=${work}`)).body;
    assert.deepEqual([report.records, report.totals.inputTokens], [0, 0], work);
  }
  assert.equal((await ask("web:ana", `/api/spend?work=w-${ada}`)).body.report.totals.inputTokens, 40);
  assert.equal((await ask("web:ana", "/api/spend")).body.report.totals.inputTokens, 145, "the total still has all of it");

  // A request is its owner's and its task's: both must be readable.
  const source = (owner: string, assigneeId: string) => workSources({ bus: { workAttention: { byId: () => ({ owner }) } }, tasks: { list: () => [{ assigneeId, workRoot: { state: { id: "ask" } } }] } } as never,
    { agent: id => id === "ada", task: task => task.assigneeId === "ada" })("ask")?.mayRead;
  assert.deepEqual([source("ada", "ada"), source("bob", "ada"), source("ada", "bob")], [true, false, false]);
});

test("the Owner of a single machine reads all of it, also an agent that was removed", async t => {
  const { ask } = await serve(t, { installation: { mode: "single-machine", ownerId: "p-ana" }, principals: [{ id: "p-ana", name: "Ana", role: "admin", identities: ["web:ana"] }] });
  const { body } = await ask("web:ana", "/api/spend");
  assert.match(JSON.stringify(body), /name-of-gone/);
  assert.equal(body.tasksRestricted, undefined);
  assert.equal((await ask("web:ana", "/api/spend?work=w-gone")).body.report.records, 1);
});

test("the tasks left out say what they used in the same window as the total", () => {
  const task = (id: string, run: string) => ({ id, title: `title-${id}`, status: "open", history: [{ run }] }) as unknown as Task, tasks = [task("a", "t1"), task("b", "t2")];
  const got = (query: string) => spendResponse(new URL(`http://x/api/spend${query}`), { since: () => [row(1, "ada", 40), row(2, "bob", 60)] as unknown as UsageRecord[], compacted: () => false },
    { list: () => tasks, get: (id: string) => tasks.find(one => one.id === id) }, { m: { inputPerM: 1, outputPerM: 1 } }, { agent: id => id === "ada", task: one => one.id === "a", work: () => false, hidden: "Not yours" }).body as any;
  const body = got("");
  assert.deepEqual([body.tasks[0].totals.inputTokens, body.tasksRestricted.n, body.tasksRestricted.totals.inputTokens, body.report.totals.inputTokens], [40, 1, 60, 100]);
  assert.deepEqual(body.report.byAgent.map((one: { agent: string }) => one.agent).sort(), ["Not yours", "name-of-ada"]);
  assert.equal(got("?day=2020-01-01").tasksRestricted.totals.inputTokens, 0);
});
