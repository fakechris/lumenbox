/** One piece of work as a trajectories file (INV-3593): the file passes the format's own schemas, and says what it left out. */

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { episode, root, S, T } from "../testing/work-episode.ts";
import { executionsOf, factsOf, treeOf, type WorldNames } from "./usage-report.ts";
import { UsageLog } from "./usage.ts";
import { describeLeft, exportWork, EXPORT_NAMESPACE } from "./work-export.ts";

useTempDirCleanup();
const open: WorldNames = { mayRead: () => true, find: () => undefined, forkParent: () => undefined, workName: () => undefined };
const schema = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/atif-v2.0/${name}.schema.json`, import.meta.url), "utf8")) as object;
// The format's published schemas, read from disk: nothing is fetched. `date-time` is RFC 3339 with an explicit offset.
const ajv = new Ajv2020({ allErrors: true, strict: false, formats: { "date-time": /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/ } });
ajv.addSchema(schema("common-defs")); ajv.addSchema(schema("canonical-actions"));
const record = ajv.compile(schema("atif-record"));

type Line = Record<string, any>;
const facts = (log: UsageLog, world: WorldNames) => factsOf(log.everything().rows, world, "when");
const made = (log: UsageLog, world = open) => exportWork(root, executionsOf(facts(log, world), root), log.calls, T + 60 * S) as { lines: Line[]; left: ReturnType<typeof exportWork>["left"] };

/** The rules the format sets for a whole trajectories file, beyond what one line's schema can say. */
function document(lines: Line[]): string[] {
  const wrong: string[] = [], sessions = new Set<string>(), next = new Map<string, number>(), actions = new Map<string, Set<string>>();
  lines.forEach((line, at) => {
    if (!record(line)) wrong.push(`line ${at + 1}: ${ajv.errorsText(record.errors)}`);
    if ((line.type === "meta") !== (at === 0)) wrong.push(`line ${at + 1}: the header is line 1 and only line 1`);
    if (line.type === "session") sessions.add(line.session_id);
    if (line.type === "trajectory") {
      if (line.session_id !== undefined && !sessions.has(line.session_id)) wrong.push(`${line.trajectory_id}: before its session`);
      if (next.has(line.trajectory_id)) wrong.push(`${line.trajectory_id}: written twice`);
      next.set(line.trajectory_id, line.trajectory.first_step_id ?? 1); actions.set(line.trajectory_id, new Set());
    }
    if (line.type === "step") {
      if (!next.has(line.trajectory_id)) { wrong.push(`a step of ${line.trajectory_id} before its trajectory`); return; }
      if (line.step.step_id !== next.get(line.trajectory_id)) wrong.push(`${line.trajectory_id}: step ${line.step.step_id} out of order`);
      next.set(line.trajectory_id, line.step.step_id + 1);
      for (const action of line.step.actions ?? []) { if (actions.get(line.trajectory_id)!.has(action.action_id)) wrong.push(`${action.action_id}: twice in ${line.trajectory_id}`); actions.get(line.trajectory_id)!.add(action.action_id); }
    }
  });
  for (const line of lines.filter(one => one.type === "trajectory")) {
    const { parent_trajectory_id: up, parent_action_id: by } = line.trajectory;
    if (up !== undefined && !next.has(up)) wrong.push(`${line.trajectory_id}: its parent is not in the file`);
    if (by !== undefined && !actions.get(up)?.has(by)) wrong.push(`${line.trajectory_id}: started by an action its parent does not have`);
    if (line.trajectory.step_count !== lines.filter(one => one.type === "step" && one.trajectory_id === line.trajectory_id).length) wrong.push(`${line.trajectory_id}: step_count`);
  }
  return wrong;
}

test("the work of the time axis's scenario is a valid file: every execution under whoever asked, started by that tool call, with the usage page's total", () => {
  const log = episode();
  // The colleague's call ends, so every call has its figures.
  writeFileSync(`${log["path"]}.calls.jsonl`, JSON.stringify({ id: "cb", result: { status: "completed", durationMs: 1.5 * S, stop: "end_turn", input: 9, output: 0 } }) + "\n", { flag: "a" });
  const { lines, left } = made(log), of = (type: string) => lines.filter(line => line.type === type);
  assert.deepEqual(document(lines), []);
  assert.deepEqual(lines[0]!.meta, { ...lines[0]!.meta, schema_version: "ATIF-v2.0", document_type: "trajectories" });
  const lineage = of("trajectory").map(line => [line.trajectory_id, line.trajectory.parent_trajectory_id, line.trajectory.parent_action_id, line.trajectory.parent_step_id, line.trajectory.trajectory_depth]);
  assert.deepEqual(lineage, [["at:ada/main", undefined, undefined, undefined, 0], ["at:ada/fork/f-1", "at:ada/main", "s-fork", 1, 1], ["job:j-1", "at:ada/main", "s-pi", 1, 1],
    ["at:bob/dm/ada", "at:ada/main", "s-bob", 2, 1], ["at:ada/fork/old", "at:ada/main", undefined, undefined, 1]], "each under whoever asked, by the tool call that started it and the step that call is in");
  // Every step has a start and an end; every action a start, and an end unless nobody measured one.
  assert.ok(of("step").every(line => line.step.start_time && line.step.end_time));
  const actions = of("step").flatMap(line => line.step.actions ?? []);
  assert.deepEqual(actions.filter(action => !(action.start_time && action.end_time)).map(action => [action.name, action.end_time, action.extensions[EXPORT_NAMESPACE].at_most_ms]), [["bash", undefined, 700]],
    "the engine's own tool has a ceiling and no end");
  // An execution whose every call and tool ended has an end and a length. The engine's own tool may have outlasted its last call, so the engine has neither, and so the work has neither.
  const span = (line: Line) => [line.trajectory?.end_time ?? line.session?.end_time, (line.trajectory ?? line.session).final_metrics.total_duration_ms];
  assert.deepEqual([span(of("trajectory")[0]!), span(of("trajectory")[2]!), span(of("session")[0]!), left.open], [[new Date(T + 12.3 * S).toISOString(), 12.3 * S], [undefined, undefined], [undefined, undefined], ["job:j-1"]]);
  // The numbers are the usage page's.
  const tokens = (metrics: Line) => (metrics.total_input_tokens ?? 0) + (metrics.total_output_tokens ?? 0), page = treeOf(facts(log, open), { timeZone: "UTC", by: "when", filters: {} }, root, false).totals.tokens;
  assert.deepEqual([of("step").reduce((all, line) => all + line.step.metrics.input_tokens + line.step.metrics.output_tokens, 0), tokens(of("session")[0]!.session.final_metrics), left.tokens], [page, page, { file: page, listed: page, record: page }]);
  assert.equal(page, 103);
  // What it could not say is listed, in the file and for the person.
  assert.deepEqual([left.noStart, left.noEnd, left.ceilings, left.short, left.hidden], [["at:ada/fork/old"], { steps: 0, actions: 0 }, 1, [], undefined]);
  assert.deepEqual(lines.at(-1)!.extension, { namespace: EXPORT_NAMESPACE, data: { left } });
  assert.match(describeLeft(left).join("\n"), /1 execution\(s\) with no starting tool call on record: at:ada\/fork\/old/);
});

test("what is not on record is absent, and what the reader may not read is in no trajectory; the file holds no text", () => {
  // The colleague's call has no end: the step has a start and no end, no figures, and the list says whose tokens are short.
  const running = made(episode()), step = running.lines.find(line => line.type === "step" && line.trajectory_id === "at:bob/dm/ada")!.step;
  assert.deepEqual(document(running.lines), []);
  assert.deepEqual([step.end_time, step.metrics, step.stop_reason, running.left.noEnd.steps, running.left.short], [undefined, undefined, undefined, 1, [{ id: "at:bob/dm/ada", file: 0, record: 9 }]]);
  // Its execution has a start and no end, and no length: not an end at its start and a length of nothing.
  const bob = running.lines.find(line => line.type === "trajectory" && line.trajectory_id === "at:bob/dm/ada" && line.trajectory.extensions)!.trajectory;
  assert.deepEqual([bob.start_time, bob.end_time, bob.final_metrics.total_duration_ms, running.left.open], [new Date(T + 8.5 * S).toISOString(), undefined, undefined, ["job:j-1", "at:bob/dm/ada"]]);
  assert.match(describeLeft(running.left).join("\n"), /2 execution\(s\) with no end written, and so no length: job:j-1, at:bob\/dm\/ada/);
  // Two ways a last call on record is not the end. The usage record counts a second call of the colleague that the call record
  // does not hold; and the fork's call ended on a tool with no name on record, which the file leaves out, that has not ended.
  const log = episode(), path = log["path"] as string, ends = (line: Line | undefined) => [line!.trajectory.end_time, line!.trajectory.final_metrics.total_duration_ms];
  writeFileSync(`${path}.calls.jsonl`, [{ id: "cb", result: { status: "completed", durationMs: 1.5 * S, stop: "end_turn", input: 9, output: 0 } }, { id: "cf", tool: { use: "s-none", at: T + 5.9 * S, status: "waiting" } }]
    .map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "a" });
  const whole = made(log), of = (from: typeof whole, id: string) => from.lines.find(line => line.type === "trajectory" && line.trajectory_id === id);
  assert.deepEqual([ends(of(whole, "at:bob/dm/ada")), ends(of(whole, "at:ada/fork/f-1")), whole.left.unnamed], [[new Date(T + 10 * S).toISOString(), 1.5 * S], [undefined, undefined], 1], "every call of the colleague is held and ended; the fork's unnamed tool is not");
  writeFileSync(path, JSON.stringify({ seq: 99, at: new Date(T + 30 * S).toISOString(), kind: "turn", agentId: "bob", agentName: "Bob", conversation: "dm/ada", provider: "p", model: "m", round: 1, metering: "complete",
    inputTokens: 4, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, turnId: "t-b", source: { root, role: "colleague", parent: { agentId: "ada", conversation: "main" }, execution: "d-1", turn: "t-1", step: "s-bob" } }) + "\n", { flag: "a" });
  const short = made(new UsageLog(path));
  assert.deepEqual(document(short.lines), []);
  assert.deepEqual([ends(of(short, "at:bob/dm/ada")), short.lines.find(line => line.type === "session")!.session.end_time, short.left.open, short.left.short],
    [[undefined, undefined], undefined, ["at:ada/fork/f-1", "job:j-1", "at:bob/dm/ada"], [{ id: "at:bob/dm/ada", file: 9, record: 13 }]], "the one call held is not known to be its last");

  const part = made(episode(), { ...open, mayRead: id => id !== "bob" });
  assert.deepEqual(document(part.lines), []);
  assert.deepEqual([part.left.hidden, part.left.executions, part.left.tokens], [{ calls: 1, tokens: 9 }, 4, { file: 94, listed: 103, record: 103 }]);
  assert.doesNotMatch(JSON.stringify(part.lines), /"bob"|dm\/ada|"cb"|d-1|t-b/, "the asking call of the one who may be read stays; nothing of the other does");
  // A reader who may not see the work gets a file with no trajectory: the door refuses before writing one.
  assert.equal(made(episode(), { ...open, mayRead: () => false }).left.executions, 0);
  // Structure, times and counts only: every key in the file is one of these, and each step and action says its content was left out.
  const allowed = new Set(["content", "arguments", "output"]), all = running.lines.filter(line => line.type === "step");
  assert.ok(all.every(line => !("content" in line.step) && line.step.modified_fields.content.redactions[0].strategy === "omitted"));
  assert.ok(all.flatMap(line => line.step.actions ?? []).every(action => !("arguments" in action) && !("output" in action) && Object.keys(action.modified_fields).every(key => allowed.has(key))));
});

test("a call id used again in a later turn starts only what that turn started; a list cut short does not pass for the whole work", () => {
  // The parent's second turn is handed the first turn's fork call id again, and one id in two of its calls.
  const { lines, left } = made(episode(true)), by = Object.fromEntries(lines.filter(line => line.type === "trajectory").map(line => [line.trajectory_id, line.trajectory]));
  assert.deepEqual(document(lines), []);
  assert.deepEqual(["f-1", "f-2", "f-3"].map(fork => [by[`at:ada/fork/${fork}`].parent_action_id, by[`at:ada/fork/${fork}`].parent_step_id]), [["s-fork", 1], ["c3:s-fork", 3], [undefined, undefined]],
    "each by the call of its own turn; the one whose id names two calls by neither");
  assert.deepEqual(left.noStart, ["at:ada/fork/old", "at:ada/fork/f-3"]);
  const main = lines.filter(line => line.type === "step" && line.trajectory_id === "at:ada/main").map(line => [line.step.step_id, line.step.extensions[EXPORT_NAMESPACE].turn, (line.step.actions ?? []).map((action: Line) => action.action_id)]);
  assert.deepEqual(main, [[1, "t-1", ["s-fork", "s-pi"]], [2, "t-1", ["s-bob", "s-ask"]], [3, "t-2", ["c3:s-fork", "s-twice"]], [4, "t-2", ["c4:s-twice"]]], "and the file's actions are those calls");
  // 105 executions: the main one and 104 forks. The file lists 100; the work's total stays the work's.
  const path = join(tempDir("work-export-"), "usage.jsonl"), row = (seq: number, tokens: number, more: object) => JSON.stringify({ seq, at: new Date(T + seq * S).toISOString(), kind: "turn", agentId: "ada", agentName: "Ada",
    provider: "p", model: "m", round: 0, metering: "complete", inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...more });
  writeFileSync(path, [row(1, 40, { conversation: "main", turnId: "t-1", source: { origin: "request", root, role: "main" } }),
    ...Array.from({ length: 104 }, (_, i) => row(i + 2, 30, { conversation: `fork/f-${i}`, turnId: `t-f${i}`, source: { root, role: "fork", parent: { agentId: "ada", conversation: "main" }, execution: `f-${i}`, turn: "t-1" } }))].join("\n") + "\n");
  const log = new UsageLog(path), cut = made(log), page = treeOf(facts(log, open), { timeZone: "UTC", by: "when", filters: {} }, root, false).totals.tokens;
  assert.deepEqual(document(cut.lines), []);
  assert.deepEqual([cut.left.executions, cut.left.truncated, cut.left.tokens, page], [100, true, { file: 0, listed: 3_010, record: 3_160 }, 3_160]);
  assert.equal(cut.lines.find(line => line.type === "session")!.session.end_time, undefined, "nor is the last listed call the work's end");
  assert.match(describeLeft(cut.left).join("\n"), /0 of 3160 tokens on the usage record for this piece of work[\s\S]*which hold 3010 of its 3160 tokens; the rest are left out/);
});
