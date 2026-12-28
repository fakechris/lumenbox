/**
 * How the page takes an answer in (INV-3827, page-read.ts), as the page runs it: the same functions, with the
 * answers delivered in every order a network can deliver them. Each case ends by comparing what is shown with what
 * the server holds for the question now asked.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { PAGE_READ_JS, type NextWriteEnd, type ReadSlot, type WriteEnd } from "./page-read.ts";

/** Every order of `items`. */
function orders<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, at) => orders([...items.slice(0, at), ...items.slice(at + 1)]).map(rest => [item, ...rest]));
}
/** Let every promise callback already due run. */
const settle = async () => { for (let turn = 0; turn < 8; turn++) await Promise.resolve(); };

/** A page whose requests wait until the test delivers them, by the order they were sent in. */
function page() {
  const waiting: { path: string; answer: (value: unknown) => void; refuse: (error: Error) => void }[] = [];
  const hold = (path: string) => new Promise<unknown>((answer, refuse) => { waiting.push({ path, answer, refuse }); });
  const context = vm.createContext({ getJson: hold });
  vm.runInContext(PAGE_READ_JS, context);
  const run = context as unknown as {
    readSlot(): ReadSlot;
    readLatest(slot: ReadSlot, path: string, onGot: (got: unknown) => void, onError: (error: Error) => void): Promise<string>;
    readAsking(slot: ReadSlot, path: string): boolean;
    askLatest(slot: ReadSlot, asking: string, request: Promise<unknown>, onGot: (got: unknown) => void, onError: (error: Error) => void): Promise<string>;
    readDrop(slot: ReadSlot): void;
    writeLatest(slot: ReadSlot, request: Promise<unknown>, end: WriteEnd): Promise<string>;
    writeNext(slot: ReadSlot, build: () => Promise<unknown> | null, end: NextWriteEnd): void;
  };
  return { ...run, waiting, hold };
}

test("three reads of one place, some refused, delivered in every order: what is shown is the answer to the last one asked, or nothing yet", async () => {
  const paths = ["/list?days=30", "/list?days=7", "/list?days=1"];
  for (const refused of [[], [0], [1], [2], [0, 1], [0, 1, 2]]) {
    for (const order of orders([0, 1, 2])) {
      const { readSlot, readLatest, waiting } = page(), slot = readSlot(), outcomes: Promise<string>[] = [];
      let shown: unknown = "nothing yet";
      for (const path of paths) outcomes.push(readLatest(slot, path, got => { shown = got; }, error => { shown = error.message; }));
      for (const at of order) {
        if (refused.includes(at)) waiting[at]!.refuse(new Error(`refused ${paths[at]}`)); else waiting[at]!.answer(`rows of ${paths[at]}`);
        await settle();
        const last = refused.includes(2) ? `refused ${paths[2]}` : `rows of ${paths[2]}`;
        assert.equal(shown, order.indexOf(2) <= order.indexOf(at) ? last : "nothing yet", `refused ${refused}, delivered ${order}, after ${at}`);
      }
      assert.deepEqual(await Promise.all(outcomes), ["old", "old", refused.includes(2) ? "failed" : "got"]);
    }
  }
});

test("a read asked before a write finished never replaces what the write left, whichever answer arrives first", async () => {
  for (const order of orders(["read", "write"])) {
    const { readSlot, readLatest, writeLatest, waiting, hold } = page(), slot = readSlot();
    let shown: unknown = "before";
    const read = readLatest(slot, "/whole", got => { shown = got; }, () => { shown = "failed"; });
    const write = writeLatest(slot, hold("POST /whole"), { whole: got => { shown = got; }, failed: () => { shown = "failed"; }, again: () => assert.fail("one write alone is not read again") });
    for (const which of order) { waiting[which === "read" ? 0 : 1]!.answer(which === "read" ? "as it was before the write" : "as the write left it"); await settle(); }
    assert.equal(shown, "as the write left it", `delivered ${order}`);
    // Delivered first, the read was still what was asked and was shown until the write's answer replaced it.
    assert.deepEqual([await read, await write], [order[0] === "read" ? "got" : "written", "got"]);
  }
});

test("two writes on their way at once, answered in either order, either refused: neither answer is taken in, and the thing is read again once, after both", async () => {
  for (const order of orders([0, 1])) {
    for (const refused of [[], [0], [1], [0, 1]]) {
      const { readSlot, readLatest, writeLatest, waiting, hold } = page(), slot = readSlot(), told: string[] = [], done: unknown[] = [];
      let shown: unknown = "before", reads = 0;
      const readAgain = () => { reads++; void readLatest(slot, "/whole", got => { shown = got; }, error => { told.push(error.message); }); };
      const writes = [0, 1].map(at => writeLatest(slot, hold(`POST ${at}`), { whole: got => { shown = got; }, done: () => { done.push(at); }, failed: error => { told.push(error.message); }, again: readAgain }));
      for (const at of order) {
        assert.equal(reads, 0, "not read again while a write is on its way");
        if (refused.includes(at)) waiting[at]!.refuse(new Error(`refused ${at}`)); else waiting[at]!.answer(`after write ${at} alone`);
        await settle();
      }
      assert.equal(shown, "before", "what one write answered may lack what the other did");
      assert.equal(reads, 1, `delivered ${order}, refused ${refused}`);
      assert.deepEqual(told.sort(), refused.map(at => `refused ${at}`));
      assert.deepEqual(done.sort(), [0, 1].filter(at => !refused.includes(at)), "what a success does besides is done for each that succeeded");
      waiting[2]!.answer("what the server holds"); await settle();
      assert.equal(shown, "what the server holds");
      assert.deepEqual(await Promise.all(writes), [0, 1].map(at => refused.includes(at) ? "failed" : "again"));
    }
  }
});

test("a write to a list read under filters is never taken in: the list is read again; a write refused alone is told and sends nothing more", async () => {
  const { readSlot, writeLatest, waiting, hold } = page(), slot = readSlot(), told: string[] = [];
  let reads = 0;
  const done = writeLatest(slot, hold("POST /list/discard"), { failed: error => { told.push(error.message); }, again: () => { reads++; } });
  waiting[0]!.answer({ rows: ["every row, under no filter"] }); await settle();
  assert.deepEqual([await done, reads], ["again", 1]);
  const refused = writeLatest(slot, hold("POST /list/discard"), { failed: error => { told.push(error.message); }, again: () => { reads++; } });
  waiting[1]!.refuse(new Error("no")); await settle();
  assert.deepEqual([await refused, reads, told, waiting.length], ["failed", 1, ["no"], 2], "the caller decides what a refusal reads again; nothing is sent again");
});

test("a slot says what it is asking until that answer arrives: the same question need not be asked again, another address or a later moment is a new one", async () => {
  const { readSlot, readLatest, readAsking, waiting } = page(), slot = readSlot();
  assert.equal(readAsking(slot, "/list?days=7"), false, "nothing asked yet");
  void readLatest(slot, "/list?days=7", () => {}, () => {});
  assert.deepEqual([readAsking(slot, "/list?days=7"), readAsking(slot, "/list?days=1")], [true, false]);
  void readLatest(slot, "/list?days=1", () => {}, () => {});
  waiting[0]!.answer("seven days, late"); await settle();
  assert.deepEqual([readAsking(slot, "/list?days=7"), readAsking(slot, "/list?days=1")], [false, true], "the earlier answer arriving does not end the later asking");
  waiting[1]!.refuse(new Error("down")); await settle();
  assert.equal(readAsking(slot, "/list?days=1"), false, "a failure ends it too: the next draw may ask again");
});

test("an answer to something sent is held by the same rule as a read, and one the person walked away from is never taken in", async () => {
  const { readSlot, askLatest, readDrop, readAsking, waiting, hold } = page(), slot = readSlot(), taken: unknown[] = [], told: string[] = [];
  const first = askLatest(slot, "preview", hold("POST /preview one"), value => { taken.push(value); }, error => { told.push(error.message); });
  const second = askLatest(slot, "preview", hold("POST /preview two"), value => { taken.push(value); }, error => { told.push(error.message); });
  waiting[1]!.answer("the second file"); waiting[0]!.answer("the first file, late"); await settle();
  assert.deepEqual([await first, await second, taken], ["old", "got", ["the second file"]]);
  const left = askLatest(slot, "preview", hold("POST /preview three"), value => { taken.push(value); }, error => { told.push(error.message); });
  readDrop(slot);
  assert.equal(readAsking(slot, "preview"), false, "nothing is being asked once it is dropped");
  waiting[2]!.refuse(new Error("too late to matter")); await settle();
  assert.deepEqual([await left, taken, told], ["old", ["the second file"], []], "neither its answer nor its failure is shown");
});

test("writes worked out from what is held go one at a time, each from what the one before left, answered or refused; one with nothing to say sends nothing", async () => {
  for (const refused of orders([false, false, true]).map(order => order.indexOf(true)).filter((at, index, all) => all.indexOf(at) === index).concat([-1])) {
    const { readSlot, readLatest, writeNext, waiting, hold } = page(), slot = readSlot(), told: string[] = [];
    // What the server holds and what the page holds: a list, and each write adds one entry to the list held.
    let server: string[] = [], held: string[] = [];
    const add = (entry: string) => writeNext(slot, () => held.includes(entry) ? null : hold(JSON.stringify([...held, entry])),
      { whole: got => { held = got as string[]; }, failed: error => { told.push(error.message); } });
    void readLatest(slot, "/list", got => { held = got as string[]; }, () => {});
    add("a"); add("b"); add("c"); await settle();
    assert.deepEqual(waiting.map(request => request.path), ["/list", '["a"]'], "only the first is sent");
    for (let at = 0; at < 3; at++) {
      const request = waiting.at(-1)!;
      if (at === refused) request.refuse(new Error("refused " + at)); else { server = JSON.parse(request.path); request.answer(server); }
      await settle();
    }
    waiting[0]!.answer(["from before the writes"]); await settle();
    add(held[0]!); await settle();
    assert.equal(waiting.length, 4, "three writes and the read: an entry already held had nothing to say");
    assert.deepEqual(held, server, `refused ${refused}: what is shown is what the server holds`);
    assert.deepEqual(held, ["a", "b", "c"].filter((_entry, at) => at !== refused), "and every change that was not refused is in it");
    assert.deepEqual(told, refused < 0 ? [] : ["refused " + refused]);
  }
});
