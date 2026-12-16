import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { captureWrites, executionWrites } from "./testing/execution-writes.ts";
import { tasks } from "./testing/completion-tasks.ts";
import { MissedDispatch, completeHandoff, handoffs, type Interruption } from "./testing/completion-workloads.ts";

useTempDirCleanup();

const seed = "INV-3124:completion:4";
test("scripted work finishes after a seeded interruption in each execution family", async t => {
  const sites = executionWrites();
  const previous = process.env.AGENTBOX_HOME;
  t.after(() => { if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous; });
  const failures: string[] = [];
  let missed = 0, attempts = 0, completed = 0;
  const trial = async (name: string, run: (dir: string, cut: Interruption) => Promise<void>) => {
    const dir = tempDir("completion-");
    attempts++;
    process.env.AGENTBOX_HOME = dir;
    try {
      await run(dir, async (file, record) => {
        const candidates: { image: string; site: string }[] = [];
        await captureWrites(sites.filter(s => s.file === file), site => {
          const image = tempDir("restored-");
          cpSync(dir, image, { recursive: true });
          candidates.push({ image, site });
        }, record);
        assert.ok(candidates.length, `No writes for ${file}`);
        const index = createHash("sha256").update(seed + name).digest().readUInt32BE() % candidates.length;
        const { image, site } = candidates[index]!;
        t.diagnostic(`${name} after ${site} (${index + 1}/${candidates.length})`);
        process.env.AGENTBOX_HOME = image;
        return image;
      });
      completed++;
    } catch (error) {
      if (error instanceof MissedDispatch) missed++;
      failures.push(`${name}: ${error instanceof Error ? error.stack : String(error)}`);
    }
  };
  for (const shape of Object.keys(handoffs) as (keyof typeof handoffs)[]) await trial(shape, (dir, cut) => completeHandoff(shape, dir, cut));
  for (const [name, run] of Object.entries(tasks)) await trial(name, run);
  t.diagnostic(`${seed} completed ${completed}/${attempts}, missing progress ${missed}`);
  assert.equal(attempts, 15);
  assert.deepEqual(failures, []);
  assert.equal(completed, attempts);
  assert.equal(missed, 0);
});
