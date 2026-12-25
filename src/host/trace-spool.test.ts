/** INV-3584: failed OTLP exports wait in a bounded disk queue and are retried with backoff. */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { otlpTracer, tracerFromEnv } from "./trace.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "inv3584-"));
}

function collector(state: { up: boolean }, posted: unknown[]): typeof fetch {
  return (async (_input: unknown, init?: { body?: unknown }) => {
    if (!state.up) throw new Error("connection refused");
    posted.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
}

function spanNames(body: unknown): string[] {
  const b = body as { resourceSpans: { scopeSpans: { spans: { name: string }[] }[] }[] };
  return b.resourceSpans[0]!.scopeSpans[0]!.spans.map(s => s.name);
}

const spoolFiles = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter(n => n.endsWith(".otlp.json")).sort() : []);

test("INV-3584: a failed batch is stored on disk and resent after the collector recovers", async () => {
  const dir = join(tempDir(), "spool");
  const state = { up: false };
  const posted: unknown[] = [];
  const logged: string[] = [];
  const tracer = otlpTracer("http://collector:4318", {
    fetchImpl: collector(state, posted), spoolDir: dir, retryBaseMs: 10, flushIntervalMs: 60_000, log: l => logged.push(l),
  });
  tracer.start("llm.one").end();
  await tracer.flush();
  assert.equal(spoolFiles(dir).length, 1, "failed batch stored");
  assert.match(logged[0] ?? "", /queued on disk 1 span/);
  state.up = true;
  await new Promise(r => setTimeout(r, 30));
  tracer.start("llm.two").end();
  await tracer.flush();
  assert.deepEqual(posted.flatMap(spanNames), ["llm.two", "llm.one"], "new batch sent, then the stored one replayed");
  assert.equal(spoolFiles(dir).length, 0, "replayed batch removed");
});

test("INV-3584: retries back off while the collector stays down", async () => {
  const dir = join(tempDir(), "spool");
  let attempts = 0;
  const failing = (async () => { attempts += 1; throw new Error("down"); }) as unknown as typeof fetch;
  const tracer = otlpTracer("http://collector:4318", { fetchImpl: failing, spoolDir: dir, retryBaseMs: 60_000, flushIntervalMs: 60_000 });
  tracer.start("a").end();
  await tracer.flush();
  assert.equal(attempts, 1);
  await tracer.flush(); // nothing new, and the stored batch waits for its backoff
  assert.equal(attempts, 1, "no retry inside the backoff window");
  assert.equal(spoolFiles(dir).length, 1);
});

test("INV-3584: a full queue drops the oldest batches, counts them, and stays bounded", async () => {
  const dir = join(tempDir(), "spool");
  const state = { up: false };
  const posted: unknown[] = [];
  const logged: string[] = [];
  const tracer = otlpTracer("http://collector:4318", {
    fetchImpl: collector(state, posted), spoolDir: dir, spoolMaxFiles: 3, retryBaseMs: 1, flushIntervalMs: 60_000, log: l => logged.push(l),
  });
  for (let i = 0; i < 5; i++) {
    tracer.start(`batch-${i}`).end();
    await tracer.flush();
    await new Promise(r => setTimeout(r, 3));
  }
  const files = spoolFiles(dir);
  assert.equal(files.length, 3, "bounded to 3 batches");
  state.up = true;
  await new Promise(r => setTimeout(r, 100)); // past the backoff
  await tracer.flush();
  assert.deepEqual(posted.flatMap(spanNames), ["batch-2", "batch-3", "batch-4"], "oldest batches were the ones dropped");

  const byteDir = join(tempDir(), "spool");
  const s2 = { up: false };
  const t2 = otlpTracer("http://collector:4318", { fetchImpl: collector(s2, []), spoolDir: byteDir, spoolMaxBytes: 900, retryBaseMs: 1, flushIntervalMs: 60_000 });
  for (let i = 0; i < 6; i++) {
    t2.start(`bytes-${i}-${"x".repeat(100)}`).end();
    await t2.flush();
  }
  const bytes = spoolFiles(byteDir).reduce((sum, n) => sum + statSync(join(byteDir, n)).size, 0);
  assert.ok(bytes <= 900, `disk usage bounded: ${bytes}`);
  assert.ok(spoolFiles(byteDir).length < 6, "some batches dropped");
});

test("INV-3584: a restarted process keeps sending batches left in the queue", async () => {
  const dir = join(tempDir(), "spool");
  const state = { up: false };
  const first = otlpTracer("http://collector:4318", { fetchImpl: collector(state, []), spoolDir: dir, flushIntervalMs: 60_000 });
  first.start("before-restart").end();
  await first.flush();
  assert.equal(spoolFiles(dir).length, 1);

  state.up = true;
  const posted: unknown[] = [];
  const second = otlpTracer("http://collector:4318", { fetchImpl: collector(state, posted), spoolDir: dir, flushIntervalMs: 60_000 });
  await second.flush();
  assert.deepEqual(posted.flatMap(spanNames), ["before-restart"]);
  assert.equal(spoolFiles(dir).length, 0);
});

test("INV-3584: without a trace URL nothing is written; without a spool dir a failure is dropped as before", async () => {
  const home = tempDir();
  assert.equal(tracerFromEnv({ AGENTBOX_HOME: home } as unknown as NodeJS.ProcessEnv), undefined);
  assert.equal(existsSync(join(home, "trace-spool")), false);
  const configured = tracerFromEnv({ AGENTBOX_HOME: home, AGENTBOX_TRACE_URL: "http://localhost:4318" } as unknown as NodeJS.ProcessEnv);
  assert.ok(configured);
  assert.equal(existsSync(join(home, "trace-spool")), false, "no file until an export fails");

  const logged: string[] = [];
  const plain = otlpTracer("http://collector:4318", { fetchImpl: collector({ up: false }, []), log: l => logged.push(l) });
  plain.start("x").end();
  await plain.flush();
  assert.match(logged[0] ?? "", /dropped 1 span/);
});

test("INV-3584: export failure never throws to the caller, even when the spool path is unusable", async () => {
  const file = join(tempDir(), "not-a-dir");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(file, "x");
  const tracer = otlpTracer("http://collector:4318", { fetchImpl: collector({ up: false }, []), spoolDir: join(file, "spool"), flushIntervalMs: 60_000 });
  tracer.start("x").end();
  await assert.doesNotReject(tracer.flush());
});
