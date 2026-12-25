/** A refused write asks for the path once and tries once more; any other failure is not repeated. The refusals are made here: a suite run as root is refused nothing. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writable } from "./own-workspace.ts";

const failure = (code: string) => Object.assign(new Error(`${code}: open '/work/f'`), { code });

test("a write refused for its owner goes through once the path is given back", async () => {
  for (const code of ["EACCES", "EPERM"]) {
    let ours = false;
    const asked: string[] = [];
    const written = await writable("/work/f", async () => { if (!ours) throw failure(code); return "written"; }, async path => { asked.push(path); ours = true; });
    assert.equal(written, "written");
    assert.deepEqual(asked, ["/work/f"]);
  }
});

test("a path that stays refused answers with the refusal, after one more try", async () => {
  let tries = 0;
  await assert.rejects(writable("/work/f", async () => { tries++; throw failure("EACCES"); }, async () => {}), { code: "EACCES" });
  assert.equal(tries, 2);
});

test("a failure that is not about permission is not tried again", async () => {
  let tries = 0;
  await assert.rejects(writable("/work/f", async () => { tries++; throw failure("ENOSPC"); }, async () => assert.fail("nothing to give back")), { code: "ENOSPC" });
  assert.equal(tries, 1);
});
