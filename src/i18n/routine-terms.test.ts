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

test("installation mode, staff assignment and sandbox access have distinct names", () => {
  assert.match(tr("ui.installation.personal-only", "en"), /single-machine installation/);
  assert.match(tr("ui.installation.personal-only", "zh"), /单机部署/);
  assert.match(tr("ui.next.team.edition.organisation", "zh"), /^组织部署/);
  assert.match(tr("ui.next.team.edition.organisation", "en"), /^Organisation installation/);
  assert.equal(tr("ui.next.topo.statMembers", "en"), "Staff");
  assert.equal(tr("ui.next.topo.statMembers", "zh"), "组织成员");
  for (const key of ["ui.next.topo.filter.personal", "ui.next.devices.sandboxPersonal", "ui.next.apps.scope.sandbox"]) {
    assert.equal(tr(key, "en"), "Staff sandbox");
    assert.equal(tr(key, "zh"), "成员沙盒");
  }
  assert.equal(tr("ui.merge.store.box-members", "en"), "sandbox members");
  assert.equal(tr("ui.merge.store.box-members", "zh"), "沙盒成员");
});
