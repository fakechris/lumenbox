/**
 * One thing at a time per key, in the order asked; keys do not wait for each other (INV-2848).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { SerialByKey } from "./serial-by-key.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const turn = () => new Promise(resolve => setImmediate(resolve));

test("calls for one key run one after another, in the order they arrived", async () => {
  const serial = new SerialByKey();
  const log: string[] = [];
  const gates = [deferred<void>(), deferred<void>(), deferred<void>()];
  const runs = gates.map((gate, index) => serial.run("a", async () => {
    log.push(`start ${index}`);
    await gate.promise;
    log.push(`end ${index}`);
    return index;
  }));
  await turn();
  assert.deepEqual(log, ["start 0"], "the second waits for the first");
  // Released out of order: the order is the order of arrival, not of readiness.
  gates[2]!.resolve();
  gates[1]!.resolve();
  await turn();
  assert.deepEqual(log, ["start 0"]);
  gates[0]!.resolve();
  assert.deepEqual(await Promise.all(runs), [0, 1, 2]);
  assert.deepEqual(log, ["start 0", "end 0", "start 1", "end 1", "start 2", "end 2"]);
});

test("different keys do not wait for each other", async () => {
  const serial = new SerialByKey();
  const log: string[] = [];
  const a = deferred<void>();
  const first = serial.run("a", async () => { log.push("a starts"); await a.promise; });
  const second = serial.run("b", async () => { log.push("b starts"); return "b done"; });
  assert.equal(await second, "b done", "b finished while a was still out");
  assert.deepEqual(log, ["a starts", "b starts"]);
  a.resolve();
  await first;
});

test("a call that rejects rejects for its own caller and the next for the key still runs", async () => {
  const serial = new SerialByKey();
  const failed = serial.run("a", async () => { throw new Error("first failed"); });
  const threw = serial.run("a", () => { throw new Error("threw at once"); });
  const after = serial.run("a", () => "ran");
  await assert.rejects(failed, /first failed/);
  await assert.rejects(threw, /threw at once/);
  assert.equal(await after, "ran");
});

test("a key is forgotten when its queue drains, and kept while a later call is still out", async () => {
  const serial = new SerialByKey();
  const gate = deferred<void>();
  const first = serial.run("a", () => "one");
  const second = serial.run("a", () => gate.promise);
  await first;
  await turn();
  assert.equal(serial.size, 1, "the second call is still out");
  gate.resolve();
  await second;
  await turn();
  assert.equal(serial.size, 0);
  assert.equal(await serial.run("a", () => "again"), "again", "the key starts afresh");
  await turn();
  assert.equal(serial.size, 0);
});
