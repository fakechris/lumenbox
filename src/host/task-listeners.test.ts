/**
 * The board tells its listeners after the save, each on its own (INV-2848).
 *
 * A listener that threw used to keep every later listener from hearing the change and to fail the
 * writer, though the change was saved. A listener that changed the board from inside its call had
 * the listeners after it hear the newer task first and the older one second.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { TaskStore } from "./tasks.ts";

test("a change listener that throws is warned about; the later listeners hear the change and the writer gets its result", () => {
  const warned: string[] = [];
  const store = new TaskStore(null, message => warned.push(message));
  const heard: string[] = [];
  const created: string[] = [];
  store.onCreate(() => { throw new Error("the creation ledger is full"); });
  store.onCreate(task => created.push(task.id));
  store.onChange(() => { throw new Error("stopped by the operator"); });
  store.onChange(task => heard.push(`${task.id}:${task.status}`));
  const task = store.create({ title: "ship it", requester: "user" })!;
  assert.deepEqual(created, [task.id]);
  const moved = store.update(task.id, { status: "doing", note: "started" }, "user");
  assert.equal(moved?.task.status, "doing", "the writer finished");
  assert.equal(store.get(task.id)?.status, "doing");
  assert.deepEqual(heard, [`${task.id}:doing`]);
  assert.deepEqual(warned, [
    "tasks: a creation listener failed after commit: the creation ledger is full",
    "tasks: a change listener failed after commit: stopped by the operator",
  ]);
});

test("a listener that changes the board from inside its call: every listener hears the older task, then the newer", () => {
  const store = new TaskStore(null);
  const heard: string[] = [];
  const noteOf = (task: { history: readonly { note?: string }[] }) => task.history.at(-1)?.note ?? "";
  store.onChange(task => heard.push(`first ${noteOf(task)}`));
  store.onChange(task => { if (noteOf(task) === "one") store.update(task.id, { note: "two" }, "watcher"); });
  store.onChange(task => heard.push(`last ${noteOf(task)}`));
  const task = store.create({ title: "ship it", requester: "user" })!;
  store.update(task.id, { note: "one" }, "user");
  assert.deepEqual(heard, ["first one", "last one", "first two", "last two"]);
  assert.equal(noteOf(store.get(task.id)!), "two", "the write made inside the listener was saved at once");
});
