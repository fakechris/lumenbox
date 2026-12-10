/**
 * Two rotations of one box's token asked for at once (INV-2848).
 *
 * Both used to write the same `<file>.next`: the first to come back renamed the second's token over
 * the token file while switching its live client to its own, and the second then failed on a file
 * that was no longer there. The file held one token and the connection another, which the box did
 * not accept, until the host was restarted.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rotateBoxToken, type RotatableBox } from "./token-rotation.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** A box as boxd keeps tokens: the current one, and one a rotation named; a call is made with the token the client holds. */
function fakeBox(initial: string) {
  const state = { current: initial, pending: undefined as string | undefined, client: initial, refused: 0 };
  const accepts = () => state.client === state.current || state.client === state.pending;
  const box: RotatableBox = {
    async rotateToken(next) {
      const presented = accepts();
      await new Promise(resolve => setImmediate(resolve)); // the request is on its way: the other rotation gets to run
      if (!presented) { state.refused += 1; throw new Error("Unauthorized"); }
      state.pending = next;
    },
    useToken(next) { state.client = next; },
    async confirmToken() {
      if (state.client !== state.pending) { state.refused += 1; throw new Error("only the token a rotation named can confirm it"); }
      state.current = state.pending!;
      state.pending = undefined;
      return { overlapUntil: "2026-12-10T00:05:00.000Z" };
    },
  };
  return { state, box };
}

test("two rotations at once run one after the other: the file, the live client and the box end on the same token", async () => {
  const dir = tempDir("token-rotation-");
  try {
    const tokenFile = join(dir, "box.token");
    writeFileSync(tokenFile, "old-token\n", { mode: 0o600 });
    const { state, box } = fakeBox("old-token");
    const also: string[] = [];
    const rotate = () => rotateBoxToken({ box, tokenFile, label: "Box", alsoUse: next => also.push(next) });
    const results = await Promise.allSettled([rotate(), rotate()]);
    assert.deepEqual(results.map(result => result.status), ["fulfilled", "fulfilled"], JSON.stringify(results));
    assert.ok(results.every(result => result.status === "fulfilled" && result.value.confirmed), "each rotation was confirmed");
    const saved = readFileSync(tokenFile, "utf8").trim();
    assert.equal(state.client, saved, "the live client holds the token that was saved");
    assert.equal(state.current, saved, "and the box has made it the token");
    assert.equal(also.at(-1), saved, "every other holder was told the same one");
    assert.equal(state.refused, 0, "the box refused nothing");
    assert.notEqual(saved, "old-token");
    assert.deepEqual(readdirSync(dir), ["box.token"], "nothing is left beside the token file");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a rotation the box refuses changes nothing, leaves nothing beside the file, and does not hold up the next", async () => {
  const dir = tempDir("token-rotation-");
  try {
    const tokenFile = join(dir, "box.token");
    writeFileSync(tokenFile, "old-token\n", { mode: 0o600 });
    const { state, box } = fakeBox("old-token");
    let fail = true;
    const flaky: RotatableBox = { ...box, rotateToken: async next => { if (fail) { fail = false; throw new Error("the box is away"); } return box.rotateToken(next); } };
    const [first, second] = await Promise.allSettled([rotateBoxToken({ box: flaky, tokenFile, label: "Box" }), rotateBoxToken({ box: flaky, tokenFile, label: "Box" })]);
    assert.equal(first.status, "rejected");
    assert.match(String((first as PromiseRejectedResult).reason), /did not take a new token, so nothing changed/);
    assert.equal(second.status, "fulfilled");
    assert.equal(state.client, readFileSync(tokenFile, "utf8").trim());
    assert.deepEqual(readdirSync(dir), ["box.token"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
