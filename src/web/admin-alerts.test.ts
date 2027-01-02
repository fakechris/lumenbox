import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { ChannelAdapter } from "../channels/manager.ts";
import { ownAlertsRoute } from "./own-alerts-routes.ts";
import { SpendLimits, type SpendNotice } from "../host/spend-limits.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { AdminAlerts, alertLink, privateNotice } from "./admin-alerts.ts";
import { spendLimitRoute, spendRoster } from "./spend-limit-routes.ts";

useTempDirCleanup();
const calls: SpendNotice = { kind: "calls", turnId: "turn-1", calls: 61 };
const wake: SpendNotice = { kind: "wake", turnId: "turn-1", amount: 0, limit: 2, tokens: 2000000, tokenLimit: 2000000, reserved: 0 };

function fixture(organisation = false) {
  const home = tempDir("admin-alert-");
  const sent: string[] = [];
  const door: ChannelAdapter = {
    name: "demo", async start() {}, stop() {},
    async send() { sent.push("unsafe"); return undefined; },
    async sendToChat(key, text) { sent.push(key + " " + text); },
  };
  const load = () => new AdminAlerts(home, {
    people: () => [
      { id: "a", name: "Ada", role: "admin", identities: ["web:a", "demo:u123", "demo:expired"] },
      { id: "b", name: "Bob", role: "member", identities: ["demo:member"] },
    ],
    current: (_, id) => id !== "demo:expired", type: () => "dingtalk", adapter: () => door,
    incarnation: () => 1, locale: () => "zh", publicUrl: () => "https://example.org/?secret=x#other",
    turn: () => ({ at: new Date().toISOString(), conversation: "routine/sample", routineRunId: "run-123" }),
    name: () => "Example", organisation: () => organisation, log() {},
  });
  return { load, alerts: load(), sent, door };
}

test("private admin alert links to one turn and groups reminders across restart", async () => {
  const { alerts, sent, load } = fixture();
  const item = alerts.publish("unused", "agent", calls)!;
  await tick();
  assert.match(sent[0]!, /^demo:@u123 Example · 用量提醒/);
  assert.match(sent[0]!, /自动任务 sample · 运行 run-123 · 回合 turn-1/);
  assert.match(sent[0]!, /第 61 次/);
  assert.ok(sent[0]!.endsWith("https://example.org/?adminAlert=" + item.id));
  assert.doesNotMatch(JSON.stringify(alerts.view()), /u123|secret/);
  const restored = load();
  const second = restored.publish("unused", "agent", wake)!;
  assert.match(second.zh, /2,000,000/);
  assert.doesNotMatch(second.zh, /0\.00/);
  assert.equal(second.deliveries[0]?.status, "combined");
  restored.publish("unused", "agent", { ...wake, kind: "day", paused: true });
  await tick();
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /已暂停/);
  assert.doesNotMatch(sent[1]!, /仍在运行/);
});

test("no room fallback after direct delivery failure or on unsupported channels", async () => {
  const { door, sent, alerts } = fixture();
  door.sendToChat = async () => { throw Error("offline"); };
  alerts.notify("notice");
  const item = alerts.publish("unused", "agent", calls)!;
  await tick();
  assert.equal(item.deliveries[0]?.status, "unknown");
  assert.equal(await privateNotice(door, "telegram", "demo:-42", "test"), "unavailable");
  assert.equal(await privateNotice(door, "other", "demo:user", "test"), "unavailable");
  assert.deepEqual(sent, []);
  assert.equal(alertLink("https://user:password@example.org", "x"), undefined);
});

test("admin-only routing choices persist without changing budget policy", async () => {
  const { alerts, sent, load } = fixture();
  const key = alerts.own(undefined)![0]!.key;
  const limits = new SpendLimits({ rates: () => ({}), ledger: () => [], alertsOnly: () => true,
    isPaused: () => false, nameOf: id => id, notify() {}, log() {}, async pause() {}, async resume() {} });
  const route = (body: Record<string, unknown>, refused = false, method = "POST", path = "/api/agents/spend-limits") =>
    spendLimitRoute(method + " " + path, limits, {
      readJson: async () => body, refusedAdmin: () => refused, record() {},
      ...spendRoster({
        list: () => [{ id: "agent" }, { id: "private" }, { id: "hidden" }],
        tryGet: (id: string) => ({ profile: { name: "Ada", hidden: id === "hidden" } }),
      } as unknown as Parameters<typeof spendRoster>[0], id => id !== "private"),
    }, alerts);
  assert.equal((await route({}, true, "GET"))?.status, 0);
  const { agents } = (await route({}, false, "GET"))!.body as { agents: Record<string, { name?: string }> };
  assert.equal(agents.agent?.name, "Ada");
  assert.equal(agents.private?.name, undefined);
  assert.equal(agents.hidden?.name, undefined);
  const mine = (body: Record<string, unknown>, refused = false, method = "POST") => route(body, refused, method, "/api/me/alerts");
  assert.equal((await mine({ key, level: "off" }, true))?.status, 0);
  assert.equal((await mine({}, true, "GET"))?.status, 0);
  assert.equal((await mine({ key: "invalid", level: "all" }))?.status, 404);
  assert.equal((await mine({ key, level: "loud" }))?.status, 400);
  assert.deepEqual((await mine({}, false, "GET"))?.body, { chats: [{ key, door: "demo", type: "dingtalk", level: "all" }] });
  assert.deepEqual((await mine({ key, level: "limits" }))?.body, { chats: [{ key, door: "demo", type: "dingtalk", level: "limits" }] });
  assert.equal((await route({ notice: { key, level: "off" } }))?.status, 404, "the budgets no longer set who is told");
  const restored = load();
  restored.publish("", "agent", calls);
  restored.publish("", "agent", wake);
  await tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /未定价/);
  assert.equal(restored.configure(undefined, key, "off"), true);
  assert.equal(load().publish("", "agent", { ...wake, kind: "day" })?.deliveries[0]?.status, "filtered");
  assert.equal(limits.budgetMode("agent"), "alert");
  assert.equal((await route({ id: "agent", perWakeTokens: 100 }))?.status, 200);
  assert.equal((await route({ id: "agent", budgetMode: "stop" }))?.status, 200);
  assert.equal(limits.note({ agentId: "agent", agentName: "Example", turnId: "t", model: "unknown",
    inputTokens: 101, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }).kind, "hit_wake");
});

test("an interrupted private send stays unconfirmed on restart and is never replayed", async () => {
  const { alerts, load, sent } = fixture();
  const item = alerts.publish("unused", "agent", calls)!;
  // Open the durable snapshot before the channel acknowledgement reaches the writer.
  assert.equal(item.deliveries[0]?.status, "pending");
  const restored = load();
  await tick();
  assert.equal(restored.view().recent?.[0]?.deliveries[0]?.status, "unknown");
  assert.equal(sent.length, 1);
});

test("login alerts go to the administrator privately with their own details", async () => {
  const { alerts, sent } = fixture();
  const item = alerts.loginLimit("invite-code", 30)!;
  await tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /登录失败次数过多[\s\S]*invite-code[\s\S]*30 秒/);
  assert.ok(sent[0]!.endsWith("?adminAlert=" + item.id));
  assert.doesNotMatch(sent[0]!, /预算|用量|回合/);
  alerts.loginLimit("pilot-api", 2, "grant-expired");
  await tick();
  assert.match(sent[1]!, /grant-expired.*\n授权已过期/);
  assert.match(sent[1]!, /受控入口多次拒绝访问[\s\S]*pilot-api[\s\S]*正常登录不受影响/);
});

test("private links never point to the administrator's own loopback", () => {
  for (const host of ["127.0.0.1", "127.1", "localhost.", "x.localhost", "[::1]", "[::]", "0.0.0.0", "[::ffff:127.0.0.1]"]) {
    assert.equal(alertLink("http://" + host + ":17777", "item"), undefined, host);
  }
  assert.equal(alertLink("https://example.org/?token=x", "item"), "https://example.org/?adminAlert=item");
});

test("runtime reports require an admin, a readable agent and a fixed event without caller text or destination", async () => {
  const { alerts, sent, load } = fixture();
  const limits = new SpendLimits({ rates: () => ({}), ledger: () => [], alertsOnly: () => true,
    isPaused: () => false, nameOf: id => id, notify() {}, log() {}, async pause() {}, async resume() {} });
  const incident = Math.floor(Date.now() / 3600000) * 3600 - 3600;
  const body = { agentId: "agent", incident, observed: incident, phase: "opened", reason: "queue" };
  const post = (patch = {}, refused = false, service = alerts) => spendLimitRoute("POST /api/admin/runtime-alerts", limits, {
    readJson: async () => ({ ...body, ...patch }), refusedAdmin: () => refused, record() {},
    agentIds: () => ["agent"], agentName: id => id === "agent" ? "Example" : undefined,
  }, service);
  assert.equal((await post({}, true))?.status, 0);
  for (const bad of [{ agentId: "other" }, { text: "hello" }, { door: "room" }, { reason: "__proto__" },
    { observed: incident - 3600 }, { phase: "other" }, { observed: incident + 7200 }]) {
    assert.equal((await post(bad))?.status, 400);
  }
  assert.deepEqual(sent, []);
  const first = await post();
  await tick();
  assert.equal(first?.status, 200);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^demo:@u123 Example\n数据源异常.*队列/);
  const restored = load();
  const again = await post({}, false, restored);
  assert.equal((await post({ reason: "silent" }, false, restored))?.status, 409);
  assert.deepEqual(again?.body, { id: alerts.view().recent![0]!.id, statuses: ["accepted"] });
  assert.equal((await post({ phase: "recovered", observed: incident + 3600 }, false, restored))?.status, 200);
  await tick();
  assert.equal((await post({}, false, restored))?.status, 409);
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /历史缺口/);
});

test("runtime notices cannot bypass disabled channels or repeat after ambiguous delivery", async () => {
  const { alerts, sent, load, door } = fixture();
  const event = { incident: 3600, observed: 3600, phase: "opened", reason: "silent" } as const;
  const key = alerts.own(undefined)![0]!.key;
  for (const level of ["off", "limits"] as const) {
    alerts.configure(undefined, key, level);
    assert.equal(alerts.runtime("agent", event), undefined);
  }
  alerts.configure(undefined, key, "all");
  let attempts = 0;
  door.sendToChat = async () => { attempts++; throw Error("unknown"); };
  alerts.runtime("agent", event);
  await tick();
  assert.equal(load().runtime("agent", event)?.deliveries[0]?.status, "unknown");
  assert.equal(attempts, 1);
  assert.deepEqual(sent, []);
});

test("in an organisation an Admin reads and sets only the alerts sent to their own chats, and an alert says where the console has the budgets", async () => {
  const home = tempDir("own-alerts-"), sent: string[] = [], acts: unknown[] = [];
  const admin = (id: string) => ({ id, name: id, role: "admin", identities: [`ding:${id}`, `web:${id}`] });
  const alerts = new AdminAlerts(home, {
    people: () => [admin("ana"), admin("bob"), { ...admin("cat"), role: "driver" }], current: () => true, type: () => "dingtalk", incarnation: () => 1,
    locale: () => "en", publicUrl: () => undefined, turn: () => undefined, name: id => id, organisation: () => true, log() {},
    adapter: () => ({ name: "ding", async start() {}, stop() {}, async send() { return undefined; }, async sendToChat(chat: string, text: string) { sent.push(`${chat} ${text}`); } }),
  });
  const ask = (method: string, self: string | undefined, body: Record<string, unknown> = {}) => ownAlertsRoute(`${method} /api/me/alerts`, alerts,
    { readJson: async () => body, refusedAdmin: () => false, record: act => { acts.push(act); }, ...(self === undefined ? {} : { self }) });
  const chats = async (self: string | undefined) => ((await ask("GET", self))!.body as { chats: { key: string; level: string }[] }).chats;
  const [anas] = await chats("web:ana"), [bobs] = await chats("ding:bob");
  assert.notEqual(anas!.key, bobs!.key);
  assert.equal((await chats("web:ana")).length, 1, "a browser sign-in is no chat to send to");
  assert.deepEqual(await chats(undefined), [], "nobody signed in has none");
  assert.equal((await ask("POST", "web:ana", { key: bobs!.key, level: "off" }))!.status, 404, "another Admin's alerts are theirs to choose");
  assert.equal(acts.length, 0);
  assert.equal((await ask("POST", "web:ana", { key: anas!.key, level: "off" }))!.status, 200);
  assert.deepEqual(acts, [{ act: "alerts.level", subject: anas!.key.slice(0, 8), after: "off" }]);
  assert.equal((await chats("ding:bob"))[0]!.level, "all");
  alerts.publish("unused", "agent", wake);
  await tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^ding:@bob /);
  assert.match(sent[0]!, /Admin console → Invitations & access → Budgets & policies · /);
});
