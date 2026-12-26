import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once, EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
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
