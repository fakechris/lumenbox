import assert from "node:assert/strict";
import { test } from "node:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { WorkAttention } from "../agents/work-attention.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TaskStore } from "./tasks.ts";
import { PersonalLabs } from "./personal-labs.ts";

useTempDirCleanup();

test("only new roots receive the person's opt-in and an old grant never revives", () => {
  const dir = tempDir("labs-"), labs = new PersonalLabs(dir);
  const path = join(dir, "tasks.json");
  const store = new TaskStore(path), { workRoots } = store;
  const focus = new WorkAttention(undefined, undefined, workRoots, undefined, id => labs.pin(id));
  function admit(id: string, personId: string) {
    const got = workRoots.prepare("lead", { id, personId, fromId: "user", fromName: "User", text: "Plan " + id,
      receivedAt: new Date().toISOString(), admissionKind: "person", workRelation: "new", priority: false }, focus);
    if (!("message" in got)) throw Error("not admitted");
    return focus.begin("lead", "main", [got.message])!;
  }
  const old = admit("before", "one");
  labs.set("one", true);
  assert.equal(labs.active("one", old.historyLab), false);
  assert.equal(admit("other", "two").historyLab, undefined);
  assert.equal(new PersonalLabs(join(dir, "other")).pin("one"), undefined);
  const task = store.create({ title: "Channel", assigneeId: "lead", requester: "one", level: 1, offline: true })!;
  workRoots.prepareChannelTask(task.id, "channel", "Plan", "chat:one", "one", undefined, focus);
  assert.ok(labs.active("one", store.get(task.id)?.workRoot?.state.historyLab));
  const root = admit("after", "one");
  const child = focus.link(root, "lead", "peer");
  assert.ok(child?.historyLab);
  assert.equal(child.historyLab, root.historyLab);
  const restart = new WorkAttention(undefined, undefined, new TaskStore(path).workRoots);
  const pin = restart.byId(root.id)?.historyLab;
  assert.ok(new PersonalLabs(dir).active("one", pin));
  assert.equal(labs.active("two", pin), false);
  labs.set("one", false);
  assert.equal(labs.active("one", pin), false);
  labs.set("one", true);
  assert.equal(labs.active("one", pin), false);
  rmSync(join(dir, "labs"), { recursive: true });
  assert.equal(labs.pin("one"), undefined);
});

test("a context choice is pinned and revoked independently of history", () => {
  const labs = new PersonalLabs(tempDir("context-lab-"));
  labs.set("one", true, "context");
  const pins = labs.choices("one");
  assert.ok(pins?.context);
  assert.equal(labs.pin("one"), undefined);
  labs.set("one", true);
  assert.equal(labs.choices("one")?.context, pins.context);
  labs.set("one", false, "context");
  assert.equal(labs.choices("one")?.context, undefined);
  assert.ok(labs.pin("one"));
});
