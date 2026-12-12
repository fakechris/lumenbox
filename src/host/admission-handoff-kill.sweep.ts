import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { killAt, restartHasOneOwner } from "./testing/admission-handoff-kit.ts";

// Kills before the turn starts. Both children start now, together; each cut awaits its own
// (INV-3005: see the kit). The cuts killed during the turn are in admission-handoff-kill-turn.
const points = ["setup", "begin-before-start"] as const;
const runs = new Map(points.map(point => {
  const root = mkdtempSync(join(tmpdir(), "admission-kill-"));
  return [point, { root, killed: killAt(root, point) }];
}));

for (const point of points) {
  test(`SIGKILL at ${point}: restart has exactly one owner and delivers one reply`, async () => {
    const run = runs.get(point)!;
    await restartHasOneOwner(run.root, point, await run.killed);
  });
}
