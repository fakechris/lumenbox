import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeEl, pageFunctions, type Fake } from "./testing/first-screen-page.ts";

test("a routine model edit keeps the box and runner, and restores the previous selection after a failed save (INV-3326)", async () => {
  const requests: unknown[] = [];
  let refused = false;
  const page = pageFunctions(["routineModelPicker", "selectOf", "labelled"], {
    auto: { home: "home", modelChoices: { writer: [{ id: "new", model: "Other" }] } },
    el: (...args: Parameters<typeof fakeEl>) => Object.assign(fakeEl(...args), { style: {} }),
    t: (key: string) => key, failed: () => { refused = true; },
    postJson: async (path: string, body: object) => { requests.push([path, { ...body }]); throw new Error("stale"); },
  });
  const target = { slug: "digest", runnerId: "writer", boxId: "two" };
  assert.equal(page.routineModelPicker!(target), null);
  const node = page.routineModelPicker!({ ...target, selectedModel: "removed" }).kids[0] as Fake & { value: string };
  assert.equal(node.kids.at(-1)?.text, "ui.next.session.unavailable");
  node.value = "new";
  node.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, [["/api/schedules/model", { ...target, model: "new" }]]);
  assert.equal(refused, true);
  assert.equal(node.disabled, false);
  assert.equal(node.value, "removed");
});
