import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { ChannelAdapter } from "../channels/manager.ts";
import { SpendLimits, type SpendNotice } from "../host/spend-limits.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { AdminAlerts, alertLink, privateNotice } from "./admin-alerts.ts";
import { spendLimitRoute, spendRoster } from "./spend-limit-routes.ts";

useTempDirCleanup();
const calls: SpendNotice = { kind: "calls", turnId: "turn-1", calls: 61 };
const wake: SpendNotice = { kind: "wake", turnId: "turn-1", amount: 0, limit: 2, tokens: 2000000, tokenLimit: 2000000, reserved: 0 };

function fixture() {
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
    name: () => "Example", log() {},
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
  const key = alerts.view().targets![0]!.key;
  const limits = new SpendLimits({ rates: () => ({}), ledger: () => [], alertsOnly: () => true,
    isPaused: () => false, nameOf: id => id, notify() {}, log() {}, async pause() {}, async resume() {} });
  const route = (body: Record<string, unknown>, refused = false, method = "POST") =>
    spendLimitRoute(method + " /api/agents/spend-limits", limits, {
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
  assert.equal((await route({ notice: { key, level: "off" } }, true))?.status, 0);
  assert.equal((await route({ notice: { key: "invalid", level: "all" } }))?.status, 400);
  assert.equal((await route({ notice: { key, level: "limits" } }))?.status, 200);
  const restored = load();
  restored.publish("", "agent", calls);
  restored.publish("", "agent", wake);
  await tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /未定价/);
  assert.equal(restored.configure(key, "off"), true);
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
  alerts.loginLimit("pilot-api", 2);
  await tick();
  assert.match(sent[1]!, /受控入口多次拒绝访问[\s\S]*pilot-api[\s\S]*正常登录不受影响/);
});
