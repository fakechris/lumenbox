import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Scheduler } from "../host/schedule.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { RoutineIncidents } from "../host/routine-incidents.ts";
import { routineAttention, type Viewer } from "./decisions.ts";
import { RoutineExecutions } from "../host/routine-execution.ts";
import { RoutineHolds, type RunRecord } from "../host/routine-runs.ts";

useTempDirCleanup();

test("receipt holds survive a restart independently of help cards, scoped to the person, agent and Box", () => {
  const records: RunRecord[] = [];
  const add = (slug: string, agent: string, run: string) => {
    const base = { slug, agent, run, at: new Date().toISOString(), alertIds: ["a", "b"] };
    records.push({ ...base, event: "started" }, { ...base, event: "receipt",
      receipt: { kind: "send", id: "pending-" + run, status: "pending", attempt: run, destination: "private" } },
      { ...base, event: "finished", effect: "unknown" });
  };
  add("watch@box", "ada", "first");
  add("watch@elsewhere", "ada", "second");
  add("watch@box", "bea", "third");
  const replay = () => {
    const incidents = new RoutineIncidents((origin, receipt) => records.push({ slug: origin.key, event: "receipt", at: new Date().toISOString(),
      run: origin.run, agent: origin.agent, alertIds: origin.ids, receipt }));
    for (const event of records) incidents.note(event);
    return incidents;
  };
  const viewer: Viewer = { principalId: "alice", role: "admin", identities: [], all: false,
    sees: { agent: id => id === "ada", box: id => id === "box", task: () => true } };
  const notices = (who = viewer, owner: string | null = "alice") => routineAttention(
    { incidents: replay(), holds: new RoutineHolds(), executions: new RoutineExecutions(), status: async () => [] }, () => owner ?? undefined, () => "home", id => ({ id, name: id })).receiptReviews!(who);
  const [row] = notices();
  assert.equal(notices().length, 1);
  assert.deepEqual(row?.place, { view: "auto", routine: "watch", boxId: "box" });
  assert.equal(row?.receiptCheck?.count, 2, "two alerts in one delivery are one check, plus one opaque action");
  assert.equal(row?.receiptCheck?.effectIds, undefined, "a send requires separate review");
  assert.equal(JSON.stringify(row).includes("private"), false);
  assert.deepEqual(notices(viewer, "another-owner"), []);
  assert.equal(notices(viewer, null).length, 1);
  assert.deepEqual(notices({ ...viewer, role: "viewer" }, null), []);
  for (const { run, receipt } of replay().waiting("watch@box")) {
    if (run !== "first" || receipt.kind !== "send") continue;
    assert.ok(replay().confirm("watch@box", run, receipt.id, true, "alice", id => id === "ada"));
  }
  const ids = notices()[0]?.receiptCheck?.effectIds;
  assert.equal(ids?.length, 1);
  assert.equal(notices({ ...viewer, role: "viewer" })[0]?.receiptCheck?.effectIds, undefined);
  assert.equal(notices({ ...viewer, all: true, principalId: "" })[0]?.receiptCheck?.effectIds, undefined);
  for (const id of ids ?? []) {
    assert.ok(replay().confirm("watch@box", "first", id, true, "alice", agent => agent === "ada"));
  }
  assert.deepEqual(notices(), []);
});

test("leaving a batch unknown checks ownership before writes, survives replay and never confirms a send (INV-3600)", async () => {
  const { routineRunsRoute } = await import("./routine-runs-routes.ts");
  const path = join(tempDir("review-batch-"), "runs.jsonl");
  const append = (record: RunRecord) => appendFileSync(path, JSON.stringify({ ...record, box: "east" }) + "\n");
  const records = (): RunRecord[] => readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const add = (run: string, agent = "ada") => append({ slug: "watch", agent, run, at: new Date().toISOString(), event: "finished", effect: "unknown" });
  const replay = () => new Scheduler({ path, homeBox: () => "home", due: async () => [], defaultAgent: () => "ada",
    run: async () => { throw new Error("closing a review must not execute anything"); } });
  const ids = () => replay().incidents.waiting("watch@east").map(item => item.receipt.id);
  add("first"); add("second"); add("private", "bea");
  const batch = ids().slice(0, 2);
  add("later");
  append({ slug: "watch", agent: "ada", run: "send", at: new Date().toISOString(), event: "receipt",
    alertIds: [], receipt: { kind: "send", id: "delivery", status: "pending", attempt: "send" } });
  const post = async (leaveUnknown: string[], boxId = "east") => {
    const scheduler = replay();
    const result = await routineRunsRoute("POST /api/schedules/receipt", new URL("https://example.org"), scheduler, {
      readJson: async () => ({ slug: "watch", boxId, leaveUnknown }), by: () => "alice", refused: () => false,
      mayReadBox: box => box !== "closed", mayReadAgent: () => true, agentOf: id => ({ id, name: id }),
      owner: id => id === "ada" ? "alice" : "bob", conversationOf: () => "main",
    });
    return result?.status;
  };
  assert.equal(await post(batch, "closed"), 403);
  assert.equal(await post(batch, "west"), 409);
  for (const invalid of [[], [...batch, batch[0]!], [...batch, "delivery"], [...batch, ids()[2]!]]) assert.equal(await post(invalid), 409);
  assert.equal(records().length, 5);
  assert.equal(await post(batch), 200);
  assert.deepEqual(records().slice(5).map(r => [r.receipt?.status, r.receipt?.by]), [["left-unknown", "alice"], ["left-unknown", "alice"]]);
  assert.equal(await post(batch), 409);
  assert.deepEqual(replay().incidents.waiting("watch@east").map(row => row.run).sort(), ["later", "private", "send"]);
});
