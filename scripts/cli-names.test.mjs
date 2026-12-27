import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("both CLI names run the same entry point from the package and the checkout", () => {
  const read = name => JSON.parse(readFileSync(new URL("../" + name, import.meta.url), "utf8"));
  const pkg = read("package.json");
  const locked = read("package-lock.json").packages[""];
  for (const name of ["lumenbox", "agentbox"]) {
    assert.equal(pkg.bin[name], "./dist/cli.js");
    assert.equal(locked.bin[name], "dist/cli.js");
    assert.equal(pkg.scripts[name], pkg.scripts.lumenbox);
  }
  assert.match(pkg.scripts.lumenbox, /src\/cli\.ts$/);
});
