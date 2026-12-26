import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("first reads include unpriced counts and writes, keep unknowns out and recover archived builds", t => {
  const home = mkdtempSync(join(tmpdir(), "cache-rounds-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const row = { at: "2026-01-01T00:00:00Z", kind: "turn", round: 0, model: "model-a", inputTokens: 20,
    cacheReadTokens: 60, cacheWriteTokens: 20, metering: "cache_unverified", reported: { cacheRead: 60 } };
  const unknown = { ...row, metering: "cache_unknown", reported: { cacheWrite: 20 }, inputTokens: 80, cacheReadTokens: 0 };
  writeFileSync(join(home, "usage.jsonl"), [
    { ...row, turnId: "a", call: "abc" }, { ...unknown, turnId: "b", call: "def", conversation: "routine/example" },
    { ...unknown, turnId: "c", reported: { cacheRead: 0, cacheWrite: 20 } },
    { ...row, turnId: "b", round: 1 }, { ...row, turnId: "b" },
    { ...row, turnId: "d", at: "2025-12-31T23:59:50Z" }, { ...row, turnId: "d" }, { ...row, rejection: "denied" }, { ...row, kind: "select" },
    { ...row, at: "2026-01-02T00:00:00Z" },
  ].map(r => JSON.stringify(r)).join("\n") + "\n{");
  writeFileSync(join(home, "turns.2026-01.jsonl"), JSON.stringify({ event: "begin", id: "a", promptChanged: ["tools"], build: { version: "1.2.3" } }));
  writeFileSync(join(home, "usage.jsonl.calls.jsonl.previous"), JSON.stringify({
    id: "abc", context: { messages: 5, reductions: [{ outcome: "summary" }] },
  }));
  writeFileSync(join(home, "usage.jsonl.calls.jsonl"), [
    { id: "def", result: { prefix: { state: "first" } } },
    { id: "other", result: { prefix: { state: "route" } } },
    { id: "abc", result: { prefix: { state: "compared", sameTurn: false, gapMs: 1020, changes: ["history"],
      common: 3, annotationAt: 1, message: { index: 4, block: 2, from: "toolResult", to: "toolResult", shorterResult: true } } } },
  ].map(r => JSON.stringify(r)).join("\n"));
  const out = execFileSync(process.execPath, [fileURLToPath(new URL("./cache-hits.mjs", import.meta.url)), "--home", home,
    "--summary", "--since", "2026-01-01", "--until", "2026-01-02"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.match(out, /First rounds .*2\/3 reads known .*66.67% .*hit 30.00% \(60\/200\).*writes 40/);
  assert.match(out, /Later rounds .*3\/3 reads known .*hit 60.00%/);
  assert.match(out, /First 1.2.3 model-a main .*hit 60.00%/);
  assert.match(out, /First unknown-build model-a routine .*hit unknown/);
  assert.match(out, /First changed=tools .*hit 60.00%/);
  assert.match(out, /First prefix=summary\+across-turns\+history\+toolResult\+shorter-result .*hit 60.00%/);
  assert.match(out, /First prefix=first .*hit unknown/);
  assert.match(out, /First prefix=no-detail .*hit 0.00%/);
  assert.doesNotMatch(out, /example|NaN|route|message #/);
  const detail = execFileSync(process.execPath, [fileURLToPath(new URL("./cache-hits.mjs", import.meta.url)), "--home", home],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.match(detail, /annotation\/wrapping #1, message #4 block #2, gap 1020ms/);
});
