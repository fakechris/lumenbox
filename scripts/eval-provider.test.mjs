import assert from "node:assert/strict";
import test from "node:test";
import { evalProvider } from "./lib/eval-provider.mjs";

test("a pinned evaluation changes only the model on its built-in route", () => {
  const original = evalProvider("minimax");
  const flash = evalProvider("minimax:MiniMax-M3.1-Flash");
  assert.equal(flash.profile.model, "MiniMax-M3.1-Flash");
  assert.equal(flash.baseUrl, original.baseUrl);
  assert.equal(flash.profile.keyEnv, original.profile.keyEnv);
  assert.equal(flash.route, `minimax/${original.baseUrl}/MiniMax-M3.1-Flash`);
  assert.equal(evalProvider("minimax").profile.model, original.profile.model);
});

test("an invalid model or route fails instead of falling back", () => {
  for (const label of ["custom", "compatible", "minimax:", "minimax:unknown", "minimax:MiniMax-M3.1-Flash:other", "openai:MiniMax-M3.1-Flash"]) {
    assert.throws(() => evalProvider(label));
  }
});
