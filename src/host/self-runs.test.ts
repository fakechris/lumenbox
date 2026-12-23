import assert from "node:assert/strict";
import { test } from "node:test";
import { childErrors, selfRuns } from "./self-runs.ts";
import { runsOf, type RunRecord } from "./routine-runs.ts";

test("own run facts use stable box and agent identity and only inspect linked children", () => {
  const rows = ["demo", "demo@other", "else"].map((slug, i) => ({
    slug, agent: i === 2 ? "other" : "a", event: "started", at: "2026-01-01T00:00:00Z", run: "r" + i,
  })) as RunRecord[];
  rows.push({ ...rows[0], event: "execution", activity: { kind: "fork", ref: { root: "r0", id: "fork/routine/demo-1" } } } as RunRecord);
  const inspect = (name: string) => selfRuns(rows, x => x, k => runsOf(rows, k), "a", name, () => ["FindMcpTool"]);
  assert.doesNotMatch(inspect("*"), /other|else|FindMcpTool/);
  assert.match(inspect("demo"), /FindMcpTool/);
  assert.match(inspect("../demo"), /Use a routine/);
  assert.deepEqual(childErrors([{ entries: [
    { role: "assistant", blocks: [{ type: "tool_use", id: "1", name: "lookup" }] },
    { role: "user", blocks: [{ type: "tool_result", tool_use_id: "1", is_error: true, content: "private" }] },
  ] }]), ["lookup"]);
});
