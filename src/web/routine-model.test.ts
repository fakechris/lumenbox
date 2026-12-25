import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeEl, pageFunctions, type Fake } from "./testing/first-screen-page.ts";

test("a routine model edit keeps the box and runner, and restores the previous selection after a failed save (INV-3326)", async () => {
  const requests: unknown[] = [];
  let refused = false;
  const page = pageFunctions(["routineModelPicker", "selectOf", "labelled"], {
    auto: { home: "home", modelChoices: { writer: [{ id: "new", model: "Other" }] } },
    el: (...args: Parameters<typeof fakeEl>) => Object.assign(fakeEl(...args), { style: {} }),
    t: (key: string) => key, failed: () => { refused = true; },
    postJson: async (path: string, body: object) => { requests.push([path, { ...body }]); throw new Error("stale"); },
  });
  const target = { slug: "digest", runnerId: "writer", boxId: "two" };
  assert.equal(page.routineModelPicker!(target), null);
  const node = page.routineModelPicker!({ ...target, selectedModel: "removed" }).kids[0] as Fake & { value: string };
  assert.equal(node.kids.at(-1)?.text, "ui.next.session.unavailable");
  node.value = "new";
  node.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, [["/api/schedules/model", { ...target, model: "new" }]]);
  assert.equal(refused, true);
  assert.equal(node.disabled, false);
  assert.equal(node.value, "removed");
});

test("assigning a runner: the person must direct the agent they name and the one it runs as now; the record says a person decided (INV-3421)", async () => {
  const { setRoutineRunner, routineMadeBy } = await import("./routine-model.ts");
  const { RoutineRunners } = await import("../host/routine-binding.ts");
  const records = new RoutineRunners(null), made: string[] = [];
  const agents: Record<string, { id: string; profile: { name: string; hidden?: boolean }; box: string }> = {
    "a-ada": { id: "a-ada", profile: { name: "Ada" }, box: "box1" }, "a-mia": { id: "a-mia", profile: { name: "Mia" }, box: "box1" },
    "a-far": { id: "a-far", profile: { name: "Far" }, box: "box2" },
  };
  const host = {
    people: { operator: "p-operator" },
    registry: { box: { id: "box1" }, tryGet: (id: string) => agents[id], has: (id: string) => id in agents, boxOf: (id: string) => ({ id: agents[id]!.box }) },
    scheduler: { status: async () => [{ slug: "digest", boxId: "box1" }], created: (slug: string, box: string) => made.push(`${box}/${slug}`) },
    runners: () => ({ runnersIn: () => records }),
  } as never;
  const access = (drives: string[]) => ({ mayReadBox: (id: string) => id === "box1", mayReadAgent: () => true, canDrive: (id: string) => drives.includes(id) });
  const set = (drives: string[], body: Record<string, unknown>, person: string | null = "p-cy") => setRoutineRunner(host, access(drives), { slug: "digest", boxId: "box1", ...body }, person ?? undefined).then(r => r.status);

  routineMadeBy(host, "box1", "digest", "a-ada", "p-cy");
  assert.deepEqual([made, records.get("box1", "digest")?.runner, records.get("box1", "digest")?.how], [["box1/digest"], "a-ada", "page"]);
  assert.equal(await set(["a-mia"], { agentId: "a-mia" }), 403, "directing Mia is not enough to take a routine from Ada");
  assert.equal(await set(["a-ada"], { agentId: "a-mia" }), 403, "nor is directing Ada enough to hand it to Mia");
  assert.equal(await set(["a-ada", "a-mia", "a-far"], { agentId: "a-far" }), 403, "an agent of another sandbox cannot run it");
  assert.equal(await set(["a-ada", "a-mia"], { agentId: "a-mia", slug: "nothing" }), 404);
  assert.equal(records.get("box1", "digest")?.runner, "a-ada", "a refusal writes nothing");
  assert.equal(await set(["a-ada", "a-mia"], { agentId: "a-mia" }), 200);
  assert.deepEqual(records.get("box1", "digest"), { ...records.get("box1", "digest")!, runner: "a-mia", by: { kind: "person", id: "p-cy" }, how: "assigned" });
  assert.equal(await set(["a-mia"], { agentId: "" }, null), 200, "back to the default agent, by the operator of an installation nobody signs in to");
  assert.deepEqual([records.get("box1", "digest")?.runner, records.get("box1", "digest")?.by.id], [undefined, "p-operator"]);
  // What the scheduler does next, read the way it reads it: the default agent runs it, though the file still asks for Mia.
  const { decideRunner } = await import("../host/routine-runner.ts");
  const next = () => decideRunner({ defaultAgent: () => "a-ada", resolveAgent: name => (name === "Mia" ? "a-mia" : undefined), binding: slug => records.get("box1", slug), canRun: () => true }, { slug: "digest", runAs: "Mia", boxId: "box1" }, id => id);
  assert.deepEqual(next(), { agent: "a-ada" }, "the answer was 200 and the next run is the default agent's, not a refusal");
  assert.equal(await set(["a-ada", "a-mia"], { agentId: "a-mia" }), 200);
  assert.deepEqual(next(), { agent: "a-mia", bound: true });
  records.forget("box1", "digest");
  assert.equal(await set(["a-mia"], { agentId: "" }), 403, "nobody has decided and nobody is named: there is no decision to record");
  assert.match(next().reason ?? "", /nobody with the right to has set it/, "and an undecided routine asking for another agent is still refused");
});

test("a routine whose file cannot be read is said to a person who may read its sandbox, and to nobody else (INV-3579)", async () => {
  const { runByHand, schedulePage } = await import("./routine-model.ts");
  const boxes = [{ id: "box1", name: "Office" }, { id: "box2", name: "Lab" }];
  const host = {
    registry: { box: boxes[0], listBoxes: () => boxes, boxById: (id: string) => boxes.find(box => box.id === id), list: () => [], defaultBox: () => boxes[0] },
    scheduler: { status: async () => [], reportHistory: () => [], keyOf: (r: { slug: string }) => r.slug, runs: (key: string) => (key === "digest" ? [{}] : []) },
    routineResults: { list: () => [] }, runners: () => ({ deps: { binding: () => undefined } }),
    skillsFor: () => ({ current: () => ({ skills: [], problems: [], read: true, unread: [
      { slug: "digest", path: "/w/digest", why: "refused" }, { slug: "howto", path: "/w/howto", why: "refused" }, { slug: "draft", path: "/w/draft", why: "invalid", detail: "x" },
    ] }) }),
  } as never;
  const reads = (...ids: string[]) => ({ mayReadBox: (id: string) => ids.includes(id), mayReadAgent: () => true, canDrive: () => true });
  const seen = async (...ids: string[]) => (await schedulePage(host, reads(...ids), false)).unread.map(row => [row.boxName, row.slug, "routine" in row]);
  assert.deepEqual(await seen("box1"), [["Office", "digest", true], ["Office", "howto", false]], "a draft nobody ran as a routine is the skills page's");
  assert.deepEqual(await seen(), []);
  const run = async (slug: string, ...ids: string[]) => { const got = await runByHand(host, reads(...ids), { slug, boxId: "box2" }); return [got.status, (got.body as { code: string }).code]; };
  assert.deepEqual(await run("digest", "box2"), [409, "routine-unreadable"]);
  assert.deepEqual(await run("digest", "box1"), [403, "box-not-yours"], "the same answer as for a routine that is not there");
  assert.deepEqual(await run("nothing", "box1"), await run("digest", "box1"));
});
