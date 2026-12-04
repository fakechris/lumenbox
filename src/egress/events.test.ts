/**
 * The network event log: written by the relay, read by box and by time.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NetworkEventLog, filterEvents, summariseEvents } from "./events.ts";

const at = (h: number) => `2026-09-11T${String(h).padStart(2, "0")}:00:00.000Z`;

test("events are queried by box and time range, newest first, refusals on request", () => {
  const dir = tempDir("agentbox-netevents-");
  try {
    const log = new NetworkEventLog(join(dir, "network-events.jsonl"));
    assert.deepEqual(log.query(), { events: [], total: 0 }, "no file is no events");
    log.append({ at: at(9), box: "agentbox", host: "api.search.test", port: 443, allowed: true, attribution: "unattributed" });
    log.append({ at: at(10), box: "grok", host: "vendor.test", port: 443, allowed: false, attribution: "unattributed", reason: "not allowed" });
    log.append({ at: at(11), box: "agentbox", host: "evil.test", port: 80, allowed: false, attribution: "unattributed", reason: "not allowed" });
    log.append({ at: at(12), box: "unknown", host: "x.test", port: 443, allowed: false, attribution: "unattributed", reason: "unauthorized" });
    // A torn line in the file costs that line, not the query.
    writeFileSync(join(dir, "network-events.jsonl"), "{torn\n", { flag: "a" });

    const all = log.query();
    assert.equal(all.total, 4);
    assert.deepEqual(all.events.map(e => e.host), ["x.test", "evil.test", "vendor.test", "api.search.test"], "newest first");
    assert.deepEqual(log.query({ box: "agentbox" }).events.map(e => e.host), ["evil.test", "api.search.test"]);
    assert.deepEqual(log.query({ from: at(10), to: at(11) }).events.map(e => e.host), ["evil.test", "vendor.test"]);
    assert.deepEqual(log.query({ refused: true, limit: 2 }).events.map(e => e.host), ["x.test", "evil.test"]);
    assert.equal(log.query({ refused: true, limit: 2 }).total, 3, "total counts the match, the limit cuts the page");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the summary says per box what was allowed, what was refused, and which hosts", () => {
  const events = filterEvents(
    [
      { at: at(1), box: "grok", host: "a.test", port: 443, allowed: true, attribution: "unattributed" },
      { at: at(2), box: "grok", host: "b.test", port: 443, allowed: false, attribution: "unattributed", reason: "not allowed" },
      { at: at(3), box: "grok", host: "b.test", port: 443, allowed: false, attribution: "unattributed", reason: "not allowed" },
      { at: at(4), box: "agentbox", host: "c.test", port: 80, allowed: true, attribution: "unattributed" },
    ],
    {}
  );
  assert.deepEqual(summariseEvents(events), [
    { box: "grok", allowed: 1, refused: 2, refusedHosts: ["b.test:443"] },
    { box: "agentbox", allowed: 1, refused: 0, refusedHosts: [] },
  ]);
});

// ── by call (INV-784) ─────────────────────────────────────────────────────────────
import { egressDeniedBlock } from "./events.ts";
import type { NetworkEvent } from "./relay.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("events are queried by agent, turn and tool call, and a line written before attribution reads as unattributed", () => {
  const dir = tempDir("agentbox-netevents-");
  try {
    const path = join(dir, "network-events.jsonl");
    const log = new NetworkEventLog(path);
    log.append({ at: at(9), box: "agentbox", host: "a.test", port: 443, allowed: true, attribution: "call", agentId: "ada", turnId: "t-1", toolUseId: "toolu_1" });
    log.append({ at: at(10), box: "agentbox", host: "b.test", port: 443, allowed: false, reason: "not allowed", attribution: "call", agentId: "ada", turnId: "t-1", toolUseId: "toolu_2", jobId: "job-0123abcd" });
    log.append({ at: at(11), box: "agentbox", host: "c.test", port: 443, allowed: true, attribution: "call", agentId: "bob", turnId: "t-2", toolUseId: "toolu_3" });
    writeFileSync(path, `${JSON.stringify({ at: at(12), box: "agentbox", host: "old.test", port: 80, allowed: true })}\n`, { flag: "a" });

    assert.deepEqual(log.query({ turn: "t-1" }).events.map(e => e.host), ["b.test", "a.test"]);
    assert.deepEqual(log.query({ agent: "bob" }).events.map(e => e.host), ["c.test"]);
    assert.deepEqual(log.query({ toolUse: "toolu_2", refused: true }).events.map(e => e.jobId), ["job-0123abcd"]);
    const old = log.query().events.find(e => e.host === "old.test");
    assert.equal(old?.attribution, "unattributed");
    assert.equal(old?.agentId, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the refusal block names each host:port once with its rule, oldest first, caps the lines, and is nothing when nothing was refused (INV-1345)", () => {
  const event = (host: string, allowed: boolean, extra: Partial<NetworkEvent> = {}, second = 1) => ({ at: at(second), box: "b", host, port: 443, allowed, attribution: "unattributed" as const, ...extra });
  assert.equal(egressDeniedBlock([event("a.test", true)]), undefined);
  const block = egressDeniedBlock([
    event("b.test", false, { reason: "not allowed" }, 2),
    event("a.test", false, { reason: "hard-denied", detail: "cloud metadata address" }, 1),
    event("b.test", false, { reason: "not allowed" }, 3),
    event("c.test", true, {}, 4),
  ])!;
  const lines = block.split("\n");
  assert.equal(lines[0], "<egress_denied>");
  assert.equal(lines[1], "a.test:443 — hard-denied: cloud metadata address");
  assert.equal(lines[2], "b.test:443 — not allowed (outside this box's allow list)");
  assert.equal(lines[3], "</egress_denied>");
  assert.match(lines[4]!, /agentbox egress --allow/, "the next step is named");
  assert.doesNotMatch(block, /token/i);
  const many = ["h1", "h2", "h3"].map(host => event(host, false, { reason: "not allowed" }));
  assert.deepEqual(egressDeniedBlock(many, 2)!.split("\n").slice(1, 4), ["h1:443 — not allowed (outside this box's allow list)", "h2:443 — not allowed (outside this box's allow list)", "+1 more"]);
});

test("the event file rotates once past its cap, keeping one previous generation (INV-1224)", async () => {
  const { mkdtempSync, existsSync, readFileSync, rmSync, statSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { NetworkEventLog } = await import("./events.ts");
  const dir = tempDir("agentbox-network-events-");
  try {
    const path = join(dir, "network-events.jsonl");
    const log = new NetworkEventLog(path, 400);
    const event = (n: number) => ({ at: `2026-10-20T00:00:${String(n).padStart(2, "0")}.000Z`, box: "b", host: "example.com", port: 443, allowed: true, attribution: "unattributed" as const });
    for (let n = 0; n < 12; n++) log.append(event(n));
    assert.ok(existsSync(`${path}.1`), "the full file was rotated aside");
    // The cap is checked before each append, so a file is at most the cap plus one line.
    assert.ok(statSync(path).size < 400 + 200, "and a fresh one started");
    assert.ok(statSync(`${path}.1`).size >= 400, "what was rotated aside was a full window");
    assert.ok(readFileSync(path, "utf8").includes('"2026-10-20T00:00:11.000Z"'), "the newest line is in the current file");
    for (let n = 12; n < 30; n++) log.append(event(n));
    assert.ok(statSync(`${path}.1`).size < 400 + 200, "one generation only: the .1 is replaced, not appended to");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
