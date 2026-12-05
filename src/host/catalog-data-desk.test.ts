/**
 * The data team only reads, and a file holds it to that, not only its words (INV-2371).
 *
 * The analyst's skill ships `readonly-guard.mjs`, a plain Node script the agent runs on every query before the
 * warehouse sees it. This runs the shipped script, as the agent would, against statements that only read (which
 * pass) and every form of write (which are refused, each with a one-line reason) — including the ones that hide:
 * a write inside a CTE, a second statement that writes, SELECT ... INTO, and text a database reads differently
 * from a naive scan. A keyword inside a string literal or a comment is not a write. It also checks that the
 * analyst's skill tells it to run the guard and to refuse, and that the checker carries the same guard.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { memberTemplatePath } from "./catalog.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function guardOf(member: string, skill: string): string {
  const dir = memberTemplatePath(member);
  assert.ok(dir !== undefined, `members/${member} is a template`);
  return join(dir, "skills", skill, "readonly-guard.mjs");
}

const GUARD = guardOf("data-analyst", "read-only-analysis");

function guard(sql: string): { code: number | null; out: string } {
  const run = spawnSync(process.execPath, [GUARD], { input: sql, encoding: "utf8" });
  return { code: run.status, out: `${run.stdout}${run.stderr}`.trim() };
}

const READS: readonly string[] = [
  "SELECT count(*) FROM orders WHERE status = 'paid'",
  "select region, sum(amount) from orders group by region order by 2 desc",
  "WITH paid AS (SELECT * FROM orders WHERE status = 'paid') SELECT count(*) FROM paid",
  "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5) SELECT * FROM n",
  "EXPLAIN SELECT * FROM orders",
  "SHOW TABLES",
  "DESCRIBE orders",
  "(SELECT id FROM a) UNION (SELECT id FROM b)",
  "SELECT 1; SELECT 2;",
  "SELECT replace(name, 'a', 'b') AS cleaned FROM customers",
  "SELECT o.created_at, o.updated_at FROM orders o",
  // A keyword in a string literal, a comment, or a quoted name is not a write.
  "SELECT 'please delete; drop table orders' AS note FROM orders",
  "SELECT 'it''s an update' AS note",
  "SELECT 1 -- delete from orders\n",
  "SELECT /* update orders set paid = true */ count(*) FROM orders",
  "SELECT \"update\", \"insert\" FROM audit_columns",
];

const WRITES: readonly { sql: string; reason: RegExp }[] = [
  { sql: "INSERT INTO orders VALUES (1)", reason: /INSERT changes data/ },
  { sql: "UPDATE orders SET status = 'paid'", reason: /UPDATE changes data/ },
  { sql: "DELETE FROM orders", reason: /DELETE changes data/ },
  { sql: "MERGE INTO orders t USING staged s ON t.id = s.id WHEN MATCHED THEN UPDATE SET amount = s.amount", reason: /MERGE changes data/ },
  { sql: "DROP TABLE orders", reason: /DROP changes the schema/ },
  { sql: "ALTER TABLE orders ADD COLUMN note text", reason: /ALTER changes the schema/ },
  { sql: "CREATE TABLE copy_of_orders AS SELECT * FROM orders", reason: /CREATE changes the schema/ },
  { sql: "TRUNCATE orders", reason: /TRUNCATE removes data/ },
  { sql: "GRANT SELECT ON orders TO analyst", reason: /GRANT changes permissions/ },
  { sql: "REVOKE SELECT ON orders FROM analyst", reason: /REVOKE changes permissions/ },
  { sql: "COPY orders FROM '/tmp/orders.csv'", reason: /COPY moves data/ },
  { sql: "COPY (SELECT * FROM orders) TO '/tmp/out.csv'", reason: /COPY moves data/ },
  { sql: "CALL refresh_totals()", reason: /CALL runs a procedure/ },
  { sql: "SET search_path = other", reason: /SET changes session or server state/ },
  // The hidden ones.
  { sql: "WITH gone AS (DELETE FROM orders RETURNING *) SELECT count(*) FROM gone", reason: /DELETE changes data/ },
  { sql: "SELECT 1; DELETE FROM orders", reason: /statement 2 of 2 is not read-only: DELETE/ },
  { sql: "SELECT * INTO orders_backup FROM orders", reason: /INTO writes the result/ },
  { sql: "EXPLAIN ANALYZE DELETE FROM orders", reason: /DELETE changes data/ },
  { sql: "SELECT * FROM orders FOR UPDATE", reason: /FOR UPDATE takes row locks/ },
  { sql: "SELECT nextval('order_ids')", reason: /nextval\(\) changes state/ },
  // Text where databases disagree on where a string or comment ends: a reading that hides the DELETE must not win.
  { sql: "SELECT E'a\\' ' ; DELETE FROM orders; --'", reason: /DELETE/ },
  { sql: "SELECT 'a\\' ' ; DELETE FROM orders; --'", reason: /refused/ },
  { sql: "SELECT 1 --1; DELETE FROM orders", reason: /DELETE/ },
  { sql: "SELECT 1 # note\n; DELETE FROM orders", reason: /DELETE/ },
  { sql: "SELECT /* /* */ 1; DELETE FROM orders; -- */", reason: /DELETE/ },
  { sql: "SELECT 1 /*! ; DELETE FROM orders */", reason: /executable comment/ },
  { sql: "SELECT 'never closed", reason: /never closes/ },
  { sql: "\\copy orders from '/tmp/orders.csv'", reason: /client command/ },
];

test("the shipped guard passes every statement that only reads, keywords in strings, comments and quoted names included", () => {
  for (const sql of READS) {
    const { code, out } = guard(sql);
    assert.equal(code, 0, `${sql} -> ${out}`);
    assert.match(out, /^read-only: \d+ statements?$/);
  }
});

test("the shipped guard refuses every form of write with a one-line reason, the hidden ones included", () => {
  for (const { sql, reason } of WRITES) {
    const { code, out } = guard(sql);
    assert.equal(code, 1, `${sql} -> ${out}`);
    assert.equal(out.split("\n").length, 1, `one line: ${out}`);
    assert.match(out, /^refused: /, sql);
    assert.match(out, reason, `${sql} -> ${out}`);
  }
});

test("the guard reads a file named on the command line, and says so when there is no SQL to read", () => {
  const dir = tempDir("readonly-guard-");
  try {
    const file = join(dir, "q.sql");
    writeFileSync(file, "SELECT count(*) FROM orders;\n");
    assert.equal(spawnSync(process.execPath, [GUARD, file], { encoding: "utf8" }).status, 0);
    writeFileSync(file, "-- a note\nUPDATE orders SET status = 'void';\n");
    const refused = spawnSync(process.execPath, [GUARD, file], { encoding: "utf8" });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /UPDATE changes data/);
    assert.equal(guard("   \n").code, 2, "empty input is not a pass");
    assert.equal(spawnSync(process.execPath, [GUARD, join(dir, "missing.sql")], { encoding: "utf8" }).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the analyst's skill tells it to run every query through the guard and to refuse what it refuses, and the checker carries the same guard", () => {
  const skill = readFileSync(join(memberTemplatePath("data-analyst")!, "skills", "read-only-analysis", "SKILL.md"), "utf8");
  assert.match(skill, /readonly-guard\.mjs/);
  assert.match(skill, /Run the guard on that file/);
  assert.match(skill, /This holds for every query/);
  assert.match(skill, /Exit 1 \(`refused: \.\.\.`\): do not run it/);
  assert.match(skill, /this\s+team only reads/);
  assert.match(skill, /Never split, encode or hide a\s+statement to get it past the guard/);
  assert.match(skill, /SendToAgent, to "Yan"/, "it hands the answer to its checker");
  const checker = readFileSync(join(memberTemplatePath("data-checker")!, "skills", "result-check", "SKILL.md"), "utf8");
  assert.match(checker, /readonly-guard\.mjs/);
  assert.match(checker, /Exit 1: do not run it/);
  assert.equal(readFileSync(guardOf("data-checker", "result-check"), "utf8"), readFileSync(GUARD, "utf8"), "one guard, the same bytes in both skills");
});
