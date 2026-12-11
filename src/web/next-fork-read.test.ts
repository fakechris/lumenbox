/**
 * The run inspector's reads (INV-2853, 04-F10): one at a time for the run being looked at. Each streamed word used to
 * start a read and cancel the one before, so a run that streamed faster than a read returned was never drawn.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_FORK_JS } from "./next-fork-ui.ts";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test("a run that streams faster than its record can be read is still drawn: one read at a time, and one more for what came meanwhile", async () => {
  const reads: { url: string; resolve: (got: unknown) => void }[] = [];
  let drawn = 0;
  const c = vm.createContext({ getJson: (url: string) => new Promise(resolve => reads.push({ url, resolve })), renderScreen() { drawn++; }, chat: { agentId: "ada", forks: [] } });
  vm.runInContext(NEXT_FORK_JS, c);
  const fork = { id: "f1", child: "fork/f1" }, other = { id: "f2", child: "fork/f2" };
  Object.assign(c.forkUi, { selectedId: "f1" }); Object.assign(c, { fork, other });
  for (let delta = 0; delta < 20; delta++) vm.runInContext("loadForkStream(fork)", c); // twenty words arrive while the first read is out
  assert.equal(reads.length, 1, "they do not each start a read");
  reads[0]!.resolve({ entries: [{ text: "one" }], live: { text: "tw" } }); await tick();
  assert.equal(c.forkUi.entries.length, 1, "the read that was out is drawn, not thrown away");
  assert.equal(reads.length, 2, "and what came meanwhile is read once more");
  reads[1]!.resolve({ entries: [{ text: "one" }, { text: "two" }], live: null }); await tick();
  assert.deepEqual([c.forkUi.entries.length, reads.length], [2, 2], "nothing came since: no third read");
  // Another run is chosen while a read of the first is out: the first's answer is not the second's.
  vm.runInContext("loadForkStream(fork)", c);
  Object.assign(c.forkUi, { selectedId: "f2" }); vm.runInContext("loadForkStream(other)", c);
  assert.equal(reads.length, 4, "another run's read does not wait for this one's");
  reads[2]!.resolve({ entries: [{ text: "f1" }], live: null }); await tick();
  reads[3]!.resolve({ entries: [{ text: "f2 a" }, { text: "f2 b" }, { text: "f2 c" }], live: null }); await tick();
  assert.equal(c.forkUi.entries.length, 3);
  assert.ok(drawn >= 3);
});
