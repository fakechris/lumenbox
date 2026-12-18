import assert from "node:assert/strict";
import { cpSync, rmSync } from "node:fs";
import { test } from "node:test";
import { CUTS, dieAt, restartAndCheck, rootFor } from "./testing/crash-sweep-kit.ts";

// Each branch begins at the same real SIGKILL image. Kill the second host during
// a different tool, then require the third to finish all three steps and deliver once.
// Neither the resume limit nor the normal work and admission policy is overridden.
test("scripted work finishes across admission and in-turn process deaths", async t => {
  const seed = rootFor();
  t.after(() => rmSync(seed, { recursive: true, force: true }));
  const queued = await dieAt("admitted", seed);
  assert.equal(queued.signal, "SIGKILL", queued.stderr);
  const cuts = CUTS.filter(cut => cut.startsWith("effect:") && cut.endsWith(":after"));
  assert.ok(cuts.length > 0);
  let completed = 0, refused = 0, replays = 0;
  const failures: unknown[] = [];
  for (const cut of cuts) {
    const root = rootFor();
    try {
      cpSync(seed, root, { recursive: true });
      const interrupted = await dieAt(cut, root, true);
      if (interrupted.code === 65) refused++;
      replays++;
      await restartAndCheck(cut, root, interrupted, count => {
        replays++;
        if (count === 0) refused++;
      });
      completed++;
    } catch (error) { failures.push(error); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
  t.diagnostic("Scripted repeated-restart completion: " + completed + "/" + cuts.length + ". Legitimate replays blocked: " + refused + "/" + replays + ".");
  if (failures.length) throw new AggregateError(failures, failures.map(String).join("\n"));
  assert.equal(replays, cuts.length * 2);
  assert.equal(refused, 0);
  assert.equal(completed, cuts.length);
});
