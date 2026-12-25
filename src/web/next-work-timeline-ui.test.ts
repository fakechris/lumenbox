/** The time axis page (INV-3592): which rows a chosen stretch of time keeps. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { NEXT_WORK_TIMELINE_JS } from "./next-work-timeline-ui.ts";

type Row = { spans: { at: number; ms?: number }[]; at?: number; until?: number };
const wtlBusy = new Function(`${NEXT_WORK_TIMELINE_JS}; return wtlBusy;`)() as (row: Row, lo: number, hi: number) => boolean;

test("a chosen stretch keeps a row for what it did inside it, not for having begun before and ended after", () => {
  const twice: Row = { spans: [{ at: 1_000, ms: 500 }, { at: 100_000, ms: 500 }], at: 1_000, until: 100_500 };
  assert.deepEqual([wtlBusy(twice, 50_000, 60_000), wtlBusy(twice, 1_200, 1_300), wtlBusy(twice, 99_000, 100_000)], [false, true, true], "idle between its two calls");
  // No end on record: drawn as a start and no length, so it is kept where it began and nowhere after.
  const open: Row = { spans: [{ at: 5_000 }], at: 5_000 };
  assert.deepEqual([wtlBusy(open, 4_000, 6_000), wtlBusy(open, 6_000, 9_000)], [true, false]);
  // No call details (or not this reader's to read): the usage record's first and last call are all there is.
  assert.deepEqual([wtlBusy({ spans: [], at: 1_000, until: 9_000 }, 4_000, 5_000), wtlBusy({ spans: [], at: 1_000, until: 2_000 }, 4_000, 5_000), wtlBusy({ spans: [] }, 0, 9_000)], [true, false, false]);
});
