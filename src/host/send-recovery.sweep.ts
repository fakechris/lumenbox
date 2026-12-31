import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { sendBoundary } from "./testing/send-boundary.ts";

useTempDirCleanup();

for (const cut of ["before", "after"]) {
  test(`SIGKILL ${cut} recipient acceptance: no receipt, no automatic second send, independent work continues`, async () => {
    const root = tempDir("send-boundary-");
    const child = fileURLToPath(new URL("./testing/send-crash.ts", import.meta.url));
    const result = spawnSync(process.execPath, ["--experimental-transform-types", child, root, cut], {
      env: { ...process.env, AGENTBOX_HOME: root }, encoding: "utf8", timeout: 10_000,
    });
    assert.equal(result.signal, "SIGKILL", result.error?.message ?? result.stderr);
    const next = sendBoundary(root);
    assert.equal(next.recovery.preview("original")?.phase, "unknown");
    next.open("independent");
    await next.recovery.sweep();
    const again = sendBoundary(root).recovery;
    await again.sweep();
    assert.equal(again.preview("original")?.phase, "unknown");
    assert.equal(again.preview("independent")?.phase, "sent");
    assert.equal(readFileSync(join(root, "recipient"), "utf8"), cut === "before" ? "independent\n" : "original\nindependent\n");
  });
}
