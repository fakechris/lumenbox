import { test } from "node:test";
import assert from "node:assert/strict";
import { RoutineIncidents } from "../host/routine-incidents.ts";
import { routineAttention, type Viewer } from "./decisions.ts";
import { RoutineExecutions } from "../host/routine-execution.ts";
import { RoutineHolds, type RunRecord } from "../host/routine-runs.ts";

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
  assert.equal(JSON.stringify(row).includes("private"), false);
  assert.deepEqual(notices(viewer, "another-owner"), []);
  assert.equal(notices(viewer, null).length, 1);
  assert.deepEqual(notices({ ...viewer, role: "viewer" }, null), []);
  for (const { run, receipt } of replay().waiting("watch@box")) {
    if (run === "first") assert.ok(replay().confirm("watch@box", run, receipt.id, true, "alice", id => id === "ada"));
  }
  assert.deepEqual(notices(), []);
});
