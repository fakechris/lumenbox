import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Principals } from "../host/principals.ts";
import { TaskStore } from "../host/tasks.ts";
import { boardReadsRoster, goalResumable, resumeRequester, taskActor } from "./goal-resume.ts";
import { personActions } from "./person-actions.ts";

test("a resume is asked as the person the session's door found (INV-2853, INV-3420)", () => {
  const task = { requester: "feishu:ou_1" };
  assert.equal(resumeRequester(task, "feishu:ou_1", "p1"), "p1", "the person the door found, whatever name the task kept");
  assert.equal(resumeRequester({ requester: "p1" }, "feishu:ou_1", "p1"), "p1", "a linked sign-in is its roster person");
  assert.equal(resumeRequester({ requester: "web" }, undefined, undefined), "web", "the operator's own page names nobody");
  assert.equal(resumeRequester({ requester: "the operator" }, undefined, undefined), "web", "and is not whoever a task happens to call the operator");
});

test("the page is told a goal can be picked up by the rule the press is held to: who asks, whether they may drive its agent, and what the loop says", () => {
  const asked: string[] = [];
  let problem: string | undefined;
  const deps = { loop: { resumeProblem: (id: string, requester: string) => { asked.push(`${id} as ${requester}`); return problem as never; } }, mayDrive: (agentId: string) => agentId !== "locked", by: "feishu:ou_1", person: "p1" };
  const task = { id: "t1", requester: "p1", assigneeId: "nova" };
  assert.equal(goalResumable(task, deps), true);
  assert.deepEqual(asked, ["t1 as p1"], "the loop is asked as the person the press would be");
  problem = "other-work";
  assert.equal(goalResumable(task, deps), false, "whatever the loop would refuse is not offered");
  problem = undefined;
  assert.equal(goalResumable({ ...task, assigneeId: "locked" }, deps), false, "nor is work whose agent this person may not drive");
  assert.equal(goalResumable({ id: "t2", requester: "p1" }, deps), false, "nor work nobody is doing");
  assert.equal(goalResumable(task, { ...deps, loop: undefined }), false, "with no goal loop nothing resumes");
});

// A member signed in on the web drops, updates and objects to their own task under their roster id, which is what a task keeps (INV-2971, INV-3420).
test("a person acts on a task as their roster person, whichever sign-in the session is", () => {
  const web = "web:ana@example.test";
  let mode = "organisation";
  const roster = { list: () => [{ id: "p-ana" }, { id: "p-bo" }], byId: (id: string) => ["p-ana", "p-bo"].includes(id) ? { id } : undefined, installation: () => ({ mode }) } as never, agents = { has: (id: string) => id === "vic" };
  const as = (requester: string, person: string | undefined, role = "driver", ending = true) => taskActor({ requester }, person, role, roster, agents, ending);
  assert.equal(as("p-ana", "p-ana"), "p-ana", "asked by the roster id: any sign-in of hers acts as it");
  assert.equal(as(web, "p-ana"), "p-ana", "a task that kept this sign-in is not matched by it: the name may have been somebody else's then");
  assert.equal(as("p-ana", undefined), "web", "the operator's own page names nobody");
  // Work whose requester the roster has nobody for is nobody's to act on as theirs; an Admin ends it as the operator's page does, and does nothing else as it.
  assert.deepEqual([as(web, "p-bo", "admin"), as("p-ana", "p-bo", "admin"), as("vic", "p-bo", "admin"), as("host", "p-bo", "admin")], ["web", "p-bo", "p-bo", "p-bo"],
    "only for a requester that is no member, no agent and not the host");
  assert.equal(as(web, "p-bo", "admin", false), "p-bo", "and only to end it: any other write is the Admin's own, and is refused as anyone's would be");
  mode = "single-machine";
  assert.equal(as(web, "p-bo", "admin", false), "web", "an installation with one person has nobody who is gone: its person is the operator for every write");
});

test("a request waiting on a name no member holds: an Admin ends it, from the page and the phone, and does nothing else with it; nobody else does (INV-3434)", async () => {
  const AGENT = "11111111-1111-4111-8111-111111111111", agents = { has: (id: string) => id === AGENT };
  const ada = { id: "p-ada0000001", name: "Ada", role: "admin", identities: ["web:ada"] };
  const bo = { id: "p-bo00000001", name: "Bo", role: "driver", identities: ["web:bo"] };
  const cy = { id: "p-cy00000001", name: "Cy", role: "driver", identities: ["web:cy"] };
  const dir = mkdtempSync(join(tmpdir(), "unowned-wait-")), roster = join(dir, "principals.json");
  writeFileSync(roster, JSON.stringify({ principals: [ada, bo, cy] }));
  const principals = new Principals(roster, { warn: () => {} });
  const board = new TaskStore(join(dir, "tasks.jsonl"), () => {});
  board.agents = agents;
  boardReadsRoster(board, principals, agents);
  /** A card blocked on a question to whoever asked for the work. */
  const waiting = (requester: string) => {
    const task = board.create({ title: "Quarterly figures", requester, assigneeId: AGENT, conversation: "main" })!;
    board.update(task.id, { status: "doing" }, AGENT);
    board.update(task.id, { status: "blocked", note: "Which quarter?", options: ["Q1", "Q2"] }, AGENT);
    return board.get(task.id)!;
  };
  /** Who the route acts as for this write: the operator's page only for an Admin ending it (server.ts `taskBy`). */
  const as = (task: { requester: string }, person: typeof ada, changes: Parameters<TaskStore["update"]>[1] = { status: "dropped" }) => taskActor(task, person.id, person.role, principals, agents, changes.status === "dropped");
  const write = (id: string, changes: Parameters<TaskStore["update"]>[1], by: string, operator?: string) => { const moved = board.update(id, { ...changes, ...(by === "web" && operator !== undefined ? { operator } : {}) }, by); return moved?.coerced === undefined ? board.get(id)!.status : "refused"; };
  const press = (card: { id: string; requester: string }, changes: Parameters<TaskStore["update"]>[1], person: typeof ada) => write(card.id, changes, as(card, person, changes), person.id);

  // While Bo is a member his request is his: not Ada's as an Admin, not Cy's.
  const his = waiting(bo.id);
  assert.equal(his.wait?.on, bo.id);
  assert.deepEqual([press(his, { status: "dropped" }, ada), press(his, { snoozeUntil: "2027-01-10" }, ada), press(his, { status: "done" }, cy)], ["refused", "refused", "refused"]);
  // A record from before records kept the roster id: it kept a sign-in, as requester and as whom it waits on.
  const old = waiting("web:someone-long-gone");
  // Bo leaves the roster.
  writeFileSync(roster, JSON.stringify({ principals: [ada, cy] }));
  principals.reload();
  for (const card of [his, old]) {
    assert.equal(as(card, ada), "web", "an Admin ends it as the operator's page does");
    assert.equal(press(card, { status: "dropped" }, cy), "refused", "it is still not another member's");
    // Ending is all an Admin does with it. Accepting it, answering it, putting it off and moving it are its person's, who is gone:
    // said by an Admin they would be a verdict nobody gave ("accepted", by nobody).
    for (const changes of [{ status: "done" }, { status: "doing" }, { snoozeUntil: "2027-01-10" }, { note: "Q1" }] as const) {
      assert.equal(press(card, changes, ada), changes.status === undefined && !("snoozeUntil" in changes) ? "blocked" : "refused", JSON.stringify(changes));
      // Even written as the operator's page, the board itself takes nothing but the ending.
      if (!("note" in changes)) assert.equal(write(card.id, changes, "web"), "refused", `as web: ${JSON.stringify(changes)}`);
    }
    assert.equal(board.get(card.id)!.status, "blocked");
    assert.equal(board.get(card.id)!.snoozeUntil, undefined);
    assert.equal(board.get(card.id)!.wait?.answer, undefined, "an Admin's remark is a remark: the request is still unanswered");
  }
  assert.equal(press(his, { status: "dropped" }, ada), "dropped");
  const ended = board.get(his.id)!.history.at(-1)!;
  assert.deepEqual([ended.status, ended.by, ended.operator], ["dropped", "web", ada.id], "the line says it was ended from the operator's page, and by whom");
  // The phone's decision goes through the same reading of who is acting.
  const phone = personActions({
    board: () => board, workControl: { preview: () => ({}), cancel: async () => {} } as never, questions: { noteReply: () => {} } as never,
    message: async () => {}, running: () => false, identitiesOf: () => [], log: () => {},
    actsAs: (task, id, ending) => taskActor(task, id, principals.byId(id)?.role ?? "", principals, agents, ending),
  });
  assert.equal((await phone.work(cy.id, old.id, "stop")).ok, false);
  assert.equal(board.get(old.id)!.status, "blocked", "Cy's stop from the phone changes nothing");
  assert.equal((await phone.work(ada.id, old.id, "done")).ok, false, "nor does an Admin's 'done' from the phone");
  assert.equal((await phone.work(ada.id, old.id, "put-off", "2027-01-10")).ok, false);
  assert.deepEqual(await phone.work(ada.id, old.id, "stop"), { ok: true });
  assert.deepEqual([board.get(old.id)!.status, board.get(old.id)!.history.at(-1)!.operator], ["dropped", ada.id]);
});

test("a request is listed for the member its record names: a sign-in handed to another member lists them nothing, and a name no member holds is on nobody's list (INV-3436)", async () => {
  const { attentionFor } = await import("../host/attention.ts");
  const { taskListedFor } = await import("./goal-resume.ts");
  const AGENT = "11111111-1111-4111-8111-111111111111", agents = { has: (id: string) => id === AGENT };
  const ada = { id: "p-ada0000001", name: "Ada", role: "admin", identities: ["web:ada"] };
  const bo = { id: "p-bo00000001", name: "Bo", role: "driver", identities: ["web:bo", "ding:shared"] };
  const cy = { id: "p-cy00000001", name: "Cy", role: "driver", identities: ["web:cy"] };
  const dir = mkdtempSync(join(tmpdir(), "listed-for-")), roster = join(dir, "principals.json");
  writeFileSync(roster, JSON.stringify({ principals: [ada, bo, cy] }));
  const principals = new Principals(roster, { warn: () => {} });
  const board = new TaskStore(join(dir, "tasks.jsonl"), () => {});
  board.agents = agents;
  boardReadsRoster(board, principals, agents);
  const waiting = (title: string, requester: string) => {
    const task = board.create({ title, requester, assigneeId: AGENT, conversation: "main" })!;
    board.update(task.id, { status: "doing" }, AGENT);
    board.update(task.id, { status: "blocked", note: "Which quarter?", options: ["Q1", "Q2"] }, AGENT);
    return task.id;
  };
  const hers = waiting("Hers by roster id", bo.id), old = waiting("Kept a sign-in", "ding:shared");
  /** What the page and the phone list as needing this person: the same call, with the roster's reading of a task's names. */
  const needs = (person: typeof ada) => {
    const held = principals.byId(person.id)!;
    return attentionFor({ principalId: person.id, identities: [...held.identities, ...(held.aliases ?? [])], owns: kept => taskListedFor(board, kept, { principalId: person.id }),
      tasks: board.list(), questions: [], nameOf: id => id }).mine.map(item => item.ref).sort();
  };
  const listed = (...ids: string[]) => [...ids].sort();
  // Bo holds the sign-in the old record kept: that makes it nobody's, not his — a press of his would be refused.
  assert.deepEqual(needs(bo), listed(hers));
  assert.equal(board.update(old, { status: "done" }, bo.id)?.coerced !== undefined, true, "and the board refuses him, as before");
  // The sign-in moves to Cy: neither record follows it, and the one that names Bo stays his.
  writeFileSync(roster, JSON.stringify({ principals: [ada, { ...bo, identities: ["web:bo"] }, { ...cy, identities: ["web:cy", "ding:shared"] }] }));
  principals.reload();
  assert.deepEqual([needs(bo), needs(cy)], [listed(hers), []]);
  // The one nobody can answer is on nobody's list, an Admin's too: she closes it from its panel, as the operator's page does.
  assert.deepEqual(needs(ada), []);
  assert.equal(board.update(old, { status: "dropped" }, taskActor(board.get(old), ada.id, ada.role, principals, agents, true))?.coerced, undefined);
  // Put off by the member it waits on: off their list until the day, as a request with no answers to pick is.
  board.update(hers, { snoozeUntil: "2099-01-01" }, bo.id);
  assert.deepEqual(needs(bo), []);
});
