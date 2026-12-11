/** A borrowed desktop the box would not take back is asked back at the next borrow on that box, not only when the box reconnects (INV-2852). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { BorrowedDesktops } from "./borrowed-desktop.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("a return that failed is retried at the next borrow, and its desktop is free again without the box reconnecting", async () => {
  const dir = tempDir("agentbox-borrowed-return-");
  const lent = new Map<string, { agentId: string; conversation: string; boxId: string; index: number }>();
  const lease = {
    lend: (loan: { agentId: string; conversation: string; boxId: string; index: number }) => { lent.set(loan.conversation, loan); return true; },
    lentTo: (_agent: string, conversation: string) => lent.get(conversation)?.index,
    lentOn: () => [...lent.values()].map(loan => loan.index),
    giveBack: (_agent: string, conversation: string) => { const loan = lent.get(conversation); lent.delete(conversation); return loan; },
    loans: () => [...lent.values()],
  };
  const registry = {
    boxOf: () => ({ id: "box-1", name: "Box" }), displayIndexFor: () => 1, boxOwnerTokenFor: () => "owner", agentsIn: () => [{ profile: { displayIndex: 1 } }], tryGet: () => ({}),
    resolve: (name: string) => ({ id: name }),
    // Desktops 2 and 3 exist to lend; the lowest not taken.
    nextDisplayIndex: (_agent: undefined, _box: string, taken: number[]) => [2, 3, 99].find(index => !taken.includes(index))!,
  };
  let boxAnswers = false;
  const returned: number[] = [], borrowed: number[] = [];
  const box = {
    borrowDisplay: async ({ index }: { index: number }) => { borrowed.push(index); return { copied: [] }; },
    returnDisplay: async ({ index }: { index: number }) => { if (!boxAnswers) throw new Error("timed out after 60 s"); returned.push(index); return { stopped: true }; },
    ensureDisplay: async () => ({}),
  };
  const desktops = new BorrowedDesktops({ lease, registry, boxFor: () => box, boxById: () => box, path: join(dir, "borrowed-desktops.json") } as never);

  assert.deepEqual(await desktops.borrow("ada", "routine-a"), { index: 2 });
  await desktops.giveBack("ada", "routine-a"); // the box does not answer in time: the desktop stays up, and is not free
  assert.deepEqual(returned, []);

  boxAnswers = true;
  assert.deepEqual(await desktops.borrow("ada", "routine-b"), { index: 2 }, "the next run gets the desktop the first could not give back");
  assert.deepEqual(returned, [2], "which was given back first");
  assert.deepEqual(borrowed, [2, 2]);
});
