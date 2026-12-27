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

test("an unchanged-only routine was checked without starting a turn", () => {
  const rows: RunRecord[] = ["brief", "brief@other", "other"].map((slug, i) => ({
    slug, agent: i === 2 ? "b" : "a", at: "2026-01-01T09:00:00Z", event: "unchanged", reason: "private",
  }));
  for (const name of ["brief", "*"]) {
    const result = selfRuns(rows, x => x, k => runsOf(rows, k), "a", name);
    assert.deepEqual(JSON.parse(result.split("\n")[1]!), [{ slug: "brief", at: rows[0]!.at, outcome: "unchanged" }]);
  }
});

test("a quiet check does not hide an uncertain effect, scheduled retry or earlier receipt history", () => {
  const base = { slug: "brief", agent: "a", at: "2026-01-01T08:00:00Z", run: "r" };
  const rows: RunRecord[] = [{ ...base, event: "started" }];
  for (let i = 0; i < 10; i++) rows.push({ ...base, event: "receipt",
    receipt: { kind: "send", id: "private-" + i, status: i < 2 ? "not-delivered" : "delivered", destination: "private" } });
  rows.push({ ...base, event: "finished", result: "failed", effect: "unknown", retrying: 1 },
    { slug: "brief", agent: "a", at: "2026-01-01T09:00:00Z", event: "unchanged" });
  const read = () => selfRuns(rows, x => x, k => runsOf(rows, k), "a", "brief");
  assert.doesNotMatch(read(), /private/);
  const [, run] = JSON.parse(read().split("\n")[1]!);
  assert.equal(run.effect, "unknown");
  assert.equal(run.retrying, 1);
  assert.deepEqual(run.earlierReceipts, [["send", "not-delivered", 2]]);
  assert.equal(run.receipts.length, 8);
  rows.push({ ...base, at: "2026-01-01T10:00:00Z", run: "new", event: "started" });
  assert.doesNotMatch(read(), /"retrying"/);
});

test("earlier receipt counts are bounded and account for every omitted event", () => {
  const base = { slug: "brief", agent: "a", at: "2026-01-01T08:00:00Z", run: "r" };
  const rows: RunRecord[] = [{ ...base, event: "started" }];
  for (let i = 0; i < 100; i++) rows.push({ ...base, event: "receipt",
    receipt: { kind: "child", id: String(i), status: "status-" + i } });
  const [run] = JSON.parse(selfRuns(rows, x => x, k => runsOf(rows, k), "a", "brief").split("\n")[1]!);
  assert.equal(run.earlierReceipts.length, 8);
  assert.equal(run.omittedReceiptEvents, 84);
  assert.deepEqual(run.receipts[7], ["child", "status-99"]);
});

test("out-of-order receipts keep the first-seen transport order even for the same content, without leaking identifiers", () => {
  const base = { slug: "brief", agent: "a", at: "2026-01-01T08:00:00Z", run: "r" };
  const rows: RunRecord[] = [{ ...base, event: "started" }];
  const send = (transport: string | undefined, status: string) => rows.push({ ...base, event: "receipt",
    receipt: { kind: "send", id: "private", status, ...(transport ? { transport } : {}) } });
  send("private0", "pending");
  send("private1", "pending");
  send("private1", "queued");
  const short = selfRuns(rows, x => x, k => runsOf(rows, k), "a", "brief");
  assert.deepEqual(JSON.parse(short.split("\n")[1]!)[0].sendStatuses, ["pending", "queued"]);
  for (let i = 2; i < 10; i++) send("private" + i, "pending");
  send("private1", "delivered");
  send("private0", "not-delivered");
  send(undefined, "delivered");
  const text = selfRuns(rows, x => x, k => runsOf(rows, k), "a", "brief");
  assert.doesNotMatch(text, /private/);
  const [run] = JSON.parse(text.split("\n")[1]!);
  assert.deepEqual(run.sendStatuses, ["not-delivered", "delivered", ...Array(6).fill("pending")]);
  assert.equal(run.omittedSendEvents, 3);
});
