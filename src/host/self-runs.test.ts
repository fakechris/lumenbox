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

test("own runs show a window only observed, a hold and an end, each by the agent its line names, with a code and no sentence (INV-3471)", () => {
  const line = (event: string, at: string, more: Partial<RunRecord> = {}) => ({ slug: "brief", event, at, ...more }) as RunRecord;
  const rows = [
    line("observed", "2026-01-01T07:00:00Z", { agent: "a", would: "run as a and report to the person named Private" }),
    line("held", "2026-01-02T07:00:00Z", { agent: "a", by: "host", code: "consecutive_failures", reason: "3 failures, last: the card Private Title" }),
    line("resumed", "2026-01-02T09:00:00Z", { by: "person-7" }),
    line("held", "2026-01-03T07:00:00Z", { agent: "a", by: "person-7", code: "held", reason: "private words" }),
    line("ended", "2026-01-04T07:00:00Z", { agent: "a", code: "max_runs", reason: "it has run its 3 times: private" }),
    // Lines that name another agent, or nobody (older ones): not this agent's to read.
    line("observed", "2026-01-05T07:00:00Z", { agent: "b" }),
    line("held", "2026-01-06T07:00:00Z", { by: "host", code: "consecutive_failures" }),
    line("ended", "2026-01-07T07:00:00Z", { code: "until" }),
    { ...line("observed", "2026-01-08T07:00:00Z", { agent: "a" }), slug: "brief@other" } as RunRecord,
  ];
  const read = (agent: string, slug = "brief") => selfRuns(rows, x => x, k => runsOf(rows, k), agent, slug);
  const mine = JSON.parse(read("a").split("\n")[1]!) as Record<string, unknown>[];
  assert.deepEqual(mine, [
    { slug: "brief", at: "2026-01-04T07:00:00Z", outcome: "ended", code: "max_runs" },
    { slug: "brief", at: "2026-01-03T07:00:00Z", outcome: "held", code: "held", by: "person" },
    { slug: "brief", at: "2026-01-02T07:00:00Z", outcome: "held", code: "consecutive_failures", by: "host", resumedAt: "2026-01-02T09:00:00Z" },
    { slug: "brief", at: "2026-01-01T07:00:00Z", outcome: "observed" },
  ]);
  assert.doesNotMatch(read("a"), /Private|private|person-7|would have/, "codes and times: no sentence, no other party's id");
  assert.match(read("a"), /observed: it came due in `mode: observe` and nothing ran/);
  assert.deepEqual(JSON.parse(read("b").split("\n")[1]!), [{ slug: "brief", at: "2026-01-05T07:00:00Z", outcome: "observed" }], "the other agent reads its own line only");
  assert.deepEqual(JSON.parse(read("c").split("\n")[1]!), [], "an agent no line names reads nothing, and lines that name nobody are nobody's");
  assert.deepEqual(JSON.parse(read("a", "*").split("\n")[1]!).length, 4, "the same under *; the other sandbox's routine of the same name is not this one");
});
