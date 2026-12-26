/** INV-3584: failed OTLP exports wait in a bounded disk queue and are retried with backoff. */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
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

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test("INV-3584: the timer resends spooled batches while idle, with no new spans and no manual flush", async () => {
  const dir = join(tempDir(), "spool");
  const state = { up: false };
  const first = otlpTracer("http://collector:4318", { fetchImpl: collector(state, []), spoolDir: dir, flushIntervalMs: 60_000 });
  first.start("left-on-disk").end();
  await first.flush();
  assert.equal(spoolFiles(dir).length, 1);

  // Restart while the collector is still down, then it recovers and nothing new is traced.
  const posted: unknown[] = [];
  otlpTracer("http://collector:4318", { fetchImpl: collector(state, posted), spoolDir: dir, retryBaseMs: 20, flushIntervalMs: 25 });
  await sleep(80);
  assert.equal(posted.length, 0, "still down: nothing delivered");
  assert.equal(spoolFiles(dir).length, 1);
  state.up = true;
  for (let i = 0; i < 40 && spoolFiles(dir).length > 0; i++) await sleep(25);
  assert.deepEqual(posted.flatMap(spanNames), ["left-on-disk"], "timer drained the disk queue while idle");
  assert.equal(spoolFiles(dir).length, 0);
});

test("INV-3584: a stored batch the collector rejects with 400 is dropped and does not block the next batch", async () => {
  const dir = join(tempDir(), "spool");
  const state = { up: false };
  const writer = otlpTracer("http://collector:4318", { fetchImpl: collector(state, []), spoolDir: dir, retryBaseMs: 1, flushIntervalMs: 60_000 });
  writer.start("bad").end();
  await writer.flush();
  await sleep(3);
  writer.start("good").end();
  await writer.flush();
  assert.equal(spoolFiles(dir).length, 2);

  const posted: unknown[] = [];
  const logged: string[] = [];
  const rejecting = (async (_input: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body));
    if (spanNames(body).includes("bad")) return new Response(null, { status: 400 });
    posted.push(body);
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
  const reader = otlpTracer("http://collector:4318", { fetchImpl: rejecting, spoolDir: dir, retryBaseMs: 1, flushIntervalMs: 60_000, log: l => logged.push(l) });
  await reader.flush();
  assert.deepEqual(posted.flatMap(spanNames), ["good"], "the batch behind the rejected one was sent");
  assert.equal(spoolFiles(dir).length, 0, "rejected batch removed");
  assert.ok(logged.some(l => /dropped 1 stored trace batch, rejected permanently: collector returned 400/.test(l)), logged.join("\n"));
});

test("INV-3584: 429, 408 and 5xx stay queued for retry", async () => {
  for (const status of [429, 408, 503]) {
    const dir = join(tempDir(), "spool");
    const failing = (async () => new Response(null, { status })) as unknown as typeof fetch;
    const tracer = otlpTracer("http://collector:4318", { fetchImpl: failing, spoolDir: dir, retryBaseMs: 60_000, flushIntervalMs: 60_000 });
    tracer.start(`retry-${status}`).end();
    await tracer.flush();
    assert.equal(spoolFiles(dir).length, 1, String(status));
  }
  const dir = join(tempDir(), "spool");
  const bad = (async () => new Response(null, { status: 401 })) as unknown as typeof fetch;
  const tracer = otlpTracer("http://collector:4318", { fetchImpl: bad, spoolDir: dir, flushIntervalMs: 60_000 });
  tracer.start("unauthorized").end();
  await tracer.flush();
  assert.equal(spoolFiles(dir).length, 0, "a permanent 401 is not queued");
});

test("INV-3584: spool directory is 0700 and spool files are 0600", { skip: process.platform === "win32" }, async () => {
  const dir = join(tempDir(), "spool");
  const tracer = otlpTracer("http://collector:4318", { fetchImpl: collector({ up: false }, []), spoolDir: dir, flushIntervalMs: 60_000 });
  tracer.start("private").end();
  await tracer.flush();
  const files = spoolFiles(dir);
  assert.equal(files.length, 1);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, files[0]!)).mode & 0o777, 0o600);
});

test("INV-3584: a batch stored for one collector is not sent to a different collector URL, and is dropped", async () => {
  const dir = join(tempDir(), "spool");
  const writer = otlpTracer("http://collector-a:4318", { fetchImpl: collector({ up: false }, []), spoolDir: dir, retryBaseMs: 1, flushIntervalMs: 60_000 });
  writer.start("for-a").end();
  await writer.flush();
  assert.equal(spoolFiles(dir).length, 1);
  const stored = readFileSync(join(dir, spoolFiles(dir)[0]!), "utf8");
  assert.doesNotMatch(stored, /collector-a/, "the collector URL is not written to disk");

  const postedB: unknown[] = [];
  const other = otlpTracer("http://collector-b:4318", { fetchImpl: collector({ up: true }, postedB), spoolDir: dir, flushIntervalMs: 60_000 });
  await other.flush();
  assert.equal(postedB.length, 0, "not delivered to the other collector");
  assert.equal(spoolFiles(dir).length, 0, "mismatched batch dropped rather than kept");
});

test("INV-3584: same collector URL, different account credentials: the old account's batch is not sent and is dropped", async () => {
  const dir = join(tempDir(), "spool");
  const secretA = "Basic account-a-secret";
  const secretB = "Basic account-b-secret";
  const down = (async () => { throw new Error("connection refused"); }) as unknown as typeof fetch;
  const accountA = otlpTracer("https://collector.example:4318", {
    auth: secretA, fetchImpl: down, spoolDir: dir, retryBaseMs: 1, flushIntervalMs: 60_000,
    features: { tools: false, messages: true },
  });
  const span = accountA.start("llm.account-a");
  span.addEvent("gen_ai.content", { "gen_ai.content": "account A private conversation" });
  span.end();
  await accountA.flush();
  assert.equal(spoolFiles(dir).length, 1);
  const stored = readFileSync(join(dir, spoolFiles(dir)[0]!), "utf8");
  assert.match(stored, /account A private conversation/, "content was spooled");
  assert.doesNotMatch(stored, /account-a-secret|collector\.example/, "neither credentials nor the collector URL are stored");
  const envelope = JSON.parse(stored) as { target?: string; url?: string };
  assert.match(envelope.target ?? "", /^[0-9a-f]{64}$/);
  assert.equal(envelope.url, undefined);

  // Restart with the same URL and account B's credentials.
  const received: { auth: string | undefined; body: string }[] = [];
  const collectorB = (async (_input: unknown, init?: { body?: unknown; headers?: Record<string, string> }) => {
    received.push({ auth: init?.headers?.["authorization"], body: String(init?.body) });
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
  const logged: string[] = [];
  const accountB = otlpTracer("https://collector.example:4318", {
    auth: secretB, fetchImpl: collectorB, spoolDir: dir, retryBaseMs: 1, flushIntervalMs: 20, log: l => logged.push(l),
  });
  await accountB.flush();
  await sleep(80); // timer path too
  assert.equal(received.filter(r => r.body.includes("account A private conversation")).length, 0, "account B received nothing from account A");
  assert.equal(spoolFiles(dir).length, 0, "account A's batch deleted");

  // The drop is reported as a destination mismatch, not as the queue bound.
  assert.ok(logged.some(l => /dropped 1 stored trace batch\(es\): stored for another collector or auth identity/.test(l)), logged.join("\n"));
  assert.ok(!logged.some(l => /disk queue bound/.test(l)), logged.join("\n"));

  // Account B's own batches still spool and resend normally.
  const bDown = (async () => { throw new Error("connection refused"); }) as unknown as typeof fetch;
  // Its own directory: the earlier accountB tracer's 20 ms timer still runs and must not drain this one.
  const dirB = join(tempDir(), "spool-b");
  const bWriter = otlpTracer("https://collector.example:4318", { auth: secretB, fetchImpl: bDown, spoolDir: dirB, retryBaseMs: 1, flushIntervalMs: 60_000 });
  bWriter.start("llm.account-b").end();
  await bWriter.flush();
  assert.equal(spoolFiles(dirB).length, 1);
  const bReader = otlpTracer("https://collector.example:4318", { auth: secretB, fetchImpl: collectorB, spoolDir: dirB, flushIntervalMs: 60_000 });
  await bReader.flush();
  assert.equal(received.length, 1, "same account resends its own batch");
  assert.equal(received[0]!.auth, secretB);
});

test("INV-3584: export failure logs never contain credentials from the collector URL or the Authorization header", async () => {
  const secrets = /fakeuser|supersecret-url-pass|supersecret-auth-token/;

  const urlLogs: string[] = [];
  const urlDir = join(tempDir(), "spool");
  const withUserinfo = otlpTracer("https://fakeuser:supersecret-url-pass@collector.example:4318", {
    spoolDir: urlDir, retryBaseMs: 1, flushIntervalMs: 60_000, log: l => urlLogs.push(l),
  });
  withUserinfo.start("llm.url").end();
  await withUserinfo.flush();
  assert.ok(urlLogs.length > 0, "the failed export was logged");
  assert.ok(urlLogs.every(l => !secrets.test(l)), urlLogs.join("\n"));
  assert.match(urlLogs[0]!, /invalid header or request|export error|network error/);

  for (const bad of ["supersecret-auth-token\r\n", "supersecret-auth-token\u0000"]) {
    const logs: string[] = [];
    const tracer = otlpTracer("http://127.0.0.1:4318", {
      auth: bad, spoolDir: join(tempDir(), "spool"), retryBaseMs: 1, flushIntervalMs: 60_000, log: l => logs.push(l),
    });
    tracer.start("llm.auth").end();
    await tracer.flush();
    assert.ok(logs.length > 0, "the failed export was logged");
    assert.ok(logs.every(l => !secrets.test(l)), logs.join("\n"));
  }
});

test("send correlation never goes to disk, even when the same failed batch contains durable model spans", async () => {
  const dir = join(tempDir(), "spool");
  const tracer = otlpTracer("http://collector:4318", { fetchImpl: collector({ up: false }, []), spoolDir: dir });
  tracer.start("send.received", {}, { expiresAt: Date.now() + 60000 }).end();
  tracer.start("chat agentbox").end();
  await tracer.flush();
  const [file] = spoolFiles(dir);
  assert.ok(file);
  const stored = JSON.parse(readFileSync(join(dir, file), "utf8"));
  assert.deepEqual(spanNames(JSON.parse(stored.body)), ["chat agentbox"]);
});
