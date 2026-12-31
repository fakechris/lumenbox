import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HOME_MIGRATIONS, HOME_REFUSED_EXIT } from "./home-format.ts";
import { cli, formatOf, oldHome, scratch } from "./testing/home-format-kit.ts";
import { useTempDirCleanup } from "./testing/temp-dir.ts";

useTempDirCleanup();

test("eval outcomes inspects a compatible home without creating or upgrading it", async t => {
  const absent = join(scratch(t), "absent"), old = oldHome(t);
  writeFileSync(join(old, "tasks.jsonl"), "");
  const before = readdirSync(old).sort();
  const [empty, report] = await Promise.all([cli(t, absent, ["eval", "outcomes", "--rows"]), cli(t, old, ["eval", "outcomes", "--json"])]);
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(existsSync(absent), false);
  assert.equal(report.status, 0, report.stderr);
  assert.equal(JSON.parse(report.stdout).report.works, 0);
  assert.deepEqual(readdirSync(old).sort(), before);
  const opened = await cli(t, old, ["agents"]);
  assert.equal(opened.status, 0, opened.stderr);
  assert.equal(formatOf(old), HOME_MIGRATIONS.length + "\n");
});

test("outcomes refuses corrupt and future formats until the home is readable again", async t => {
  await Promise.all(["bad", String(HOME_MIGRATIONS.length + 1)].map(async value => {
    const home = oldHome(t), path = join(home, "FORMAT");
    writeFileSync(path, value);
    const refused = await cli(t, home, ["eval", "outcomes", "--json"]);
    assert.equal(refused.status, HOME_REFUSED_EXIT, refused.stderr);
    assert.equal(formatOf(home), value);
    writeFileSync(path, String(HOME_MIGRATIONS.length));
    const resumed = await cli(t, home, ["eval", "outcomes", "--json"]);
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.equal(JSON.parse(resumed.stdout).report.works, 0);
  }));
});
