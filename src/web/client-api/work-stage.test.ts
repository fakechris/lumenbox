/**
 * Where a piece of work stands on `/api/v1` (INV-2709): the page's stage, why its work waits and what ends that, and
 * how the newest wait on a person ended. Each of the nine stages once, through the handler a phone reads; the parity
 * with the page on the real server is contract.test.ts.
 */

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { StageWorld } from "../../host/task-stage.ts";
import type { Task, TaskChange } from "../../host/tasks.ts";
import type { TaskWorkRoot } from "../../host/work-root-store.ts";
import { IdempotencyStore } from "../idempotency.ts";
import type { ClientCredential } from "../mcp-tokens.ts";
import { clientApi } from "./frame.ts";

const credential: ClientCredential = { id: "tok_dee", kind: "personal", principalId: "dee", label: "t", scopes: ["work:read"], createdAt: "2026-12-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" };
const AT = "2026-12-01T10:00:00.000Z";
const calm: StageWorld = { undelivered: false, questionPending: false, active: false };

function task(id: string, status: Task["status"], history: Omit<TaskChange, "at">[] = [], more: Partial<Task> = {}): Task {
  return { id, title: id, status, requester: "dee", assigneeId: "a2", conversation: "main", createdAt: AT, updatedAt: AT, history: history.map(change => ({ at: AT, ...change })), ...more } as Task;
}

/** A root that waits on related work: what the page reads as its reason. */
const waitingRoot = { state: { id: "w1", owner: "a2", conversation: "main", generation: 0, epoch: 0, status: "waiting", wait: "dependency", reason: "waiting for related work", messages: [], peers: [], awaiting: [] } } as TaskWorkRoot;

async function api(t: TestContext, tasks: Task[], stageWorld?: (task: Task) => StageWorld | undefined) {
  const frame = clientApi({
    world: {
      reachOf: () => ({ box: () => true, agent: () => true, task: () => true }),
      agents: () => [{ id: "a2", name: "Writer", description: "", boxId: "b", boxName: "Box", teams: [], hidden: false, working: false }],
      tasks: () => tasks, attention: () => ({ mine: [], theirs: [] }), actor: () => undefined, ...(stageWorld !== undefined ? { stageWorld } : {}),
      changes: { latest: 0, floor: 0, after: () => ({ reset: false, lines: [] }), onAppend: () => () => {}, onClose: () => () => {} }, noteAgents: () => {},
    },
    tokens: { clientFor: presented => (presented === "lbxp_dee" ? { credential } : { refused: "invalid" }), touch: () => AT },
    person: id => (id === "dee" ? { id, name: "Dee", role: "driver" } : undefined),
    installationMode: () => "organisation", version: "0.0.0", homeAgentOf: () => undefined,
    signIns: { blocked: () => undefined, failed: () => {}, succeeded: () => {} }, address: () => "127.0.0.1", devices: {} as never,
    chat: { conversations: () => [] } as never, decisions: {} as never, files: {} as never, desktops: {} as never, push: {} as never,
    idempotency: new IdempotencyStore({ ttlMs: 60_000 }), secretIdempotency: new IdempotencyStore({ ttlMs: 30_000 }), log: () => {},
  });
  const server = createServer((req, res) => { void frame.handle(req, res, new URL(req.url ?? "/", "http://localhost")); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
  return async (id?: string, query = "") => {
    const answer = await fetch(id ? `${base}/work/${id}` : `${base}/work?agentId=a2${query}`, { headers: { authorization: "Bearer lbxp_dee" } });
    assert.equal(answer.status, 200);
    return await answer.json() as Record<string, unknown>;
  };
}

test("every stage the page gives, the same on /api/v1, with whether it needs a person, why its work waits and what ends that", async t => {
  const tasks = [
    task("undelivered", "doing"),
    task("asked", "doing"),
    task("handed-in", "review", [{ by: "a2", status: "review" }]),
    task("agent-review", "review", [{ by: "a2", status: "review" }], { reviewerId: "a3" }),
    task("stuck", "blocked", [{ by: "a2", status: "blocked", note: "No access to the drive." }]),
    task("queued", "open"),
    task("running", "doing"),
    task("waiting", "doing", [], { workRoot: waitingRoot }),
    task("finished", "done", [{ by: "a2", status: "review" }, { by: "dee", status: "done" }]),
  ];
  const worlds: Record<string, Partial<StageWorld>> = { undelivered: { undelivered: true }, asked: { questionPending: true }, "agent-review": { reviewerIsAgent: true }, running: { active: true } };
  const read = await api(t, tasks, task => ({ ...calm, ...worlds[task.id] }));
  const stood = await Promise.all(tasks.map(async row => {
    const work = await read(row.id);
    return [row.id, work.stage, work.needsPerson, work.waitReason, work.waitEndsWhen];
  }));
  assert.deepEqual(stood, [
    ["undelivered", "person/delivery", true, undefined, undefined],
    ["asked", "person/answer", true, undefined, undefined],
    ["handed-in", "person/review", true, undefined, undefined],
    ["agent-review", "review", false, undefined, undefined],
    ["stuck", "person/blocked", true, undefined, undefined],
    ["queued", "working/queued", false, undefined, undefined],
    ["running", "working", false, undefined, undefined],
    ["waiting", "idle", false, "dependency", "result-arrives"],
    ["finished", "ended", false, undefined, undefined],
  ]);
  // The state and the waiting mark keep their meaning: a stage is beside them, not instead.
  const stuck = await read("stuck");
  assert.deepEqual([stuck.state, stuck.waitsOnMe], ["blocked", false]);
});

test("work nobody answered ends lapsed, which is not an acceptance; a person's acceptance and a send-back say so", async t => {
  const lapsed = task("lapsed", "done", [{ by: "a2", status: "review" }, { by: "host", status: "done", closed: "lapsed" }]);
  const delivered = task("delivered", "done", [{ by: "a2", status: "review" }, { by: "host", status: "done", closed: "delivery" }]);
  const accepted = task("accepted", "done", [{ by: "a2", status: "review" }, { by: "dee", status: "done" }]);
  const returned = task("returned", "doing", [{ by: "a2", status: "review" }, { by: "dee", status: "doing", note: "Shorter, please." }]);
  const read = await api(t, [lapsed, delivered, accepted, returned], () => calm);
  const settled = await Promise.all(["lapsed", "delivered", "accepted", "returned"].map(async id => (await read(id)).settled));
  assert.deepEqual(settled, ["lapsed", "closed", "accepted", "returned"]);
  assert.equal((await read("lapsed")).settledAt, "2026-12-01T10:00:00Z");
});

test("when what the stage reads cannot be read, the stage and the wait are left out, never guessed", async t => {
  const rows = [task("waiting", "doing", [], { workRoot: waitingRoot }), task("ended", "done")];
  for (const world of [undefined, () => undefined]) {
    const read = await api(t, rows, world);
    for (const id of ["waiting", "ended"]) {
      const work = await read(id);
      assert.deepEqual([work.stage, work.needsPerson, work.waitReason, work.waitEndsWhen], [undefined, undefined, undefined, undefined], id);
      assert.equal(work.state, id === "ended" ? "done" : "doing");
    }
  }
});

test("the agent list and detail agree on an answered handoff with no recorded turn", async t => {
  const stopped = task("returned-work", "blocked", [], {
    kept: 1,
    wait: { id: "block", by: "a2", at: AT, for: "blocked", on: "dee",
      answer: { id: "reply", what: "answered", by: "dee", at: AT } },
    workRoot: { automatic: true, state: { ...waitingRoot.state, taskId: "returned-work", wait: "handoff" } },
  });
  const read = await api(t, [stopped], () => calm);
  const page = await read();
  const items = page.items as Record<string, unknown>[];
  assert.equal(items.length, 1);
  for (const work of [items[0]!, await read(stopped.id)]) {
    assert.deepEqual([work.displayState, work.activity], ["handoff", "blocked"]);
    assert.deepEqual([work.state, work.stage, work.waitReason, work.waitsOnMe, work.settled],
      ["blocked", "person/blocked", "handoff", false, "answered"]);
  }
});

test("counts cover the filtered work before pagination and never promote unknown or blocked work to running", async t => {
  const read = await api(t, [
    task("a", "blocked"), task("b", "blocked"), task("c", "doing"), task("d", "doing"),
    task("e", "doing", [], { assigneeId: "other" }),
  ], row => row.id === "d" ? undefined : { ...calm, active: row.status === "doing" });
  const page = await read(undefined, "&limit=1&includeCounts=true");
  assert.equal((page.items as unknown[]).length, 1);
  assert.deepEqual(page.counts, { running: 1, queued: 0, waiting: 0, blocked: 2, ended: 0, unknown: 1, waitsOnMe: 0 });
  assert.equal((await read()).counts, undefined);
  assert.deepEqual((await read(undefined, "&state=blocked&includeCounts=true")).counts,
    { running: 0, queued: 0, waiting: 0, blocked: 2, ended: 0, unknown: 0, waitsOnMe: 0 });
});
