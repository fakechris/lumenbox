import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TurnLedger } from "./resume.ts";
import { fixture, killAt, type Killed } from "./testing/admission-handoff-kit.ts";

// Each cut kills two children in turn over one home. The two cuts' chains start now, together;
// each cut awaits its own (INV-3005: see the kit).
const points = ["resume-setup", "resume-before-close"];
async function killTwice(root: string, point: string): Promise<Killed[]> {
  const kills: Killed[] = [];
  for (const stage of ["begin-before-start", point]) {
    const killed = await killAt(root, stage);
    kills.push(killed);
    if (killed.signal !== "SIGKILL") break;
  }
  return kills;
}
const runs = new Map(points.map(point => {
  const root = mkdtempSync(join(tmpdir(), "resume-kill-"));
  return [point, { root, kills: killTwice(root, point) }];
}));

for (const point of points) {
  test(`a second SIGKILL at ${point} preserves the admitted continuation and principal`, async () => {
    const { root, kills } = runs.get(point)!;
    for (const killed of await kills) assert.equal(killed.signal, "SIGKILL", killed.stderr);
    const f = fixture(root);
    try {
      assert.equal(f.orch.bus.recover(), 1);
      assert.equal(f.orch.resumeInterrupted().resumed, 0, "the queued continuation already owns recovery");
      await f.orch.settle();
      assert.deepEqual(new TurnLedger(f.turnsPath).interrupted(), []);
      const rows = readFileSync(join(root, "usage.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
      assert.deepEqual(rows.filter(row => row.kind === "turn").map(row => row.principal), ["alice"]);
    } finally { f.cleanup(); }
  });
}
