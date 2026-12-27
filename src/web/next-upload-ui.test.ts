import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { NEXT_SCREEN_JS } from "./next-screen-ui.ts";

test("queued uploads check the original folder, respect cancellation and recover after a failed listing", async () => {
  const writes: string[] = [], errors: Error[] = [], loads: string[] = [];
  const decisions = [false, true];
  let unavailable = false;
  const c = vm.createContext({
    FileReader: class {
      result = "data:,YQ==";
      onload?: () => void;
      readAsDataURL() { this.onload?.(); }
    },
    getJson: async () => {
      if (unavailable) throw new Error("offline");
      return { entries: writes.length ? [{ name: "note" }] : [] };
    },
    postJson: async (_url: string, body: { path: string }) => { writes.push(body.path); },
    failed: (e: Error) => errors.push(e), toast() {}, t: (key: string) => key,
    window: { confirm: () => decisions.shift() }, chat: { agentId: "ada" }, next: { agents: { ada: { boxId: "other" } } },
  });
  vm.runInContext(NEXT_SCREEN_JS, c);
  c.loadFiles = (dir: string) => loads.push(dir);
  const put = () => c.uploadFile({ name: "note" }, "/work", "own");
  await Promise.all([put(), put()]);
  assert.deepEqual(writes, ["/work/note"]);
  unavailable = true;
  await put();
  assert.equal(errors.length, 1);
  assert.equal(writes.length, 1);
  unavailable = false;
  await put();
  assert.deepEqual(writes, ["/work/note", "/work/note"]);
  assert.deepEqual(loads, []);
});
