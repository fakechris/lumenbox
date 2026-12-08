/**
 * Stopping a piece of work while its agent is mid-turn, as somebody who is not an admin (INV-2741, docs/121 §6).
 *
 * The page asked for the cancellation preview and, refused it, dropped the task on the board instead. Dropping a task
 * whose conversation is busy leaves its root alone (task-attention.ts), so the turn ran on after "Stopped". The real
 * server, a driver's own session and a model that never answers: the driver's stop must end the running turn.
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const KEYS = ["AGENTBOX_HOME", "ANTHROPIC_API_KEY", "AGENTBOX_BASE_URL", "AGENTBOX_API_KEY", "AGENTBOX_PROVIDER", "AGENTBOX_UI_TOKEN", "AGENTBOX_NO_TOKEN"] as const;

test("a driver's Stop on a work whose turn is running interrupts that turn and ends the work (INV-2741)", { timeout: 20_000 }, async t => {
  // The model: every request is held until the client goes away, so a turn is running for as long as nobody stops it.
  const asked: { aborted: boolean }[] = [];
  const model = createServer((req, res) => {
    const row = { aborted: false };
    asked.push(row);
    req.resume();
    res.on("close", () => { row.aborted = true; });
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(() => { model.closeAllConnections(); model.close(); });
  const home = tempDir("work-stop-");
  const previous = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, { AGENTBOX_HOME: home, AGENTBOX_PROVIDER: "custom", AGENTBOX_BASE_URL: `http://127.0.0.1:${(model.address() as { port: number }).port}`, AGENTBOX_API_KEY: "fixture-not-real" });
  const { Principals } = await import("./principals.ts");
  const { AgentRegistry } = await import("../agents/registry.ts");
  const { TaskStore } = await import("./tasks.ts");
  const { startWebServer } = await import("../web/server.ts");
  const { conversationIdOf } = await import("../web/client-api/conversations.ts");
  const { makeSession, sessionKey, SESSION_COOKIE } = await import("../web/session.ts");
  mkdirSync(join(home, "agents"), { recursive: true });
  new Principals().save([
    { id: "ann", name: "Ann", role: "admin", identities: ["ding:ann"] },
    { id: "dee", name: "Dee", role: "driver", identities: ["ding:dee"] },
    { id: "vic", name: "Vic", role: "viewer", identities: ["ding:vic"] },
    { id: "pat", name: "Pat", role: "driver", identities: ["ding:pat"] },
  ]);
  const ada = new AgentRegistry(join(home, "agents")).create({ name: "Ada" });
  let base = "";
  const stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "t0k", useBox: false, onLog: () => {}, onReady: url => { base = url; } });
  t.after(() => { stop(); for (const key of KEYS) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; } });
  const as = (identity: string) => ({ cookie: `${SESSION_COOKIE}=${encodeURIComponent(makeSession(identity, sessionKey("t0k"), 0, Math.floor(Date.now() / 1000)))}`, "content-type": "application/json" });
  const dee = as("ding:dee"), vic = as("ding:vic"), pat = as("ding:pat");
  const until = async (what: string, ok: () => boolean) => {
    for (let i = 0; i < 200 && !ok(); i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(ok(), what);
  };

  assert.equal((await fetch(`${base}/api/prompt`, { method: "POST", headers: dee, body: JSON.stringify({ agent: ada.id, text: "Write the quarterly report", messageId: "report-1" }) })).status, 202);
  await until("the turn reached the model", () => asked.length === 1);
  const task = new TaskStore(join(home, "tasks.jsonl")).list()[0]!;
  assert.ok(task.workRoot, "the request was admitted as work");

  // Somebody who may only watch is not shown what stopping would cut off, and cannot stop it.
  assert.equal((await fetch(`${base}/api/work-control/preview?taskId=${task.id}`, { headers: vic })).status, 403);
  // Nor is another driver who did not ask for it: the board would not let them drop it either.
  assert.equal((await fetch(`${base}/api/work-control/preview?taskId=${task.id}`, { headers: pat })).status, 403);

  // The driver gets the same preview an admin would: the running turn is on it.
  const answer = await fetch(`${base}/api/work-control/preview?taskId=${task.id}`, { headers: dee });
  const preview = await answer.json() as { token?: string; resources?: { kind: string }[] };
  assert.equal(answer.status, 200, JSON.stringify(preview));
  assert.ok(preview.resources?.some(row => row.kind === "turn"), "the running turn is on the preview");
  const ended = await fetch(`${base}/api/work-control/cancel`, { method: "POST", headers: dee, body: JSON.stringify({ taskId: task.id, token: preview.token }) });
  assert.equal(ended.status, 200, await ended.clone().text());
  await until("the running turn was interrupted", () => asked[0]!.aborted);
  const after = new TaskStore(join(home, "tasks.jsonl")).get(task.id)!;
  assert.equal(after.status, "dropped");
  assert.ok(after.workRoot?.cancellation, "the work is cancelled, not only the card");
  const followUp = await fetch(`${base}/api/prompt`, {
    method: "POST", headers: dee, body: JSON.stringify({ agent: ada.id, text: "Continue", messageId: "report-continue" }),
  });
  const refusal = await followUp.text();
  assert.equal(followUp.status, 409, refusal);
  assert.equal(JSON.parse(refusal).code, "goal-resume-stopped");
  const tokenResponse = await fetch(`${base}/api/client-tokens`, {
    method: "POST", headers: { authorization: "Bearer t0k", "content-type": "application/json" },
    body: JSON.stringify({ label: "test client", principalId: "dee", expiresInDays: 1, scopes: ["chat:write"] }),
  });
  const { token } = await tokenResponse.json() as { token?: string };
  assert.equal(tokenResponse.status, 200);
  const clientPaths = [`/conversations/${conversationIdOf(ada.id, "main")}/messages`, "/conversations"];
  for (const [index, path] of clientPaths.entries()) {
    const client = await fetch(`${base}/api/v1${path}`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "accept-language": "en" },
      body: JSON.stringify({ agentId: path === "/conversations" ? ada.id : undefined, clientMessageId: `report-continue-v1-${index}`, text: "Continue" }),
    });
    const rejected = await client.json() as { code: string; error: string; requestId: string };
    assert.equal(client.status, 409, JSON.stringify(rejected));
    assert.equal(rejected.code, "goal-resume-stopped");
    assert.match(rejected.error, /was stopped/);
    assert.ok(rejected.requestId);
  }
  assert.equal(new TaskStore(join(home, "tasks.jsonl")).list().length, 1, "Continue did not open another task");
  assert.equal(asked.length, 1, "nothing ran again after the stop");
});
