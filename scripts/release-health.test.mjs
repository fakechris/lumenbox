import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once, EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { journeys, measure, pageJourneys } from "../electron/journeys.cjs";
import desktop from "../electron/release-health.cjs";
import { collector, openStore } from "./release-health.mjs";

const release = { os: "macos", version: "0.5.11", build: "123", osMajor: 15, channel: "stable" };
function android(overrides = {}) {
  return { schema: 1, id: randomUUID(), platform: "android", version: "0.5.11", build: "123", osMajor: 35,
    channel: "standard", startup: "ready", session: "clean", anr: false, safeMode: false, ...overrides };
}

test("isolate releases and channels, exclude unknowns, group stacks and alert on a bad build", t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const stackHash = "a".repeat(64);
  for (let i = 0; i < 20; i++) {
    assert.equal(store.record(android(i < 2 ? { startup: "failed", session: "crash", anr: true, stackHash } : {})), 204);
    store.record(android({ version: "0.5.10" }));
  }
  store.record(android({ startup: "unknown", session: "unknown", anr: null }));
  store.record(android({ channel: "gms" }));
  store.record(android({ osMajor: 33 }));
  store.record(android({ build: "124" }));
  store.record(android({ platform: "ios", channel: "testflight", osMajor: 18, anr: null }));
  store.record(android({ ...release, platform: "desktop", anr: null }));
  const report = store.summary();
  assert.equal(report.length, 7);
  const group = report.find(g => g.total === 21);
  assert.deepEqual(group.startupFailure, { count: 2, denominator: 20, unknown: 1, rate: 0.1 });
  assert.deepEqual(group.anr, group.startupFailure);
  assert.equal(group.crashFree.rate, 0.9);
  assert.equal(group.stacks[stackHash], 2);
  assert.deepEqual(group.alerts, ["startupFailure", "crashFree", "anr"]);
  assert.equal(report.filter(g => g.alerts.length).length, 1);
  assert.equal(report.filter(g => g.anr === undefined).length, 2);
});

test("write-only collector authenticates, rejects unapproved data and deduplicates retries", async t => {
  const store = openStore(":memory:");
  const token = randomUUID();
  const server = collector(store, token).listen(0, "127.0.0.1");
  t.after(() => { server.close(); store.close(); });
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/v1/release-health`;
  async function write(event, key = token) {
    return (await fetch(url, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(event) })).status;
  }
  const event = android();
  assert.equal(await write(event, "wrong"), 401);
  assert.equal(await write(android({ text: "x".repeat(2050) })), 413);
  for (const bad of [{ screenshot: true }, { path: "/private" }, { version: "text" }, { build: 123 }, { stackHash: "error" },
    { channel: "testflight" }, { platform: "ios", channel: "appstore" }, { platform: ["android"] }, { session: "error" }]) {
    assert.equal(await write(android(bad)), 400);
  }
  assert.equal(await write(event), 204);
  assert.equal(await write(Object.fromEntries(Object.entries(event).reverse())), 204);
  assert.equal(await write({ ...event, session: "crash" }), 409);
  assert.equal(store.summary()[0].total, 1);
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "release-health-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, "release-health.json") };
}

test("a scheduled check signals a regression after collector restart", t => {
  const db = join(fixture(t).dir, "reports.db");
  const store = openStore(db);
  for (let i = 0; i < 20; i++) store.record(android({ startup: i === 0 ? "failed" : "ready", anr: null }));
  store.close();
  const check = spawnSync(process.execPath, ["scripts/release-health.mjs", "report", db], { encoding: "utf8" });
  assert.equal(check.status, 2, check.stderr);
  const [report] = JSON.parse(check.stdout);
  assert.deepEqual(report.alerts, ["startupFailure"]);
  assert.equal(report.anr.rate, null);
});

test("two incomplete starts disable GPU before ready; successful load resets protection even with diagnostics off", t => {
  const { dir, file } = fixture(t);
  const app = Object.assign(new EventEmitter(), { getPath: () => dir, disableHardwareAcceleration: t.mock.fn() });
  const runtime = Object.assign(new EventEmitter(), { getSystemVersion: () => "15.1", platform: "darwin" });
  const launch = () => desktop.startHealth(app, { LUMENBOX_HEALTH: "off" }, runtime);
  launch();
  launch().failed();
  const recovery = launch();
  assert.equal(recovery.safeMode, true);
  assert.equal(app.disableHardwareAcceleration.mock.callCount(), 1);
  recovery.ready();
  assert.equal(launch().safeMode, false);
  assert.equal(existsSync(file), false);
});

test("send tracing needs separate consent and a valid outbound policy", t => {
  const app = Object.assign(new EventEmitter(), { getPath: () => fixture(t).dir, disableHardwareAcceleration() {} });
  const runtime = Object.assign(new EventEmitter(), { getSystemVersion: () => "15.1", platform: "darwin" });
  const launch = env => desktop.startHealth(app, env, runtime).traceSends;
  const config = { LUMENBOX_HEALTH: "self-hosted", LUMENBOX_HEALTH_ORIGIN: "https://example.org", LUMENBOX_HEALTH_TOKEN: randomUUID() };
  assert.equal(launch({ LUMENBOX_SEND_TRACE: "1" }), false);
  assert.equal(launch({ ...config }), false);
  assert.equal(launch({ ...config, LUMENBOX_SEND_TRACE: "1" }), true);
});

test("local by default, only submit a prior opted-in terminal record to its own collector", t => {
  const { dir, file } = fixture(t);
  const send = t.mock.fn(async () => ({ status: 204 }));
  const launch = config => desktop.begin(dir, config, release, send);
  const local = launch(desktop.policy({}));
  local.ready();
  local.quit();
  const env = { LUMENBOX_HEALTH: "self-hosted", LUMENBOX_HEALTH_ORIGIN: "https://example.org", LUMENBOX_HEALTH_TOKEN: randomUUID() };
  assert.equal(desktop.policy({ ...env, LUMENBOX_HEALTH_ORIGIN: "http://example.org" }).mode, "off");
  const config = desktop.policy(env);
  assert.equal(env.LUMENBOX_HEALTH_TOKEN, undefined);
  const first = launch(config);
  assert.equal(send.mock.callCount(), 0);
  first.crash({ stack: "Error: secret\n    at run (/private/alice/electron/main.cjs:14:7)" });
  first.quit();
  const next = launch(config);
  assert.equal(send.mock.callCount(), 1);
  const [endpoint, request] = send.mock.calls[0].arguments;
  assert.equal(endpoint, "https://example.org/v1/release-health");
  assert.equal(request.redirect, "error");
  const report = JSON.parse(request.body);
  assert.equal(report.session, "crash");
  assert.equal(report.startup, "failed");
  assert.match(report.stackHash, /^[a-f0-9]{64}$/);
  next.crash({ stack: "Error: different\n    at run (/other/electron/main.cjs:14:7)" });
  const saved = readFileSync(file, "utf8");
  assert.equal(JSON.parse(saved).current.stackHash, report.stackHash);
  assert.doesNotMatch(saved, /secret|private|alice|different|https:/);
  assert.ok(!saved.includes(config.token));
  launch({ ...config, endpoint: "https://other.example.org/v1/release-health" });
  launch({ mode: "off" });
  assert.equal(send.mock.callCount(), 1);
  assert.equal(existsSync(file), false);
});

test("journeys: one attempt per retry, terminal-first replay, isolated channels and safe outcomes", async t => {
  const store = openStore(":memory:");
  const token = randomUUID();
  const server = collector(store, token).listen(0, "127.0.0.1");
  t.after(() => { server.close(); store.close(); });
  await once(server, "listening");
  const write = async (record, key = token) => (await fetch(`http://127.0.0.1:${server.address().port}/v1/journeys`, {
    method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify(record),
  })).status;
  const start = { schema: 1, id: randomUUID(), platform: "android", channel: "gms", osMajor: 35, version: "1.0", build: "2",
    event: "notification", outcome: "started", code: "none", duration: "none" };
  assert.equal(await write(start, "bad"), 401);
  for (const bad of [{ event: "other" }, { channel: "standard" }, { channel: "dev" }, { text: "secret" }, { outcome: "failure" },
    { code: "raw" }, { duration: 2 }, { id: "person" }, { event: ["login"] }, { outcome: "success", duration: "lt1s", code: "auth" }]) {
    assert.equal(await write({ ...start, ...bad }), 400);
  }
  for (const event of ["notification", "login", "share", "first_reply"]) {
    const attempt = { ...start, event, id: randomUUID() };
    const failed = { ...attempt, outcome: "failure", code: "network", duration: "1to5s" };
    const retry = { ...attempt, id: randomUUID() };
    const success = { ...retry, outcome: "success", duration: "lt1s" };
    for (const record of [attempt, failed, failed, success, retry, { ...attempt, id: randomUUID(), outcome: "interrupted", code: "abandoned", duration: "ge120s" },
      { ...attempt, id: randomUUID() }]) assert.equal(await write(record), 204);
    assert.equal(await write({ ...failed, code: "other" }), 409);
    assert.equal(await write({ ...attempt, build: "3" }), 409);
  }
  for (const group of store.journeys()) {
    assert.equal(group.attempts, 4);
    assert.equal(group.successRate, 0.25);
    assert.equal(group.pending, 1);
    assert.deepEqual(group.durations, { success: { lt1s: 1 }, failure: { "1to5s": 1 }, interrupted: { ge120s: 1 } });
    assert.deepEqual(group.codes, { network: 1, abandoned: 1 });
  }
  assert.equal(await write({ ...start, event: "login", channel: "standard" }), 204);
  assert.equal(await write({ ...start, id: randomUUID(), event: "login", platform: "ios", channel: "testflight" }), 204);
  assert.equal(store.journeys().length, 6);
  assert.equal(store.summary().length, 0);
});

test("desktop journals only fixed fields; cancellation, failures, boundaries and off preserve operations", async t => {
  const { dir } = fixture(t);
  let now = 0;
  const file = join(dir, "journeys.json");
  const start = journeys(dir, { mode: "local" }, release, assert.fail, () => now);
  assert.equal(await measure(start, "login", () => undefined), undefined);
  assert.equal(await measure(start, "login", () => { now += 1000; return "secret"; }), "secret");
  await assert.rejects(measure(start, "notification", () => { now += 5000; throw new Error("private"); }), /private/);
  const send = pageJourneys(start);
  send(1, "share", "started");
  now += 30000;
  send(1, "share", "success", "none");
  send(1, "share", "failure", "other");
  send(2, "first_reply", "started");
  now += 120000;
  send(2, "first_reply", "failure", "network");
  send(3, "private", "started");
  const raw = readFileSync(file, "utf8");
  assert.doesNotMatch(raw, /secret|private/);
  assert.deepEqual(JSON.parse(raw).rows.map(({ record }) => [record.outcome, record.duration, record.code]), [
    ["interrupted", "lt1s", "cancelled"], ["success", "1to5s", "none"], ["failure", "5to30s", "other"],
    ["success", "30to120s", "none"], ["failure", "ge120s", "network"],
  ]);
  const off = journeys(dir, { mode: "off" }, release, assert.fail);
  assert.equal(await measure(off, "notification", () => true), true);
  assert.equal(existsSync(file), false);
});

test("offline attempts resume only under the same authorization; never backfill local records", async t => {
  const { dir } = fixture(t);
  const config = { mode: "self-hosted", endpoint: "https://example.org/v1/release-health", token: randomUUID() };
  const sent = [];
  const online = async (endpoint, request) => {
    assert.equal(endpoint, "https://example.org/v1/journeys");
    assert.equal(request.redirect, "error");
    sent.push(JSON.parse(request.body));
    return { status: 204 };
  };
  journeys(dir, { mode: "local" }, release, assert.fail)("share")("success");
  const start = journeys(dir, config, release, async () => { throw new Error("offline"); });
  start("login")("success");
  journeys(dir, config, release, online);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.map(x => x.event), ["login"]);
  assert.equal(sent[0].outcome, "success");
  journeys(dir, config, release, online);
  journeys(dir, config, release, async () => ({ status: 503 }))("share")("success");
  journeys(dir, { ...config, token: randomUUID() }, release, online);
  assert.equal(sent.length, 1);
});
