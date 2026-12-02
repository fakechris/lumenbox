import assert from "node:assert/strict";
import test from "node:test";
import type { ServerResponse } from "node:http";
import type { UsageRecord } from "../host/usage.ts";
import type { TaskExecutions } from "./task-execution.ts";
import { taskCostRoute } from "./task-cost-routes.ts";

test("task execution costs return fork-attributed usage for the authorized turn scope", () => {
  const record: UsageRecord = {
    seq: 1,
    at: "2026-12-02T00:00:00.000Z",
    agentId: "agent-1",
    agentName: "Ada",
    workId: "work-1",
    conversation: "fork/main-1",
    forkId: "pw-explore-1",
    forkMode: "explore",
    turnId: "turn-1",
    kind: "turn",
    provider: "Anthropic",
    model: "light-model",
    round: 0,
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  const scope = { turns: new Map([["turn-1", new Set(["agent-1"])]]), partial: false, scope: "task turns" };
  const executions = { costScope: () => scope } as unknown as TaskExecutions;
  let sent: { status: number; body: unknown } | undefined;

  const handled = taskCostRoute(
    "GET /api/tasks/execution/costs",
    new URL("http://localhost/api/tasks/execution/costs?task=task-1"),
    {} as ServerResponse,
    {
      refused: () => false,
      access: { task: () => true, agent: () => true, box: () => true },
      executions,
      records: () => [record],
      rates: () => ({ "light-model": { inputPerM: 1, outputPerM: 2 } }),
      compacted: () => false,
      send: (_res, status, body) => { sent = { status, body }; },
    }
  );

  assert.equal(handled, true);
  assert.equal(sent?.status, 200);
  const body = sent?.body as { byFork?: Array<{ forkId: string; forkMode?: string; totalTokens: number }>; report: { money?: number } };
  assert.deepEqual(body.byFork?.map(fork => [fork.forkId, fork.forkMode, fork.totalTokens]), [["pw-explore-1", "explore", 15]]);
  assert.equal(body.report.money, 0.00002);
});
