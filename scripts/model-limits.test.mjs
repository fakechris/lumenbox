import { test } from "node:test";
import assert from "node:assert/strict";
import { select } from "./model-limits.mjs";

const fixture = () => Object.fromEntries([
  "openai", "anthropic", "minimax-cn", "minimax", "zai", "zhipuai", "moonshotai-cn", "moonshotai",
  "openrouter", "siliconflow", "siliconflow-cn", "deepseek", "opencode-go",
].map(id => [id, { id, models: {} }]));

test("a disagreement omits only that provider's entry and records both limits", () => {
  const source = fixture();
  const model = { id: "same", limit: { context: 200, input: 150, output: 50 }, tool_call: true, cost: { input: 0, extra: "ignore" } };
  source.deepseek.models.same = source["opencode-go"].models.same = model;
  const result = select(source, { same: { litellm_provider: "deepseek", max_input_tokens: 150, max_output_tokens: 30 } }, {});
  assert.deepEqual(result.conflicts, [["deepseek", "same", "output", 50, 30]]);
  assert.deepEqual(result.rows, [["opencode-go", "opencode-go", "same", model.limit, { input: 0 }, "single"]]);
});

test("matching a separate input ceiling is independent of the total context", () => {
  const source = fixture();
  source.openai.models.a = { id: "a", limit: { context: 200, input: 150, output: 50 } };
  const result = select(source, { "openai/a": { litellm_provider: "openai", max_input_tokens: 150 } }, { openai: ["a", "A"] });
  assert.equal(result.rows[0].at(-1), "input");
  assert.deepEqual(result.missing, [["openai", "A"]]);
  source.openai.models.a.limit.output = -1;
  assert.throws(() => select(source, {}, { openai: ["a"] }), /Invalid limits/);
});
