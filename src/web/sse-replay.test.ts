import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { SseReplay } from "./sse-replay.ts";

test("bounded replay covers disconnects, eviction, oversize events, restart and current authorization", () => {
  const events = new SseReplay<{ type: string; owner: string; n: number }>();
  const cursor = events.cursor;
  for (let n = 0; n < 10; n++) events.publish({ type: "step", owner: n % 2 ? "alice" : "bob", n });
  const all = events.catchUp(cursor, () => true);
  assert.equal(all.reset, false);
  assert.equal(all.frames.length, 10);
  assert.equal(new Set(all.frames.map(f => /^id: (.+)$/m.exec(f)![1])).size, 10);
  assert.equal(events.catchUp(events.cursor, () => true).frames.length, 0);
  assert.equal(events.catchUp(cursor, e => e.owner === "alice").frames.length, 5);
  assert.equal(events.catchUp(cursor, () => false).frames.length, 0, "revoked viewers cannot replay old frames");
  assert.equal(new SseReplay().catchUp(events.cursor, () => true).reset, true);
  assert.equal(events.catchUp(events.epoch + ":999", () => true).reset, true);
  assert.equal(events.catchUp("broken", () => true).reset, true);
  const small = new SseReplay({ events: 2, bytes: 512 });
  const old = small.cursor;
  for (let n = 0; n < 3; n++) small.publish({ n });
  assert.equal(small.catchUp(old, () => true).reset, true);
  const beforeLarge = small.cursor;
  small.publish({ text: "x".repeat(1024) });
  assert.equal(small.catchUp(beforeLarge, () => true).reset, true);
});

test("HTTP Last-Event-ID resumes exactly the missing authorized events and sends reset after restart", async () => {
  let events = new SseReplay<{ type: string; owner: string; n: number }>();
  let allowed = true;
  const server = createServer((req, res) => events.connect(req, res, e => allowed && e.owner === "alice"));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  async function connect(cursor?: string) {
    const controller = new AbortController();
    const response = await fetch(base, { signal: controller.signal, headers: cursor ? { "Last-Event-ID": cursor } : {} });
    const reader = response.body!.getReader();
    let text = "";
    return { close: async () => { controller.abort(); await reader.cancel().catch(() => {}); },
      receive: async () => {
        while (!text.includes("event: checkpoint") && !text.includes('data: {"type":"reset"}')) {
          const chunk = await reader.read(); if (chunk.done) throw new Error("stream ended before boundary");
          text += new TextDecoder().decode(chunk.value);
        }
        return text;
      } };
  }
  try {
    const initial = await connect();
    const connected = await initial.receive();
    const cursor = /^id: (.+)$/m.exec(connected)![1]!;
    await initial.close();
    for (let n = 0; n < 10; n++) events.publish({ type: "step", owner: "alice", n });
    events.publish({ type: "step", owner: "bob", n: 99 });
    const resumed = await connect(cursor);
    const caught = await resumed.receive();
    assert.equal((caught.match(/data: \{"type":"step"/g) ?? []).length, 10);
    assert.equal(caught.includes('"owner":"bob"'), false);
    await resumed.close();
    allowed = false;
    const revoked = await connect(cursor);
    assert.equal((await revoked.receive()).includes('"type":"step"'), false);
    await revoked.close();
    events.close(); events = new SseReplay();
    const restarted = await connect(cursor);
    assert.match(await restarted.receive(), /"type":"reset"/);
    await restarted.close();
  } finally { events.close(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("HTTP bursts, large frames and replay above the high water mark keep streaming exactly once", async () => {
  const logs: string[] = [];
  const events = new SseReplay<{ type: string; n: number; text: string }>(undefined, line => logs.push(line));
  const send = (n: number) => events.publish({ type: "text", n, text: "x".repeat(n === 0 ? 85000 : 1024) });
  const start = events.cursor;
  const server = createServer({ highWaterMark: 4096 }, (req, res) => {
    events.connect(req, res, () => true);
    if (!req.headers["last-event-id"]) for (let i = 0; i < 99; i++) send(i);
    else send(100);
    // A marker on the next turn must arrive even after a large replay.
    setImmediate(() => send(req.headers["last-event-id"] ? 101 : 99));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  async function read(last: number, cursor?: string) {
    const url = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(5000), headers: cursor ? { "Last-Event-ID": cursor } : {} });
    const reader = response.body!.getReader();
    let data = "";
    try {
      while (!data.includes(`"n":${last},`)) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false, "a full buffer must not end the stream");
        data += new TextDecoder().decode(chunk.value);
      }
      return [...data.matchAll(/"n":(\d+),/g)].map(match => Number(match[1]));
    } finally { await reader.cancel(); }
  }
  try {
    const slow = slowViewer(events);
    const first = Array.from({ length: 100 }, (_, i) => i);
    assert.deepEqual(await read(99), first);
    assert.equal(slow.writableNeedDrain, true, "a different stalled viewer never blocks the reader");
    slow.destroy();
    assert.deepEqual(await read(101, start), [...first, 100, 101]);
    assert.match(logs.join(" "), /reconnect reset=false frames=100 bytes=\d+/);
    assert.match(logs.join(" "), /pressure kind=text bytes=\d+ buffered=\d+ limit=4096/);
    assert.doesNotMatch(logs.join(" "), /xxxxx/);
  } finally { events.close(); server.closeAllConnections(); server.close(); }
});

function slowViewer<E>(events: SseReplay<E>, allowed = () => true) {
  const response = new PassThrough({ highWaterMark: 1 }) as unknown as ServerResponse;
  response.writeHead = (() => response) as typeof response.writeHead;
  events.connect({ headers: {} } as IncomingMessage, response, allowed);
  return response;
}

test("waiting viewers recheck access at drain and never receive events hidden when published", async () => {
  const logs: string[] = [];
  const events = new SseReplay<{ type: string; text: string }>(undefined, line => logs.push(line));
  let allowed = true;
  const viewer = slowViewer(events, () => allowed);
  events.publish({ type: "text", text: "private-before" });
  allowed = false;
  events.publish({ type: "text", text: "private-during" });
  let data = "";
  viewer.on("data", chunk => { data += chunk; });
  await new Promise<void>(resolve => setImmediate(resolve));
  allowed = true;
  events.publish({ type: "text", text: "visible" });
  assert.match(data, /visible/);
  assert.doesNotMatch(data, /private/);
  viewer.emit("error", new Error("private stream error"));
  assert.equal(viewer.destroyed, true);
  assert.equal(viewer.listenerCount("drain"), 0);
  assert.equal(events.size, 0);
  assert.match(logs.join(" "), /stream-error/);
  assert.doesNotMatch(logs.join(" "), /private|visible/);
});

test("a stalled viewer has a deadline and both frame and byte limits, even without a drain", async () => {
  for (const reason of ["bytes", "events", "timeout", "shutdown"]) {
    const logs: string[] = [];
    const events = new SseReplay<{ type: string; text: string }>({ events: 2, bytes: 512 }, line => logs.push(line), reason === "timeout" ? 10 : 15000);
    const viewer = slowViewer(events);
    assert.equal(viewer.writableEnded, false);
    if (reason === "shutdown") events.close();
    else if (reason === "timeout") {
      const controller = new AbortController();
      const guard = setTimeout(() => controller.abort(), 2000); // a PassThrough has no socket to keep the event loop alive
      try { await once(viewer, "close", { signal: controller.signal }); } finally { clearTimeout(guard); }
    } else if (reason === "bytes") events.publish({ type: "text", text: "x".repeat(600) });
    else {
      for (let i = 0; i < 2; i++) events.publish({ type: "text", text: "a" });
      assert.equal(events.size, 1);
      events.publish({ type: "text", text: "b" });
    }
    assert.equal(events.size, 0);
    assert.equal(viewer.listenerCount("drain"), 0);
    assert.match(logs.join(" "), reason === "shutdown" ? /shutdown/ : reason === "timeout" ? /drain-timeout/ : /overflow/);
    viewer.destroy();
  }
});
