import { test } from "node:test";
import assert from "node:assert/strict";
import { goalResumable, resumeRequester, taskActor } from "./goal-resume.ts";

test("a resume is asked as the requester when the session is theirs, else as the session's person (INV-2853)", () => {
  const task = { requester: "feishu:ou_1" };
  assert.equal(resumeRequester(task, "feishu:ou_1", "p1"), "feishu:ou_1", "the raw sign-in that asked for the work");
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

// A member signed in on the web drops, updates and objects to their own task as the task names them (INV-2971).
test("a person acts on a task under the name the task gives them, whichever sign-in they use", () => {
  const personOf = (id: string) => ({ "web:ana@example.test": "p-ana", "feishu:ou_ana": "p-ana", "p-ana": "p-ana" } as Record<string, string>)[id];
  assert.equal(taskActor({ requester: "p-ana" }, "web:ana@example.test", "p-ana", personOf), "p-ana", "asked by the roster id");
  assert.equal(taskActor({ requester: "feishu:ou_ana" }, "web:ana@example.test", "p-ana", personOf), "feishu:ou_ana", "asked from another door of hers");
  assert.equal(taskActor({ requester: "p-bo", reviewerId: "feishu:ou_ana" }, "web:ana@example.test", "p-ana", personOf), "feishu:ou_ana", "her as its reviewer");
  assert.equal(taskActor({ requester: "p-bo" }, "web:ana@example.test", "p-ana", personOf), "p-ana", "somebody else's: her roster id, which the board refuses");
  assert.equal(taskActor({ requester: "p-ana" }, undefined, undefined, personOf), "web", "the operator's own page names nobody");
});
