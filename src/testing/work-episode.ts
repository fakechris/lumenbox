/**
 * One piece of work with every kind of execution in it, on a usage record and a call record written by hand so the times
 * are known (INV-3592, INV-3593): the main agent starts a fork and an engine side by side from one turn, then hands the
 * result to a colleague; one older fork has no start on record, and the colleague's call has not ended.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { UsageLog, type UsageRecord } from "../host/usage.ts";
import type { UsageSource } from "../host/usage-source.ts";
import { tempDir } from "./temp-dir.ts";

export const T = Date.parse("2026-12-20T10:00:00Z"), S = 1_000, root = "ask-1", top = { agentId: "ada", conversation: "main" };

export function episode() {
  const path = join(tempDir("work-timeline-"), "usage.jsonl"), calls: object[] = [];
  const used = (tokens: number, source: UsageSource, more: Partial<UsageRecord>, at: number) => ({ at: new Date(T + at).toISOString(), kind: "turn", agentId: "ada", agentName: "Ada", conversation: "main", provider: "p", model: "m",
    round: 0, metering: "complete", inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, source, ...more });
  const under = (role: UsageSource["role"], more: Partial<UsageSource>): UsageSource => ({ root, role, parent: top, ...more });
  const rows = [
    used(40, { origin: "request", root, role: "main" }, { turnId: "t-1" }, 0),
    used(30, under("fork", { execution: "f-1", turn: "t-1", step: "s-fork" }), { conversation: "fork/f-1", turnId: "t-f1" }, 2.2 * S),
    used(12, under("delegate", { job: "j-1", turn: "t-1", step: "s-pi" }), { kind: "delegate", engine: "pi" }, 2.3 * S),
    used(10, { origin: "request", root, role: "main" }, { turnId: "t-1", round: 1 }, 7 * S),
    used(9, under("colleague", { execution: "d-1", turn: "t-1", step: "s-bob" }), { agentId: "bob", agentName: "Bob", conversation: "dm/ada", turnId: "t-b" }, 8.5 * S),
    used(2, under("fork", {}), { conversation: "fork/old", turnId: "t-old" }, 9 * S), // from before starts were written down
  ];
  writeFileSync(path, rows.map((row, i) => JSON.stringify({ seq: i + 1, ...row })).join("\n") + "\n");
  const call = (id: string, at: number, ms: number | undefined, input: number, where: object, tools: object[] = []) => {
    calls.push({ id, at: T + at, agentId: "ada", conversation: "main", workId: root, executionId: "e", continuation: 0, round: 0, attempt: 1, provider: "p", model: "m", ...where });
    for (const tool of tools) calls.push({ id, tool });
    if (ms !== undefined) calls.push({ id, result: { status: "completed", durationMs: ms, stop: tools.length ? "tool_use" : "end_turn", input, output: 0 } });
  };
  call("c1", 0, 2 * S, 40, { turnId: "t-1" }, [{ use: "s-fork", name: "Fork", at: T + 2 * S, ms: 100, status: "ok" }, { use: "s-pi", name: "Delegate", at: T + 2.1 * S, ms: 3 * S, status: "ok" }]);
  call("cf", 2.2 * S, 3.8 * S, 30, { turnId: "t-f1", conversation: "fork/f-1" });
  call("cp", 2.3 * S, 2 * S, 12, { turnId: "t-1", engine: "pi", job: "j-1" }, [{ use: "pi-tool", name: "bash", at: T + 4.3 * S, atMostMs: 700 }]);
  call("c2", 7 * S, S, 10, { turnId: "t-1", round: 1 }, [{ use: "s-bob", name: "AskColleague", at: T + 8 * S, ms: 200, status: "ok" }, { use: "s-ask", name: "AskUser", at: T + 8.2 * S, ms: 100, waitedMs: 4 * S, status: "ok" }]);
  call("cb", 8.5 * S, undefined, 9, { agentId: "bob", conversation: "dm/ada", turnId: "t-b" }); // no end on record: still running, or lost
  call("co", 9 * S, 500, 2, { turnId: "t-old", conversation: "fork/old" });
  writeFileSync(`${path}.calls.jsonl`, calls.map(row => JSON.stringify(row)).join("\n") + "\n");
  return new UsageLog(path);
}
