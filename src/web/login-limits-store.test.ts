import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { LoginLimitsStore } from "./login-limits-store.ts";
import { ADDRESS_BACKOFF, SignInLimiter, signInGuard, type SignInRecord } from "./sign-in-limits.ts";
import { CodeAttempts } from "./code-attempts.ts";

useTempDirCleanup();

test("restart keeps delays and alert cooldown, isolates sign-in methods, then releases the lock", () => {
  const home = tempDir("login-state-");
  let now = Date.now();
  const alerts: string[] = [], audit: SignInRecord[] = [], errors: string[] = [];
  const start = () => {
    const store = new LoginLimitsStore(home, line => errors.push(line));
    const guard = signInGuard({ enabled: true, store, now: () => new Date(now), record: record => audit.push(record),
      log: () => {}, alert: door => alerts.push(door) });
    return { guard, codes: new CodeAttempts(undefined, () => now, store, seconds => guard.overallCodeLimit(seconds)) };
  };
  const attempt = { door: "invite-code", address: "192.0.2.1" } as const;
  const first = start();
  for (let i = 0; i < 6; i++) first.guard.failed(attempt, "wrong-code");
  for (let i = 0; i < 10; i++) first.codes.failed("chat:example");
  const next = start();
  assert.equal(next.codes.waitFor("chat:example"), 900);
  assert.ok(next.guard.blocked(attempt));
  assert.equal(next.guard.blocked({ ...attempt, door: "door" }), undefined);
  assert.equal(audit.at(-1)?.outcome, "limited");
  for (let i = 0; i < 6; i++) next.guard.failed({ ...attempt, address: "192.0.2.2" }, "wrong-code");
  assert.deepEqual(alerts, ["invite-code"]);
  for (let i = 0; i < 50; i++) next.codes.failed("extra:" + i);
  assert.deepEqual(alerts, ["invite-code", "all-codes"]);
  assert.equal(audit.at(-1)?.door, "all-codes");
  assert.equal(start().codes.waitFor("fresh"), 900);
  now += 16 * 60_000;
  const later = start();
  assert.equal(later.codes.waitFor("chat:example"), undefined);
  assert.equal(later.guard.blocked(attempt), undefined);
  assert.deepEqual(errors, []);
});

test("a quiet hour clears the failure count at the same instant across a restart", () => {
  const home = tempDir("login-expiry-");
  let now = Date.now();
  const open = () => new SignInLimiter(() => now, undefined, undefined, new LoginLimitsStore(home, assert.fail));
  const live = open();
  const attempt = { door: "invite-code", address: "192.0.2.1" } as const;
  for (let i = 0; i <= ADDRESS_BACKOFF.free; i++) live.failed(attempt);
  now += ADDRESS_BACKOFF.forgetMs;
  const restarted = open();
  assert.equal(live.failed(attempt), undefined);
  assert.equal(restarted.failed(attempt), undefined);
});
