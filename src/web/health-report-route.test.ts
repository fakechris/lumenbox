/** `GET /api/health-report` on the real server: whose it is to read, and that it counts what the ledgers beside it say (docs/136). */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { AgentRegistry } from "../agents/registry.ts";
import { turnLedgerPath } from "../host/resume.ts";
import { scheduleLogPath } from "../host/schedule.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { healthSelectionOf } from "./health-report-route.ts";
import { startWebServer } from "./server.ts";
import { sessionCookie, sessionKey } from "./session.ts";

useTempDirCleanup();

const TOKEN = "health-report-t0k", DAY = 86_400_000;

test("the report is an Admin's and adds up every ledger; an agent they may not read stays in the totals without a name", async t => {
  const home = tempDir("health-report-route-"), previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined, base = "";
  t.after(() => { stop?.(); if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous; });
  writeFileSync(join(home, "principals.json"), JSON.stringify({ installation: { mode: "organisation" },
    principals: [{ id: "p-ana", name: "Ana", role: "admin", identities: ["web:ana"] }, { id: "p-bo", name: "Bo", role: "driver", identities: ["web:bo"] }] }));
  const registry = new AgentRegistry(join(home, "agents")), ada = registry.create({ name: "Ada", boxId: registry.box.id }).id, now = Date.now();
  const at = (seconds: number) => new Date(now - 3_600_000 + seconds * 1000).toISOString();
  const write = (path: string, rows: object[]) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, rows.map(row => `${JSON.stringify(row)}\n`).join("")); };
  const turn = (id: string, agentId: string, outcome: object) => [{ id, event: "begin", agentId, conversation: "main", about: "x", at: at(0) }, { id, event: "end", at: at(30), how: "x", outcome }];
  write(turnLedgerPath(), [...turn("t1", ada, { how: "completed", as: "done" }), ...turn("t2", "agent-gone", { how: "failed", class: "timeout", error: "secret words" })]);
  write(join(home, "policy.jsonl"), [{ at: at(1), agentId: ada, tool: "bash", kind: "approval-requested", id: "a1" }, { at: at(61), agentId: ada, tool: "bash", kind: "approval-granted", id: "a1" }]);
  write(scheduleLogPath(), [{ at: at(0), slug: "gone-payroll", agent: "agent-gone", run: "r1", event: "started" }, { at: at(9), slug: "gone-payroll", agent: "agent-gone", run: "r1", event: "finished", result: "partial", ms: 9_000 }]);
  write(join(home, "usage.jsonl.calls.jsonl"), [{ id: "c1", at: now - 3_600_000, agentId: "agent-gone", provider: "p", model: "m" }, { id: "c1", result: { status: "completed", firstTextMs: 900, durationMs: 2_000 } },
    { id: "c1", tool: { use: "u1", name: "payroll_lookup" } }, { id: "c1", tool: { use: "u1", name: "payroll_lookup", status: "failed", ms: 5 } }]);
  stop = await startWebServer({ port: 0, host: "127.0.0.1", token: TOKEN, useBox: false, onLog: () => {}, onReady: url => { base = url; } });
  const get = async (query: string, identity = "web:ana") => {
    const reply = await fetch(`${base}/api/health-report?${query}`, { headers: { cookie: sessionCookie(identity, sessionKey(TOKEN)).split(";")[0]! } });
    return { status: reply.status, body: await reply.json() as any };
  };

  assert.equal((await get("", "web:bo")).status, 403);
  const { status, body } = await get("tz=Asia/Shanghai");
  assert.equal(status, 200);
  assert.deepEqual([body.turns.total, body.turns.finished, body.turns.failed, body.turns.time.n], [2, 1, 1, 2]);
  assert.deepEqual([body.waits.all.total, body.waits.all.answered, body.routines.all.partial, body.calls.firstText.n, body.tools.all.failed], [1, 1, 1, 1, 1]);
  assert.equal(body.timeZone, "Asia/Shanghai");
  assert.deepEqual([body.record.cut, body.record.damaged], [false, false]);
  assert.doesNotMatch(JSON.stringify(body), /agent-gone|payroll|secret words/);
  assert.equal((await get(`f.agent=${ada}`)).body.turns.total, 1);
  const hidden = (await get("f.agent=agent-gone")).body;
  assert.deepEqual([hidden.gone, hidden.turns.total], [true, 0]);
});

test("a window is a week unless it is said, and never longer than the page asks for", () => {
  const now = Date.parse("2026-12-25T00:00:00Z"), of = (query: string) => healthSelectionOf(new URLSearchParams(query), now);
  assert.deepEqual(of("tz=Nowhere/City"), { from: now - 7 * DAY, timeZone: "UTC" });
  assert.equal(of("from=1e18").from, now);
  assert.deepEqual(of(`from=5&to=9&f.agent=ada&f.model=m`), { from: now - 92 * DAY, to: 9, timeZone: "UTC", agent: "ada" });
});
