/** A door's connection as the channel list states it (INV-2856): from the door's own report, never from having been started. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECTED, listed, socketLine, STARTING } from "./status-line.ts";
import { TelegramChannel } from "./telegram.ts";

const door = { name: "dingtalk", configured: true };

test("a socket is connected only while it is open; being opened or lost and retried is reconnecting (INV-2856)", () => {
  const now = 10 * 60_000;
  assert.deepEqual(socketLine("ready", 0, undefined, now), { key: "channel.status.socket-ready", vars: { minutes: 10 }, connection: "connected" });
  assert.deepEqual(socketLine("connecting", now, undefined, now), { key: "channel.status.socket-connecting", vars: { minutes: 0 }, connection: "reconnecting" });
  assert.deepEqual(socketLine("lost", 3 * 60_000, undefined, now), { key: "channel.status.socket-lost", vars: { minutes: 7 }, connection: "reconnecting" });
  assert.deepEqual(socketLine("lost", 3 * 60_000, "network down", now), { key: "channel.status.socket-lost-why", vars: { minutes: 7, why: "network down" }, connection: "reconnecting" });
});

test("a listed door is connected, reconnecting or stopped, and one that reports nothing is connected once started (INV-2856)", () => {
  const lost = socketLine("lost", Date.now(), "network down");
  assert.deepEqual(listed({ ...door, running: true }, CONNECTED, lost, "en"), { ...door, running: true, connection: "reconnecting", detail: "socket lost 0m ago (network down); reconnecting" });
  assert.equal(listed({ ...door, running: true }, CONNECTED, socketLine("ready", Date.now()), "en").connection, "connected");
  assert.deepEqual(listed({ ...door, running: true }, CONNECTED, undefined, "en"), { ...door, running: true, connection: "connected", detail: "connected" });
  // A door that is not running is stopped whatever its socket last said, and keeps its own line.
  assert.deepEqual(listed({ ...door, running: false }, STARTING, socketLine("ready", Date.now()), "en"), { ...door, running: false, connection: "stopped", detail: "starting" });
  assert.deepEqual(listed({ ...door, running: false }, "wrong secret", undefined, "en"), { ...door, running: false, connection: "stopped", detail: "wrong secret" });
});

test("a polling door says reconnecting while its polls fail and nothing again once one answers (INV-2856)", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answers: (() => unknown)[] = [
    () => ({ ok: true, result: { username: "bot" } }), // getMe
    () => { throw new Error("fetch failed"); },
    () => { throw new Error("still down"); },
    () => ({ ok: true, result: [] }),
  ];
  let parked: (() => void) | undefined;
  t.mock.method(globalThis, "fetch", async () => {
    const answer = answers.shift();
    // Once the script is used up the poll stays parked, as a long poll with no message does.
    if (answer === undefined) return new Promise<never>(() => { parked?.(); });
    return { status: 200, json: async () => answer() };
  });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const adapter = new TelegramChannel("token", () => {});
  assert.equal(adapter.socketStatus(), undefined, "nothing before it starts");
  await adapter.start(async () => undefined);
  await turn();
  const first = adapter.socketStatus();
  assert.equal(first?.connection, "reconnecting");
  assert.deepEqual(first?.vars, { minutes: 0, why: "fetch failed" });
  t.mock.timers.tick(5000);
  await turn();
  assert.deepEqual(adapter.socketStatus()?.vars, { minutes: 0, why: "fetch failed" }, "a second failure keeps when it began and what it first said");
  const settled = new Promise<void>(resolve => { parked = resolve; });
  t.mock.timers.tick(5000);
  await settled;
  assert.equal(adapter.socketStatus(), undefined, "a poll that answers ends it: the list says connected again");
  adapter.stop();
});
