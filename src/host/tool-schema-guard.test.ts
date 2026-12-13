import test from "node:test";
import assert from "node:assert/strict";
import { ToolSchemaGuard } from "./tool-schema-guard.ts";
import { buildTools } from "./tools.ts";

const tools = buildTools(true, true);

test("a call that leaves out one required field is refused by name and never counts toward the wire breaker (INV-2975)", () => {
  const guard = new ToolSchemaGuard();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const asked = guard.check("AskUser", { question: "Which directory?" }, tools);
    assert.equal(asked.ok, false, "not run without what the schema requires");
    assert.equal(asked.tripped, false, "a model leaving out one field is a model slip, not a wire fault");
    assert.match(asked.text ?? "", /missing: default/, "the model is told what to add");
    const misnamed = guard.check("read_file", { file: "/a" }, tools);
    assert.equal(misnamed.tripped, false, "a wrong key name still carried arguments, so the wire delivered them");
    assert.match(misnamed.text ?? "", /missing: path/);
  }
  assert.equal(guard.tripped, false);
  assert.doesNotThrow(() => guard.throwIfTripped());
});

test("two calls in a row that arrive with no arguments at all still trip the breaker, and a partial omission between them resets nothing (INV-2975)", () => {
  const guard = new ToolSchemaGuard();
  assert.equal(guard.check("bash", {}, tools).tripped, false, "one empty call is tolerated");
  assert.equal(guard.check("AskUser", { question: "q" }, tools).tripped, false);
  const second = guard.check("read_file", {}, tools);
  assert.equal(second.tripped, true, "the second empty call trips");
  assert.throws(() => guard.throwIfTripped(), (error: unknown) => (error as { code?: string }).code === "wire_protocol_error");
});

test("zero-arg tools between two empty calls neither trip nor hide the streak; a valid call clears it (INV-2959, INV-2975)", () => {
  const zeroArg = tools.find(tool => ((tool.input_schema as { required?: unknown[] }).required ?? []).length === 0);
  assert.ok(zeroArg, "some offered tool takes no required fields");
  const hidden = new ToolSchemaGuard();
  hidden.check("bash", {}, tools);
  for (let index = 0; index < 5; index += 1) assert.equal(hidden.check(zeroArg.name, {}, tools).ok, true, "a zero-arg tool runs with {}");
  assert.equal(hidden.check("read_file", {}, tools).tripped, true, "interleaved zero-arg calls do not hide the empty streak");

  const cleared = new ToolSchemaGuard();
  cleared.check("bash", {}, tools);
  assert.equal(cleared.check("bash", { command: "echo ok" }, tools).ok, true);
  assert.equal(cleared.check("read_file", {}, tools).tripped, false, "a valid parameterized call ends the streak");
});

test("UseMcpTool counts an inner call only when its arguments arrived empty (INV-2975)", () => {
  const deferred = [{ name: "lookup", input_schema: { type: "object", required: ["id", "scope"] } }];
  const partial = new ToolSchemaGuard();
  for (let index = 0; index < 3; index += 1) {
    const res = partial.check("UseMcpTool", { tool: "lookup", arguments: { id: "1" } }, tools, deferred);
    assert.equal(res.ok, false);
    assert.equal(res.tripped, false);
  }
  const empty = new ToolSchemaGuard();
  empty.check("UseMcpTool", { tool: "lookup", arguments: {} }, tools, deferred);
  assert.equal(empty.check("UseMcpTool", { tool: "lookup" }, tools, deferred).tripped, true);
});

test("a length-limited file call must be split, not executed or counted as an empty wire (INV-3015)", () => {
  const guard = new ToolSchemaGuard();
  for (const partial of [{}, {}, { path: "report.py" }, { path: "report.py", content: "unfinished" }]) {
    assert.match(guard.reject("write_file", partial, tools, [], true)!.text, /Split the file/);
  }
  guard.throwIfTripped();
  assert.equal(guard.reject("write_file", { path: "report.py", content: "part one" }, tools), undefined);
});
