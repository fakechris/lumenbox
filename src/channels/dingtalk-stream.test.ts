/**
 * The DingTalk stream connection, driven end to end without a network (INV-2833).
 *
 * The gateway is a fake fetch, the socket a fake WebSocket, and the clock is moved by the
 * test, so every case here is a sequence that used to need a laptop lid: a reconnect that
 * meets a dead network, a gateway that never answers, a stop inside the retry window, a
 * peer that vanished without closing.
 */

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DingTalkChannel } from "./dingtalk.ts";

class FakeSocket extends EventTarget {
  sent: string[] = [];
  closeCalls = 0;
  /** False for a peer that is gone without a FIN: closing it produces no close event. */
  answersClose = true;
  constructor(readonly url: string) {
    super();
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closeCalls += 1;
    if (this.answersClose && this.closeCalls === 1) this.dispatchEvent(new Event("close"));
  }
  open(): void {
    this.dispatchEvent(new Event("open"));
  }
  ping(id: string): void {
    const frame = { type: "SYSTEM", headers: { topic: "ping", messageId: id }, data: "{}" };
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
}

type Gateway = (signal: AbortSignal) => Promise<Response>;
const gatewayUp: Gateway = async () => new Response(JSON.stringify({ endpoint: "wss://stream.test", ticket: "t" }));
const gatewayDown: Gateway = async () => {
  throw new TypeError("fetch failed");
};
const gatewayHangs: Gateway = signal => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

let streamApps = 0;
/** One adapter on a fake network. `advance` moves the clock and lets what it woke run. */
function streamHarness(t: TestContext) {
  const net = { gateway: gatewayUp, calls: 0, sockets: [] as FakeSocket[] };
  const realFetch = globalThis.fetch;
  const realSocket = globalThis.WebSocket;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    net.calls += 1;
    return net.gateway(init?.signal ?? new AbortController().signal);
  }) as typeof fetch;
  globalThis.WebSocket = class extends FakeSocket {
    constructor(url: string) {
      super(url);
      net.sockets.push(this);
    }
  } as unknown as typeof WebSocket;
  streamApps += 1;
  const adapter = new DingTalkChannel(`stream-app-${process.pid}-${streamApps}`, "secret", () => {});
  t.after(() => {
    adapter.stop();
    globalThis.fetch = realFetch;
    globalThis.WebSocket = realSocket;
  });
  const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
  const advance = async (ms: number): Promise<void> => {
    t.mock.timers.tick(ms);
    await settle();
  };
  /** Starts the adapter and opens its first socket. */
  const connected = async (): Promise<FakeSocket> => {
    const starting = adapter.start(async () => undefined);
    await settle();
    net.sockets[0]!.open();
    await starting;
    return net.sockets[0]!;
  };
  return { adapter, net, settle, advance, connected };
}

test("a reconnect that fails at the gateway is tried again until the network is back", async t => {
  const { adapter, net, advance, connected } = streamHarness(t);
  const first = await connected();
  net.gateway = gatewayDown;
  first.close();
  await advance(5_000);
  assert.equal(net.calls, 2, "the first reconnect reached the gateway and failed there");
  await advance(10_000);
  assert.equal(net.calls, 3, "a failed attempt schedules the next one, further out");
  net.gateway = gatewayUp;
  await advance(20_000);
  assert.equal(net.sockets.length, 2, "the network is back and a new socket was opened");
  assert.deepEqual(adapter.socketStatus(), { key: "channel.status.socket-connecting", vars: { minutes: 0 }, connection: "reconnecting" });
  net.sockets[1]!.open();
  await advance(0);
  assert.deepEqual(adapter.socketStatus(), { key: "channel.status.socket-ready", vars: { minutes: 0 }, connection: "connected" });
});

test("Settings is told the socket is lost, and why, while it is being retried", async t => {
  const { adapter, net, advance, connected } = streamHarness(t);
  const first = await connected();
  assert.deepEqual(adapter.socketStatus(), { key: "channel.status.socket-ready", vars: { minutes: 0 }, connection: "connected" });
  net.gateway = async () => new Response("busy", { status: 503 });
  first.close();
  await advance(5_000);
  await advance(60_000);
  const line = adapter.socketStatus() as unknown as { key: string; vars: { minutes: number; why: string } };
  assert.equal(line.key, "channel.status.socket-lost-why");
  assert.equal(adapter.socketStatus()?.connection, "reconnecting", "a lost stream being retried is not connected (INV-2856)");
  assert.equal(line.vars.minutes, 1, "counted from when the socket was lost, not from the last attempt");
  assert.match(line.vars.why, /dingtalk gateway: 503 busy/);
});

test("a gateway that never answers is given up on and tried again", async t => {
  const { net, advance, connected } = streamHarness(t);
  const first = await connected();
  net.gateway = gatewayHangs;
  first.close();
  await advance(5_000);
  assert.equal(net.calls, 2);
  await advance(30_000);
  net.gateway = gatewayUp;
  await advance(10_000);
  assert.equal(net.calls, 3, "the hung request was abandoned and the next attempt made");
  assert.equal(net.sockets.length, 2);
});

test("a retry that was waiting does not fire after stop", async t => {
  const { adapter, net, advance, connected } = streamHarness(t);
  const first = await connected();
  first.close();
  adapter.stop();
  await advance(10 * 60_000);
  assert.equal(net.calls, 1);
  assert.equal(adapter.socketStatus(), undefined);
});

test("stop closes the open socket and that close is not answered with a reconnect", async t => {
  const { adapter, net, advance, connected } = streamHarness(t);
  const socket = await connected();
  adapter.stop();
  assert.equal(socket.closeCalls, 1);
  await advance(10 * 60_000);
  assert.equal(net.calls, 1);
});

test("a socket that goes silent past the vendor's own ping rhythm is closed and replaced", async t => {
  const { adapter, net, advance, connected } = streamHarness(t);
  const first = await connected();
  first.ping("p1");
  await advance(20_000);
  first.ping("p2");
  assert.equal(first.sent.length, 2, "each ping is answered");
  first.answersClose = false;
  await advance(59_000);
  assert.equal(first.closeCalls, 0, "three ping gaps have not passed yet");
  await advance(1_000);
  assert.equal(first.closeCalls, 1, "silent for three ping gaps: closed without waiting for a close event");
  assert.equal((adapter.socketStatus() as { key: string }).key, "channel.status.socket-lost-why");
  await advance(5_000);
  assert.equal(net.sockets.length, 2);
});

test("a quiet socket whose vendor has shown no ping rhythm is left alone", async t => {
  const { net, advance, connected } = streamHarness(t);
  const first = await connected();
  first.ping("p1");
  await advance(6 * 3_600_000);
  assert.equal(first.closeCalls, 0);
  assert.equal(net.calls, 1);
});

test("a first connect the gateway refuses fails the start and is not retried", async t => {
  const { adapter, net, advance } = streamHarness(t);
  net.gateway = async () => new Response("bad secret", { status: 401 });
  await assert.rejects(adapter.start(async () => undefined), /dingtalk gateway: 401 bad secret/);
  await advance(10 * 60_000);
  assert.equal(net.calls, 1, "time does not fix a refused credential");
});

test("a first connect the network drops is retried until the door is up", async t => {
  const { adapter, net, advance } = streamHarness(t);
  net.gateway = gatewayDown;
  await adapter.start(async () => undefined);
  assert.equal((adapter.socketStatus() as { key: string }).key, "channel.status.socket-lost-why");
  net.gateway = gatewayUp;
  await advance(5_000);
  assert.equal(net.sockets.length, 1, "the network came up and a socket was opened without anyone asking");
});

test("reconnect replaces the socket at once, for the liveness check to use", async t => {
  const { adapter, net, settle, connected } = streamHarness(t);
  const first = await connected();
  adapter.reconnect("silent for hours while the account answers");
  await settle();
  assert.equal(first.closeCalls, 1);
  assert.equal(net.sockets.length, 2);
});
