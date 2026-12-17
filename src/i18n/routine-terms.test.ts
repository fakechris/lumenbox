/**
 * One Chinese name for a routine (INV-3241). The page called the same thing 自动化, 例行任务 and 例程, and a person looking
 * for their timed tasks found none of those words meant it. Every Chinese string here says 定时任务.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tr } from "./messages.ts";

test("the Chinese page has one name for a routine", () => {
  const dir = import.meta.dirname;
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
    readFileSync(join(dir, name), "utf8").split("\n").forEach((line, index) => {
      if (/例行任务|例程|自动化/.test(line)) found.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(found, [], "use 定时任务");
  assert.equal(tr("ui.next.side.auto", "zh"), "定时任务");
  assert.equal(tr("ui.next.nav.auto", "zh"), "定时任务");
  assert.equal(tr("ui.next.side.auto", "en"), "Automation", "English is unchanged");
});
