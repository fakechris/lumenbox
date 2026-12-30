import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { RunLedger } from "./routine-ledger.ts";
import { parseSchedule, Scheduler } from "./schedule.ts";
import { TurnLedger } from "./resume.ts";
import { ownHistory, turnPage } from "./own-evidence.ts";
import { ownReader } from "./self-runs.ts";
import { runEpisode } from "./scenario.ts";
import type { RunRecord } from "./routine-runs.ts";
import type { ToolContext } from "./tools.ts";

useTempDirCleanup();
const base = { slug: "returns", agent: "a", run: "r1", at: "2026-01-01T00:00:00Z" };
const start: RunRecord = { ...base, event: "started" };
const finish: RunRecord = { ...base, event: "finished", result: "done", followup: { main: "report", attachment: "unavailable" } };
const scheduler = (path: string) => new Scheduler({ path, due: async () => [], defaultAgent: () => "a", run: async () => {}, log() {} });
const read = (rows: RunRecord[]) => ownReader(rows, "a", "box", s => s, () => false, () => [], "retained");
const summary = (s: string) => JSON.parse(s.split("\n")[1]!);

test("retained history pages include old runs and distinguish the main report from its missing attachment", () => {
  const rows: RunRecord[] = [start, finish];
  for (let i = 0; i < 24; i++) rows.push({ ...base, at: new Date(Date.parse(base.at) + (i+1)*1000).toISOString(), event: "unchanged" });
  const query = read(rows);
  assert.match(query("returns"), /nextFrom=12/);
  assert.match(query("returns", 12), /nextFrom=24/);
  const [old] = summary(query("returns", 24));
  assert.equal(old.run, "r1");
  assert.equal(old.main, "report");
  assert.equal(old.attachment, "unavailable");
  assert.doesNotMatch(query("returns", 24), /nextFrom=/);
});

test("late and interleaved receipts remain linked over pages after restart without exposing raw payloads", () => {
  const rows: RunRecord[] = [start, { ...base, event: "execution", activity: { kind: "job", ref: { boot: "b", id: "j", parent: "t", root: "r1" } } }];
  for (let i = 0; i < 20; i++) rows.push({ ...base, event: "receipt", receipt: {
    kind: "send", id: "private", transport: "private-" + i, status: "pending", destination: "private" } });
  rows.push(finish, { ...rows[2]!, receipt: { ...rows[2]!.receipt!, status: "not-delivered" } },
    { ...rows[2]!, agent: "other", receipt: { ...rows[2]!.receipt!, status: "private" } });
  const path = join(tempDir("own-"), "runs");
  writeFileSync(path, rows.map(r => JSON.stringify(r)).join("\n") + "\n{");
  const readPage = (from: number) => scheduler(path).turnReads("a", undefined as never, {} as never).ownRuns("returns/r1", from);
  const first = JSON.parse(readPage(0));
  assert.equal(first.availability, "partial");
  const rest = JSON.parse(readPage(first.nextFrom));
  const all = [...first.events, ...rest.events];
  assert.equal(all.length, 24);
  assert.equal(all[1].id, "j");
  assert.equal(all[1].parent, "t");
  assert.equal(all.at(-1).send, all[2].send);
  assert.equal(all.at(-1).status, "not-delivered");
  assert.doesNotMatch(JSON.stringify(all), /private/);
  assert.equal(rest.nextFrom, undefined);
  assert.match(scheduler(tempDir("unreadable-")).turnReads("a", undefined as never, {} as never).ownRuns("*"), /read_failed/);
});

test("a known run id never grants access, and a failed lookup does not look like no work", async () => {
  const query = read([{ ...start, agent: "b" }, { ...start, slug: "returns@else" }]);
  assert.equal(query("returns/r1"), query("returns/absent"));
  const ctx = { ownRuns: query } as ToolContext;
  for (const extra of [{ side: true }, { audit: {} }, { ownRuns: undefined }]) {
    assert.ok((await ownHistory({ ...ctx, ...extra } as ToolContext, { runs: "*" })).isError);
  }
  assert.ok((await ownHistory(ctx, { runs: "*", agent: "b" })).isError);
  assert.ok((await ownHistory(ctx, { runs: "*", from: -1 })).isError);
  assert.match((await ownHistory({ ...ctx, ownRuns: () => { throw Error("private"); } }, { runs: "*" })).text, /read failed/);
});

test("turn links require matching box, agent and root, not a similar conversation", () => {
  const path = join(tempDir("own-turns-"), "turns");
  const turns = new TurnLedger(path);
  for (const [id, boxId, agentId, routineRunId] of [["t","box","a","r1"],["private1","else","a","r1"],["private2","box","b","r1"],["private3","box","a","r2"]] as const) {
    turns.begin({ id, agentId, routineRunId, boxId, workId: "w", about: "private" });
    turns.end(id, "done", new Date(), undefined, [{ path: "private", at: base.at, chars: 10, sha256: "private" }]);
  }
  const query = ownReader([start, finish], "a", "box", s => s, () => false, () => [], "retained", new TurnLedger(path));
  const text = query("returns/r1/turns");
  assert.doesNotMatch(text, /private/);
  assert.equal(JSON.parse(text).events[1].retainedEvidence, 1);
  assert.equal(JSON.parse(turnPage("a", "box", 0, undefined, "r1")).availability, "unavailable");
  assert.equal(JSON.parse(turnPage("a", "box", 0, { executionRecords() { throw Error(); } }, "r1")).availability, "read_failed");
});

test("the actual ReadHistory tool can follow a run reference from a restarted scheduler", async t => {
  const path = join(tempDir("own-tool-"), "runs");
  let host = scheduler(path);
  let n = 0;
  const answers: string[] = [];
  const result = await runEpisode({
    team: [{ name: "Ada" }], says: [], get scheduler() { return host; },
    drive: async ({ frontId, say }) => {
      writeFileSync(path, [start, finish].map(r => JSON.stringify({ ...r, agent: frontId })).join("\n"));
      host = scheduler(path);
      await say("Did my report include its attachment?");
    },
    script: ({ messages }) => {
      const last = messages.at(-1)?.content;
      if (Array.isArray(last)) for (const b of last) if (b.type === "tool_result") answers.push(JSON.stringify(b.content));
      return ++n <= 2 ? { call: "ReadHistory", input: { runs: n === 1 ? "returns" : "returns/r1" } } : { say: "The attachment was unavailable." };
    }
  });
  t.after(result.cleanup);
  assert.equal(answers.length, 2);
  for (const answer of answers) assert.match(answer, /unavailable/);
});

test("current request links only owned jobs, delegations, file snapshots and draft outcomes", async () => {
  const work = { id: "w", owner: "a", conversation: "main", status: "waiting", epoch: 1, generation: 2, taskId: "t1",
    messages: [], peers: [], awaiting: [], delegations: [{ id: "d1", from: "a", to: "b", request: "w" }] } as const;
  const task = { id: "t1", assigneeId: "a", workRoot: { state: work }, brief: { requests: ["b1"] },
    deliverables: [{ id: "f1", by: "a", request: "b1", epoch: 1, generation: 2, path: "private" },
      { id: "private", by: "a", request: "b1", epoch: 1, generation: 1 }] };
  const draft = { id: "out", conversation: "main", work, agentId: "a", target: "private", status: "approved", delivery: { uncertain: true } };
  const context = { ownRuns: read([]), work, bus: { workAttention: { byId: () => work } },
    tasks: { get: () => task }, jobWatch: { watchedJobs: () => [{ jobId: "j", agentId: "a", work }, { jobId: "private", agentId: "b", work }] },
    outbox: { list: () => [draft, { ...draft, work: { ...work, id: "private" }, id: "private" }] } } as unknown as ToolContext;
  const result = (await ownHistory(context, { runs: "@" })).text;
  assert.doesNotMatch(result, /private/);
  const { events, coverage } = JSON.parse(result);
  assert.deepEqual(events.map((r: { id: string }) => r.id), ["d1", "j", "out", "f1"]);
  assert.equal(events[2].uncertain, true);
  assert.equal(coverage.jobs, "watched only");
  const unowned = { ...context, bus: { workAttention: { byId: () => ({ ...work, owner: "b" }) } } } as unknown as ToolContext;
  assert.doesNotMatch((await ownHistory(unowned, { runs: "@" })).text, /"events"/);
});

test("older omitted rows are not negative delivery evidence", () => {
  const ledger = new RunLedger(undefined, () => undefined, () => {});
  ledger.observe(start);
  for (let i = 0; i < 20_000; i++) ledger.observe({ ...base, event: "unchanged" });
  const query = ownReader(ledger.evidence, "a", "box", s => s, () => false, () => [], () => ledger.availability);
  assert.match(query("returns/r1"), /older records omitted.*does not establish/);
  assert.match(query("@"), /No visible retained.*runs=/);
});

test("a new runner supersedes the old retry without exposing the new run or its receipts", () => {
  const rows: RunRecord[] = [start, { ...finish, result: "failed", retrying: 1 }];
  const query = read(rows);
  assert.equal(summary(query("returns"))[0].retrying, 1);
  const next = { ...base, agent: "b", run: "private-run", at: "2026-01-01T01:00:00Z" };
  rows.push({ ...next, event: "started", conversation: "private-thread" });
  assert.equal(summary(query("returns"))[0].retrying, undefined);
  rows.push({ ...next, event: "receipt", receipt: { kind: "send", id: "x", status: "private-status" } },
    { ...next, event: "finished", result: "done" });
  const history = query("*");
  assert.deepEqual(summary(history).map((r: { run: string }) => r.run), ["r1"]);
  assert.doesNotMatch(history, /private-|"retrying"/);
  assert.equal(query("returns/private-run"), query("returns/absent"));
});

test("after restart the actual ReadHistory tool discovers a service and follows it to its unverified sample", async t => {
  const path = join(tempDir("service-tool-"), "runs");
  let host = scheduler(path);
  const answers: string[] = [];
  const result = await runEpisode({
    team: [{ name: "Ada" }], says: [], get scheduler() { return host; },
    drive: async ({ frontId, say }) => {
      writeFileSync(path, JSON.stringify({ slug: "exports", agent: frontId, at: base.at, event: "unchanged",
        review: { reason: "quiet", reported: { window: "w9", version: "v1", artifact: "batch9" } } }) + "\n");
      const parsed = parseSchedule("@every 30m");
      assert.ok("schedule" in parsed);
      host = new Scheduler({ path, defaultAgent: () => frontId, run: async () => {}, due: async () => [
        { slug: "exports", name: "Export audit", schedule: parsed.schedule, path: "/skills/exports/SKILL.md", check: "probe.sh", reviewEvery: 6 },
      ] });
      await say("Which service am I reviewing and what was its last sample?");
    },
    script: ({ messages }) => {
      const last = messages.at(-1)?.content;
      if (Array.isArray(last)) for (const b of last) if (b.type === "tool_result") answers.push(JSON.stringify(b.content));
      return answers.length < 2 ? { call: "ReadHistory", input: { runs: answers.length ? ":services/exports" : ":services" } } : { say: "Check batch9." };
    },
  });
  t.after(result.cleanup);
  assert.equal(answers.length, 2);
  assert.match(answers[0]!, /Export audit/);
  assert.match(answers[1]!, /batch9/);
  assert.match(answers[1]!, /unverified/);
});
