/** One piece of work as a trajectories file (INV-3593): the file passes the format's own schemas, and says what it left out. */

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { useTempDirCleanup } from "../testing/temp-dir.ts";
import { episode, root, S, T } from "../testing/work-episode.ts";
import { executionsOf, factsOf, treeOf, type WorldNames } from "./usage-report.ts";
import type { UsageLog } from "./usage.ts";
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
  // The numbers are the usage page's.
  const tokens = (metrics: Line) => (metrics.total_input_tokens ?? 0) + (metrics.total_output_tokens ?? 0), page = treeOf(facts(log, open), { timeZone: "UTC", by: "when", filters: {} }, root, false).totals.tokens;
  assert.deepEqual([of("step").reduce((all, line) => all + line.step.metrics.input_tokens + line.step.metrics.output_tokens, 0), tokens(of("session")[0]!.session.final_metrics), left.tokens], [page, page, { file: page, record: page }]);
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
  // A reader who may not read the colleague: its figures are counted apart, and nothing of it is in the file.
  const part = made(episode(), { ...open, mayRead: id => id !== "bob" });
  assert.deepEqual(document(part.lines), []);
  assert.deepEqual([part.left.hidden, part.left.executions, part.left.tokens], [{ calls: 1, tokens: 9 }, 4, { file: 94, record: 103 }]);
  assert.doesNotMatch(JSON.stringify(part.lines), /"bob"|dm\/ada|"cb"|d-1|t-b/, "the asking call of the one who may be read stays; nothing of the other does");
  // A reader who may not see the work gets a file with no trajectory: the door refuses before writing one.
  assert.equal(made(episode(), { ...open, mayRead: () => false }).left.executions, 0);
  // Structure, times and counts only: every key in the file is one of these, and each step and action says its content was left out.
  const allowed = new Set(["content", "arguments", "output"]), all = running.lines.filter(line => line.type === "step");
  assert.ok(all.every(line => !("content" in line.step) && line.step.modified_fields.content.redactions[0].strategy === "omitted"));
  assert.ok(all.flatMap(line => line.step.actions ?? []).every(action => !("arguments" in action) && !("output" in action) && Object.keys(action.modified_fields).every(key => allowed.has(key))));
});
