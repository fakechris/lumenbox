import { test } from "node:test";
import assert from "node:assert/strict";
import { goalResumable, resumeRequester, taskActor } from "./goal-resume.ts";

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
  assert.equal(taskActor({ requester: "p-ana" }, web, "p-ana"), "p-ana", "asked by the roster id: any sign-in of hers acts as it");
  assert.equal(taskActor({ requester: web }, web, "p-ana"), "p-ana", "a task that kept this sign-in is not matched by it: the name may have been somebody else's then");
  assert.equal(taskActor({ requester: "p-bo", reviewerId: "p-ana" }, web, "p-ana"), "p-ana", "her as its reviewer");
  assert.equal(taskActor({ requester: "feishu:ou_ana" }, web, "p-ana"), "p-ana", "asked from another sign-in: that one's to act on (INV-2870)");
  assert.equal(taskActor({ requester: "p-ana" }, undefined, undefined), "web", "the operator's own page names nobody");
});
