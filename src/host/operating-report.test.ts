/** `agentbox doctor` says which lines only alert and which stop (INV-3001). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { adminCeiling, operatingReport, stoppingAgents } from "./operating-report.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("an organisation's report names what alerts, what stops, the emergency ceiling and the agents on stopping lines", () => {
  const path = join(tempDir("operating-report-"), "spend-limits.jsonl");
  writeFileSync(path, [
    JSON.stringify({ kind: "operating", agentId: "vic", mode: "stops" }),
    JSON.stringify({ kind: "operating", agentId: "bob", mode: "stops" }),
    JSON.stringify({ kind: "operating", agentId: "bob", mode: null }),
    "{torn",
  ].join("\n"));
  assert.deepEqual(stoppingAgents(path), ["vic"]);
  writeFileSync(path, `${JSON.stringify({ kind: "ceiling", ceiling: { perAgentBudgetTokens: 9 } })}\n${JSON.stringify({ kind: "ceiling", ceiling: { budgetTokens: 7 } })}\n`, { flag: "a" });
  assert.deepEqual(adminCeiling(path), { budgetTokens: 7 });
  writeFileSync(path, JSON.stringify({ kind: "budget", agentId: "vic", mode: "alert" }) + "\n" +
    JSON.stringify({ kind: "budget", agentId: "bob", mode: "stop" }) + "\n", { flag: "a" });
  assert.deepEqual(stoppingAgents(path), ["bob"]);
  const org = operatingReport(true, { budgetWindowHours: 24 }, ["vic"]).join("\n");
  assert.match(org, /run continuously/);
  assert.match(org, /alert only[^\n]*spend per wake and per day, a Goal's budget/);
  assert.match(org, /emergency token ceiling \(stops; an Admin sets it in Settings[^)]*\): off/);
  assert.match(org, /stopping lines: vic/);
  assert.match(operatingReport(true, { budgetWindowHours: 24, perAgentBudgetTokens: 5_000_000 }, []).join("\n"), /each agent 5000000 tokens per 24h/);
  assert.match(operatingReport(false, { budgetWindowHours: 24 }, []).join("\n"), /personal — budgets alert by default/);
  assert.deepEqual(stoppingAgents(join(tempDir("operating-report-"), "none.jsonl")), []);
});
