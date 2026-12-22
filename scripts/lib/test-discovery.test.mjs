import assert from "node:assert/strict";
import { test } from "node:test";
import { missingEntries } from "./test-discovery.mjs";

test("more cases or duplicate reports cannot hide an undiscovered file", () => {
  const files = ["src/one.test.ts", "scripts/two.test.mjs", "src/kill.sweep.ts"];
  const line = file => "# TEST_ENTRY " + JSON.stringify(file);
  const tap = [line(files[0]), line(files[0]), line(files[2]), "# pass 9999"].join("\n");
  assert.deepEqual(missingEntries(files, tap), [files[1]]);
  assert.deepEqual(missingEntries(files, files.map(line).join("\n")), []);
});
