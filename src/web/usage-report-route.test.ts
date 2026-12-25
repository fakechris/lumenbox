/** `GET /api/usage-report` on the real server: whose it is to read, and that what opens from a row adds up to the row (INV-3563). */

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AgentRegistry } from "../agents/registry.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { startWebServer } from "./server.ts";
import { sessionCookie, sessionKey } from "./session.ts";
import { selectionOf } from "./usage-report-route.ts";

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
    row(3, "agent-gone", "ask-gone", 8)].join("\n") + "\n");
  stop = await startWebServer({ port: 0, host: "127.0.0.1", token: TOKEN, useBox: false, onLog: () => {}, onReady: url => { base = url; } });
  const as = (identity: string) => ({ cookie: sessionCookie(identity, sessionKey(TOKEN)).split(";")[0]! });
  const get = async (query: string, identity = "web:ana") => { const reply = await fetch(`${base}/api/usage-report?${query}`, { headers: as(identity) }); return { status: reply.status, body: await reply.json() as any }; };

  assert.equal((await get("", "web:bo")).status, 403);
  const { status, body } = await get("tz=Asia/Shanghai&group=agent");
  assert.equal(status, 200);
  assert.equal(body.totals.tokens, 50);
  assert.doesNotMatch(JSON.stringify(body), /gone/);
  assert.equal(body.record.cut, false);
  const line = body.ranking.find((one: { value: string }) => one.value === "root:ask-1"), tree = (await get("root=ask-1")).body, node = tree.nodes.find((one: { parent?: string }) => !one.parent);
  assert.deepEqual([line.tokens, node.within.tokens, node.own.tokens], [42, 42, 40]);
  assert.equal((await get(`root=ask-1&node=${encodeURIComponent(node.id)}`)).body.calls[0].tokens, 40);
  assert.equal((await get("root=ask-1&f.role=fork")).body.totals.tokens, 2);
  assert.deepEqual((await get("root=ask-gone")).body.nodes, [], "an id somebody has does not open it");
});

test("what cannot be read in a query is left out, never an error", () => {
  assert.deepEqual(selectionOf(new URLSearchParams("from=x&to=5&tz=Nowhere/City&by=odd&f.nothing=1&f.arm=")), { to: 5, timeZone: "UTC", by: "when", filters: { arm: [""] } });
});
