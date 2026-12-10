/**
 * What a `Notifier` promises whoever notifies through it and whoever listens (INV-2848).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { isolated, Notifier } from "./notifier.ts";

test("listeners hear each value in the order they subscribed, and an unsubscribed one hears no more", () => {
  const heard: string[] = [];
  const notifier = new Notifier<number>(() => assert.fail("nothing failed"));
  const offFirst = notifier.on(value => heard.push(`first ${value}`));
  notifier.on(value => heard.push(`second ${value}`));
  notifier.notify(1);
  assert.equal(notifier.size, 2);
  offFirst();
  offFirst();
  assert.equal(notifier.size, 1);
  notifier.notify(2);
  assert.deepEqual(heard, ["first 1", "second 1", "second 2"]);
});

test("a listener that throws is reported with itself, the listeners after it still hear the value, and the caller hears nothing", () => {
  const heard: number[] = [];
  const failures: { error: unknown; listener: unknown }[] = [];
  const notifier = new Notifier<number>((error, listener) => failures.push({ error, listener }));
  const boom = new Error("boom");
  const thrower = () => {
    throw boom;
  };
  notifier.on(value => heard.push(value));
  notifier.on(thrower);
  notifier.on(value => heard.push(value * 10));
  assert.doesNotThrow(() => notifier.notify(7));
  assert.deepEqual(heard, [7, 70]);
  assert.deepEqual(failures, [{ error: boom, listener: thrower }]);
});

test("a report that throws does not reach the caller or stop the round either", () => {
  const heard: number[] = [];
  const notifier = new Notifier<number>(() => {
    throw new Error("the log is gone");
  });
  notifier.on(() => {
    throw new Error("boom");
  });
  notifier.on(value => heard.push(value));
  assert.doesNotThrow(() => notifier.notify(1));
  assert.deepEqual(heard, [1]);
});

test("a notify made from inside a listener is told after the round under way: nobody hears the older value after the newer", () => {
  const heard: string[] = [];
  const notifier = new Notifier<number>(() => assert.fail("nothing failed"));
  notifier.on(value => heard.push(`a ${value}`));
  notifier.on(value => {
    heard.push(`b ${value}`);
    // The store has already saved 2 when this is called; a bare loop would tell a and b "2" here, and c "2" then "1".
    if (value === 1) {
      notifier.notify(2);
      heard.push("b back from notify");
    }
  });
  notifier.on(value => heard.push(`c ${value}`));
  notifier.notify(1);
  assert.deepEqual(heard, ["a 1", "b 1", "b back from notify", "c 1", "a 2", "b 2", "c 2"]);
});

test("values notified from inside listeners keep the order they were notified in, however deep", () => {
  const heard: number[] = [];
  const notifier = new Notifier<number>(() => assert.fail("nothing failed"));
  notifier.on(value => {
    if (value === 1) {
      notifier.notify(2);
      notifier.notify(3);
    }
    if (value === 2) notifier.notify(4);
  });
  notifier.on(value => heard.push(value));
  notifier.notify(1);
  assert.deepEqual(heard, [1, 2, 3, 4]);
  notifier.notify(5);
  assert.deepEqual(heard, [1, 2, 3, 4, 5], "the notifier is free again after the queue drains");
});

test("a queued value is still told when a listener throws in the round that queued it", () => {
  const heard: number[] = [];
  const notifier = new Notifier<number>(() => {});
  notifier.on(value => {
    if (value === 1) {
      notifier.notify(2);
      throw new Error("boom");
    }
  });
  notifier.on(value => heard.push(value));
  notifier.notify(1);
  assert.deepEqual(heard, [1, 2]);
});

test("a listener added during a round first hears the next value", () => {
  const heard: string[] = [];
  const notifier = new Notifier<number>(() => assert.fail("nothing failed"));
  let added = false;
  notifier.on(value => {
    heard.push(`first ${value}`);
    if (!added) {
      added = true;
      notifier.on(late => heard.push(`late ${late}`));
    }
  });
  notifier.on(value => heard.push(`second ${value}`));
  notifier.notify(1);
  assert.deepEqual(heard, ["first 1", "second 1"]);
  notifier.notify(2);
  assert.deepEqual(heard, ["first 1", "second 1", "first 2", "second 2", "late 2"]);
});

test("a listener removed during a round is not called again, and no other listener is skipped", () => {
  const heard: string[] = [];
  const notifier = new Notifier<number>(() => assert.fail("nothing failed"));
  const offs: (() => void)[] = [];
  // A bare loop over the array skips "second" when "first" removes itself, because the array moved under it.
  offs.push(notifier.on(value => { heard.push(`first ${value}`); offs[0]?.(); offs[2]?.(); }));
  offs.push(notifier.on(value => heard.push(`second ${value}`)));
  offs.push(notifier.on(value => heard.push(`third ${value}`)));
  offs.push(notifier.on(value => heard.push(`fourth ${value}`)));
  notifier.notify(1);
  assert.deepEqual(heard, ["first 1", "second 1", "fourth 1"]);
  notifier.notify(2);
  assert.deepEqual(heard, ["first 1", "second 1", "fourth 1", "second 2", "fourth 2"]);
});

test("a listener whose promise rejects is reported, not left as an unhandled rejection", async () => {
  const failures: { error: unknown; listener: unknown }[] = [];
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const notifier = new Notifier<number>((error, listener) => failures.push({ error, listener }));
    const boom = new Error("later");
    const slow = async () => {
      await Promise.resolve();
      throw boom;
    };
    const heard: number[] = [];
    notifier.on(slow);
    notifier.on(async value => { heard.push(value); });
    notifier.notify(1);
    assert.deepEqual(heard, [1], "the round does not wait for a promise");
    assert.deepEqual(failures, []);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(failures, [{ error: boom, listener: slow }]);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("isolated: one callback that never throws at its caller and hears a call made from inside itself afterwards", () => {
  const heard: string[] = [];
  const errors: unknown[] = [];
  const emit: (value: number) => void = isolated<number>(value => {
    heard.push(`in ${value}`);
    if (value === 1) emit(2);
    heard.push(`out ${value}`);
    if (value === 2) throw new Error("boom");
  }, error => errors.push(error));
  assert.doesNotThrow(() => emit(1));
  assert.deepEqual(heard, ["in 1", "out 1", "in 2", "out 2"]);
  assert.equal(errors.length, 1);
});
