/**
 * The crash sweep (INV-1332) at the third model call and the write step: the host dies at each of these
 * boundaries of one turn, a new host comes up on the same directory, and the rules of docs/04 §16
 * are checked at each cut. The rules, the dying host and the other files of the sweep are in
 * testing/crash-sweep-kit.ts (INV-3005).
 */
import { test } from "node:test";
import { CUT_GROUPS, restartAndCheck, startDeaths } from "./testing/crash-sweep-kit.ts";

const cuts = CUT_GROUPS.write;
const deaths = startDeaths(cuts);
for (const point of cuts) {
  test(`crash sweep: the host dies at ${point}`, async () => {
    const entry = deaths.get(point)!;
    await restartAndCheck(point, entry.root, await entry.died);
  });
}
