import { test } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { browserKey, browserPublicKey } from "./browser-key.ts";
import { BrowserConsent, signAction } from "../protocol/browser-consent.ts";

useTempDirCleanup();

test("one signed grant covers one exact browser request on one daemon boot", () => {
  const home = tempDir("browser-sign-");
  const secret = browserKey(home), pub = browserPublicKey(home);
  assert.equal(statSync(join(home, "browser-consent.pem")).mode & 0o077, 0);
  const gate = new BrowserConsent("a", pub);
  const request = { op: "act", action: "click", ref: "e3", display: 2, snapshot: "s1" } as const;
  assert.ok(gate.consume(request));
  const approved = { ...request, confirmed: true, approvedFinding: "grant" };
  assert.ok(!gate.consume(approved));
  assert.ok(!gate.consume({ ...request, inputApproval: {} as never }));
  const wire = signAction(approved, "a", secret, 1);
  assert.ok(!new BrowserConsent("b", pub).consume(wire, 2));
  assert.ok(!new BrowserConsent("a").consume(wire, 2));
  assert.ok(!new BrowserConsent("a", browserPublicKey(tempDir("other-"))).consume(wire, 2));
  for (const change of [{ display: 1 }, { ref: "e4" }, { snapshot: "s2" }, { text: "x" }, { approvedFinding: "new" }]) {
    assert.ok(!gate.consume({ ...wire, ...change }, 2));
  }
  assert.ok(gate.consume(JSON.parse(JSON.stringify(wire)), 2));
  assert.ok(!gate.consume(wire, 3));
  assert.ok(!gate.consume(signAction(approved, "a", secret, 1), 60_001));
});

test("an embedded host cannot provision or sign even with a legacy key on disk", () => {
  const old = process.env.AGENTBOX_HOST_ENABLED;
  const home = tempDir("embedded-sign-");
  try {
    process.env.AGENTBOX_HOST_ENABLED = "0";
    const pub = browserPublicKey(home);
    const signed = signAction({ op: "act", action: "click", confirmed: true }, "boot", browserKey(home));
    process.env.AGENTBOX_HOST_ENABLED = "1";
    assert.equal(browserPublicKey(home), "");
    assert.throws(() => browserKey(home), /separate host/);
    assert.equal(new BrowserConsent("boot", browserPublicKey(home)).consume(signed), false);
    assert.ok(new BrowserConsent("boot", pub).consume(signed));
  } finally {
    if (old === undefined) delete process.env.AGENTBOX_HOST_ENABLED;
    else process.env.AGENTBOX_HOST_ENABLED = old;
  }
});
