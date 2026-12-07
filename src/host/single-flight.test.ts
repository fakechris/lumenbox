/**
 * One piece of work per key at a time: callers that arrive while it is out share its
 * outcome, and the key is free again once it settles, whichever way it settled.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { SingleFlight } from "./single-flight.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("callers that arrive while the work is out share one run and one result", async () => {
  const flights = new SingleFlight<string>();
  const gate = deferred<string>();
  let runs = 0;
  const work = () => {
    runs += 1;
    return gate.promise;
  };
  const all = Promise.all([flights.run("a", work), flights.run("a", work), flights.run("a", work)]);
  assert.equal(runs, 1);
  gate.resolve("done");
  assert.deepEqual(await all, ["done", "done", "done"]);
});

test("different keys do not wait for each other", async () => {
  const flights = new SingleFlight<string>();
  const gate = deferred<string>();
  const slow = flights.run("a", () => gate.promise);
  assert.equal(await flights.run("b", async () => "b"), "b");
  gate.resolve("a");
  assert.equal(await slow, "a");
});

test("a settled key runs again on the next call", async () => {
  const flights = new SingleFlight<number>();
  let runs = 0;
  const work = async () => {
    runs += 1;
    return runs;
  };
  assert.equal(await flights.run("a", work), 1);
  assert.equal(await flights.run("a", work), 2);
});

test("a failure reaches every caller that shared it, and the next call tries again", async () => {
  const flights = new SingleFlight<string>();
  const gate = deferred<string>();
  const first = flights.run("a", () => gate.promise);
  const second = flights.run("a", () => gate.promise);
  gate.reject(new Error("down"));
  await assert.rejects(first, /down/);
  await assert.rejects(second, /down/);
  assert.equal(await flights.run("a", async () => "back"), "back");
});

test("work that throws before it returns a promise fails the call and frees the key", async () => {
  const flights = new SingleFlight<string>();
  await assert.rejects(flights.run("a", () => { throw new Error("early"); }), /early/);
  assert.equal(await flights.run("a", async () => "back"), "back");
});
