/**
 * Every Admin act on the real server is written before it takes effect, and refused when it cannot be (docs/111 §3,
 * §7; INV-2313). For valid changes: with `administration.jsonl` unwritable the route answers `503 admin-ledger-failed`
 * and no file in the installation's home changed; with it writable the act has its line, saying who, at which role,
 * from where — and no line holds a key, a secret's value, a token or a knowledge entry's text.
 *
 * The same for a credential's mint: with `tokens.jsonl` unwritable no side-door token, client token, pairing code
 * or node credential is made. People's acts are people-routes.test.ts's; personal computers' personal-box-routes.test.ts's.
 */
import { enableTestInvites } from "../testing/invite-fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Orchestrator } from "../host/orchestrator.ts";
import { startWebServer } from "./server.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { attachedBox } from "../box/boxes.ts";
import { sessionCookie, sessionKey } from "./session.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const TOKEN = "admin-acts-t0k";
/** Values the test sends that no line may hold. */
const KEY = "sk-admin-acts-model-key-0123456789", SUPERVISOR_KEY = "sk-admin-acts-supervisor-0123456789", TYPESAFE = "tsk-admin-acts-typesafe-0123";
const VAULT_VALUE = "vault-value-admin-acts-0123456789", CHANNEL_SECRET = "channel-secret-admin-acts-0123", KNOWLEDGE = "the guests' private answer text";

/** Every file under the home and a digest of it: what "nothing changed" is checked against. */
function snapshot(home: string, skip: (path: string) => boolean): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name), rel = relative(home, path);
      if (skip(rel)) continue;
      if (statSync(path).isDirectory()) walk(path);
      else out.set(rel, createHash("sha256").update(readFileSync(path)).digest("hex"));
    }
  };
  walk(home);
  return out;
}

test("Admin acts precede valid effects; a missing AskSecret is refused before an act (INV-2313)", async t => {
  const home = tempDir("agentbox-admin-acts-");
  enableTestInvites(home);
  const previous = { home: process.env.AGENTBOX_HOME, url: process.env.AGENTBOX_PUBLIC_URL };
  process.env.AGENTBOX_HOME = home;
  delete process.env.AGENTBOX_PUBLIC_URL; // set by the public-url case below, which the pairing code then needs
  let stop: (() => void) | undefined;
  t.after(() => {
    stop?.();
    if (previous.home === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous.home;
    if (previous.url === undefined) delete process.env.AGENTBOX_PUBLIC_URL; else process.env.AGENTBOX_PUBLIC_URL = previous.url;
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(join(home, "principals.json"), JSON.stringify({
    principals: [{ id: "p-ana", name: "Ana", role: "admin", identities: ["web:ana"] }, { id: "p-bo", name: "Bo", role: "driver", identities: ["web:bo"] }],
    installation: { mode: "organisation" },
  }));
  const registry = new AgentRegistry(join(home, "agents"));
  writeFileSync(join(home, "spare.token"), "spare-box-token\n");
  registry.attachBox(attachedBox({ name: "spare", baseUrl: "http://127.0.0.1:9/", tokenFile: join(home, "spare.token") }));
  const agent = registry.create({ name: "Ada", boxId: registry.box.id }).id;
  let base = "";
  // Resume starts a notification turn without waiting for it. Let its real writes settle
  // before measuring the next refused request against the whole home (INV-3577).
  const prompts = t.mock.method(Orchestrator.prototype, "prompt");
  const settleResume = async () => {
    const calls = prompts.mock.calls.filter(call => call.arguments[1].includes('source="pause"'));
    assert.ok(calls.length > 0, "resuming the member delivered a notification");
    await Promise.allSettled(calls.map(call => call.result));
    prompts.mock.resetCalls();
  };
  stop = await startWebServer({ port: 0, host: "127.0.0.1", token: TOKEN, useBox: false, onLog: () => {}, onReady: url => { base = url; } });

  const operator = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
  const ana = { "content-type": "application/json", cookie: sessionCookie("web:ana", sessionKey(TOKEN)).split(";")[0]! };
  const bo = { "content-type": "application/json", cookie: sessionCookie("web:bo", sessionKey(TOKEN)).split(";")[0]! };
  const post = async (path: string, body: unknown, headers: Record<string, string> = operator) => {
    const reply = await fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: reply.status, body: (await reply.json().catch(() => ({}))) as Record<string, unknown> };
  };
  const ledger = join(home, "administration.jsonl"), tokens = join(home, "tokens.jsonl");
  const lines = () => existsSync(ledger) ? readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as Record<string, string>) : [];
  const promptKey = ((await (await fetch(`${base}/api/prompt-parts`, { headers: operator })).json()) as { parts: { key: string }[] }).parts[0]!.key;

  assert.equal((await post("/api/channels/public-url", { publicUrl: "https://org.example.test" }, ana)).status, 200);
  const incident = Math.floor(Date.now() / 3600000) * 3600;
  const runtimeBody = { agentId: agent, incident, observed: incident, phase: "opened", reason: "silent" };
  assert.equal((await post("/api/admin/runtime-alerts", runtimeBody, bo)).status, 403);
  assert.equal((await post("/api/admin/runtime-alerts", runtimeBody, operator)).status, 409, "no private admin destinations");
  assert.equal(lines().at(-1)?.act, "runtime.notice");
  const organisationSettingsResponse = await fetch(`${base}/api/channels`, { headers: ana });
  const organisationSettings = await organisationSettingsResponse.json() as { organisationDiscoveryQr?: { link?: string; qrSvg?: string } };
  assert.equal(organisationSettingsResponse.status, 200);
  assert.equal(organisationSettings.organisationDiscoveryQr?.link, "lumenbox://org#server=https%3A%2F%2Forg.example.test");
  assert.match(organisationSettings.organisationDiscoveryQr?.qrSvg ?? "", /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.equal((await fetch(`${base}/api/channels`, { headers: bo })).status, 403, "only an Admin can read the organization distribution QR");

  // Files the server writes on its own while a request is in flight (the client API's change feed, logs): not an act's effect.
  const background = (rel: string) => rel === "administration.jsonl" || rel === "tokens.jsonl" || /\.unwritten$|changes\.jsonl|\.log$|activity/.test(rel);
  // A revoking act (admin-ledger.ts `revokes`) takes effect with its line unwritten, and the line follows when it can (INV-2337).
  const cases: { route: string; body: unknown; act: string; headers?: Record<string, string>; revoking?: true; preflight?: { status: number; code: string } }[] = [
    { route: "/api/channels/records", body: { id: "door1", type: "feishu", appId: "cli_admin_acts", appSecret: CHANNEL_SECRET }, act: "channel.save" },
    { route: "/api/channels/public-url", body: { publicUrl: "https://elsewhere.example" }, act: "channel.public-url" },
    { route: "/api/connectors/connect", body: { provider: "github", clientId: "id", clientSecret: CHANNEL_SECRET, grant: agent }, act: "connector.connect" },
    { route: "/api/quotas", body: { personalBoxQuota: 2, personBoxQuotas: { "p-bo": 3 } }, act: "quota.default" },
    { route: "/api/config", body: { provider: "anthropic", key: KEY }, act: "model.settings" },
    { route: "/api/jev", body: { key: TYPESAFE }, act: "model.decision-settings" },
    { route: "/api/provider/fallbacks", body: { names: [] }, act: "model.fallbacks" },
    { route: "/api/supervision/key", body: { provider: "openai", key: SUPERVISOR_KEY }, act: "supervision.key" },
    { route: "/api/supervision/settings", body: {}, act: "supervision.settings" },
    { route: "/api/agents/spend-limits", body: { id: agent, perDay: 5 }, act: "spend.limits" },
    { route: "/api/agents/spend-limits", body: { id: agent, budgetMode: "stop" }, act: "spend.limits" },
    { route: "/api/agents/spend-limits", body: { id: agent, operating: "stops" }, act: "spend.operating" },
    { route: "/api/agents/spend-limits", body: { ceiling: { perAgentBudgetTokens: 5000000 } }, act: "spend.ceiling" },
    { route: "/api/agents/push-budget", body: { id: agent, perDay: 2 }, act: "spend.push-budget" },
    { route: "/api/long-work", body: { effort: "lean" }, act: "spend.long-work" },
    { route: "/api/agents/pause", body: { id: agent, reason: "looking" }, act: "agent.pause" },
    { route: "/api/agents/resume", body: { id: agent }, act: "agent.resume" },
    { route: "/api/scopes", body: { scopes: [{ name: "payroll", secretIds: ["PAYROLL"] }] }, act: "policy.scope-save" },
    { route: "/api/bundles/attach", body: { box: registry.box.id, bundle: "none" }, act: "policy.bundle-attach" },
    { route: "/api/rules/reload", body: {}, act: "policy.rules-reload" },
    { route: "/api/vault", body: { id: "PAYROLL", value: VAULT_VALUE, grants: [{ holder: agent }] }, act: "vault.save" },
    { route: "/api/secrets/requests/answer", body: { id: "req-1", value: VAULT_VALUE }, act: "vault.answer", preflight: { status: 404, code: "request-not-pending" } },
    { route: "/api/vault/remove", body: { id: "PAYROLL" }, act: "vault.remove" },
    { route: "/api/prompt-parts", body: { key: promptKey, decision: "keep" }, act: "prompt.part" },
    { route: "/api/memory/team-review/setting", body: { on: true }, act: "memory.team-review-setting" },
    { route: "/api/memory/team-review/decide", body: { writer: agent, version: "v-none", decision: "approved" }, act: "memory.team-review" },
    { route: "/api/guests/answers", body: { id: agent, mode: "guests" }, act: "guest.answers" },
    { route: "/api/guests/cap", body: { perGroupPerDay: 3 }, act: "guest.cap" },
    { route: "/api/guests/window", body: { exchanges: 2, minutes: 5 }, act: "guest.window" },
    { route: "/api/guests/collections", body: { name: "Pricing" }, act: "guest.collection-add" },
    { route: "/api/guests/ticks", body: { id: agent, collections: [] }, act: "guest.ticks" },
    { route: "/api/guests/knowledge", body: { title: "Opening hours", text: KNOWLEDGE }, act: "guest.knowledge-add" },
    { route: "/api/guests/knowledge/remove", body: { id: "entry-none" }, act: "guest.knowledge-remove" },
    { route: "/api/guests/hold", body: { door: "door1", chatKey: "chat-1", hold: true }, act: "guest.hold" },
    { route: "/api/installation/merge", body: { decline: true, digest: "d-none" }, act: "installation.merge-declined" },
    { route: "/api/installation/name", body: { name: "Studio Mac" }, act: "installation.rename" },
    { route: "/api/boxes/attach", body: { name: "lab", baseUrl: "http://127.0.0.1:9/", token: "attached-box-token-0123" }, act: "box.attach" },
    { route: "/api/boxes/update", body: { name: "spare", members: "everyone" }, act: "box.update" },
    { route: "/api/boxes/revoke", body: { box: "spare" }, act: "box.revoke", revoking: true },
    { route: "/api/boxes/detach", body: { name: "spare" }, act: "box.detach" },
    { route: "/api/channels/records/remove", body: { id: "door1" }, act: "channel.remove" },
  ];
  const notice = async () => ((await (await fetch(`${base}/api/people`, { headers: operator })).json()) as { ledger: { failing?: unknown; pending: number } }).ledger;
  for (const { route, body, act, headers, revoking, preflight } of cases) {
    rmSync(ledger, { force: true }); mkdirSync(ledger); // appending to a directory fails, as a full or read-only disk does
    if (revoking) {
      const taken = await post(route, body, headers);
      assert.equal(taken.status, 200, `${route} takes access away though its line cannot be written yet: ${JSON.stringify(taken.body)}`);
      assert.equal((await notice()).pending, 1, "and the People pane says one line waits");
      rmSync(ledger, { recursive: true });
      assert.deepEqual(await notice(), { pending: 0, lost: 0 }, "written once it can be; the notice is gone");
      const line = lines().find(entry => entry.act === act);
      assert.ok(line?.recordedLate !== undefined && String(line.at) <= line.recordedLate, `${route}: written late, with when it happened`);
      writeFileSync(join(home, `${act}.line`), JSON.stringify(line));
      continue;
    }
    const before = snapshot(home, background);
    const refused = await post(route, body, headers);
    if (preflight !== undefined) {
      assert.deepEqual([refused.status, refused.body.code], [preflight.status, preflight.code], `${route} is rejected before an act`);
      assert.deepEqual(snapshot(home, background), before, `${route}: nothing changed`);
      rmSync(ledger, { recursive: true });
      continue;
    }
    assert.deepEqual([refused.status, refused.body.code], [503, "admin-ledger-failed"], `${route} is refused when its line cannot be written`);
    assert.deepEqual(snapshot(home, background), before, `${route}: nothing changed`);
    rmSync(ledger, { recursive: true });
    const done = await post(route, body, headers);
    if (act === "agent.resume") await settleResume();
    assert.notEqual(done.status, 503, `${route}: ${JSON.stringify(done.body)}`);
    const line = lines().find(entry => entry.act === act);
    assert.ok(line, `${route} wrote ${act}`);
    assert.deepEqual([line.by, line.role, line.address], ["operator", "admin", "127.0.0.1"], `${route}: who, at which role, from where`);
    writeFileSync(join(home, `${act}.line`), JSON.stringify(line)); // kept for the scan below, outside the ledger the next case resets
  }
  // A bulk disposal (INV-2366): its preview changes nothing; its apply is refused with nothing changed while its line cannot be written.
  const inventory = (await (await fetch(`${base}/api/work-management?section=members`, { headers: operator })).json()) as { rows: { key: string; agentId?: string }[] };
  const member = inventory.rows.find(row => row.agentId === agent)!;
  const preview = (await post("/api/work-management/preview", { choices: [{ key: member.key, action: "pause" }] })).body as { token: string };
  rmSync(ledger, { force: true }); mkdirSync(ledger);
  const unchanged = snapshot(home, background);
  const disposal = await post("/api/work-management/apply", { token: preview.token, operationId: "op-admin-acts-1" });
  assert.deepEqual([disposal.status, disposal.body.code], [503, "admin-ledger-failed"], "a bulk disposal is refused when its line cannot be written");
  assert.deepEqual(snapshot(home, background), unchanged, "nothing barred, nobody paused");
  rmSync(ledger, { recursive: true });
  assert.equal((await post("/api/work-management/apply", { token: preview.token, operationId: "op-admin-acts-1" })).status, 200);
  const disposed = lines().find(entry => entry.act === "work.dispose") as unknown as { by: string; role: string; address: string; items: { kind: string; action: string }[] };
  assert.deepEqual([disposed.by, disposed.role, disposed.address, disposed.items], ["operator", "admin", "127.0.0.1", [{ kind: "member", title: "Ada", agent, action: "pause" }]]);
  assert.ok(lines().some(entry => entry.act === "work.dispose-result"), "and what came of it");
  await post("/api/agents/resume", { id: agent });
  await settleResume();

  const written = readdirSync(home).filter(name => name.endsWith(".line")).map(name => readFileSync(join(home, name), "utf8")).join("\n");
  for (const value of [TOKEN, KEY, SUPERVISOR_KEY, TYPESAFE, VAULT_VALUE, CHANNEL_SECRET, KNOWLEDGE, "attached-box-token-0123", "spare-box-token"])
    assert.ok(!written.includes(value), `no line holds ${value.slice(0, 12)}…`);
  assert.match(written, /"subject":"ANTHROPIC_API_KEY|"subject":"provider, ANTHROPIC_API_KEY/, "a key by its variable's name");
  assert.match(written, /"subject":"PAYROLL","after":/, "a secret by its name and who may use it");

  // A credential's mint: with tokens.jsonl unwritable nothing is made, and every mint route says so. A revocation is made.
  const held = (await post("/api/mcp/tokens", { label: "old laptop" }, ana)).body as { token: string; createdAt: string };
  const side = () => fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${held.token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal((await side()).status, 200);
  rmSync(tokens, { force: true }); mkdirSync(tokens);
  assert.equal((await post("/api/mcp/tokens/revoke", { createdAt: held.createdAt }, ana)).status, 200, "a token is revoked though its line waits");
  assert.equal((await side()).status, 401, "and stops working at once");
  const before = snapshot(home, background);
  for (const [route, body, headers] of [
    ["/api/mcp/tokens", { label: "IDE" }, ana],
    ["/api/client-tokens", { kind: "personal", label: "script", scopes: ["agents:read"] }, ana],
    ["/api/devices/pairing", {}, ana],
    ["/api/nodes/enrol", { name: "lab-node" }, ana],
    ["/api/channels/invite", { role: "driver" }, operator],
  ] as const) {
    const refused = await post(route, body, headers);
    assert.deepEqual([refused.status, refused.body.code], [503, "admin-ledger-failed"], `${route}: no credential without its line`);
  }
  assert.deepEqual(snapshot(home, background), before, "no token, device, code or node was made");
  rmSync(tokens, { recursive: true });
  assert.equal((await notice()).pending, 0, "the revocation's line is written once the file takes writes");
  assert.match(readFileSync(tokens, "utf8"), /"event":"revoked","kind":"side-door".*"recordedLate"/);
  assert.equal((await post("/api/mcp/tokens", { label: "IDE" }, ana)).status, 200, "and once it can be written, one is");
  assert.match(readFileSync(tokens, "utf8"), /"event":"minted","kind":"side-door"/);
});
