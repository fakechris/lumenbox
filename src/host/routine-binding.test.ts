/**
 * Who runs a routine, path by path (INV-3421), with the real record, decision, default binding and upgrade.
 * Ada is the sandbox's default agent; Mia and Bo are not. The registry here holds data only.
 */
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { agentSaved, RoutineRunners } from "./routine-binding.ts";
import { upgradeRunners } from "./routine-binding-upgrade.ts";
import { publishBinding, resolveRoutineAgent, routineDefault, routineDefaultPath } from "./routine-default.ts";
import { decideRunner, newRunner } from "./routine-runner.ts";
import { heartbeatAgentOf, heartbeatSlug } from "./standing.ts";

useTempDirCleanup();

type Row = { id: string; profile: { name: string; boxId?: string; hidden?: boolean } };

function world() {
  const root = tempDir("routine-binding-");
  const agents: Row[] = [
    { id: "a-ada", profile: { name: "Ada", boxId: "box1" } },
    { id: "a-bo", profile: { name: "Bo", boxId: "box1" } },
    { id: "a-mia", profile: { name: "Mia", boxId: "box1" } },
  ];
  const registry = {
    root, box: { id: "box1" },
    agentsIn: (box: string) => agents.filter(a => (a.profile.boxId ?? "box1") === box),
    tryGet: (id: string) => agents.find(a => a.id === id),
    boxOf: (id: string) => ({ id: agents.find(a => a.id === id)?.profile.boxId ?? "box1" }),
    has: (id: string) => agents.some(a => a.id === id),
  } as never;
  const path = join(root, "routine-runners.jsonl");
  let runners = new RoutineRunners(path);
  const inBox = (id: string, box = "box1") => agents.some(a => a.id === id && a.profile.boxId === box && a.profile.hidden !== true);
  const deps = {
    defaultAgent: (box = "box1") => routineDefault(registry, box),
    resolveAgent: (name: string, box?: string) => resolveRoutineAgent(registry, name, box),
    binding: (slug: string, box = "box1") => runners.get(box, slug),
    heartbeatOf: (slug: string, box = "box1") => { const id = heartbeatAgentOf(slug); return id !== undefined && inBox(id, box) ? id : undefined; },
    canRun: inBox,
  };
  const nameOf = (id: string) => agents.find(a => a.id === id)?.profile.name ?? id;
  /** "Mia", or "refused". */
  const runs = (slug: string, runAs?: string, boxId = "box1") => {
    const decision = decideRunner(deps, { slug, boxId, ...(runAs !== undefined ? { runAs } : {}) }, nameOf);
    return decision.agent !== undefined ? nameOf(decision.agent) : "refused";
  };
  /** An agent saves the routine's own file, by a tool or by a shell command the host compared before and after. */
  const saves = (who: Row, slug: string, asks: string | undefined, born = false) =>
    agentSaved(runners, { box: who.profile.boxId ?? "box1", slug, agentId: who.id, agentName: who.profile.name, asks, born });
  const [ada, bo, mia] = agents as [Row, Row, Row];
  assert.equal(nameOf(deps.defaultAgent()!), "Ada");
  return { root, agents, registry, path, deps, runs, saves, ada, bo, mia, nameOf, runners: () => runners, restart: () => { runners = new RoutineRunners(path); } };
}

test("an agent's own routine runs as it; nobody else's edit, by any means, changes who runs it", () => {
  const w = world();
  w.saves(w.mia, "digest", "Mia", true);
  assert.equal(w.runs("digest", "Mia"), "Mia");
  // Bo edits another file in the folder: nothing is said about the routine's own file, so nothing reaches the record.
  assert.equal(w.runs("digest", "Mia"), "Mia");
  // Bo rewrites the routine's own file, by a tool or by `sed -i`: seen as Bo's save, and not Bo's to decide.
  w.saves(w.bo, "digest", "Mia");
  assert.equal(w.runs("digest", "Mia"), "Mia");
  w.saves(w.bo, "digest", "Bo");
  assert.equal(w.runs("digest", "Bo"), "Mia", "naming himself in Mia's routine does not take it");
  w.saves(w.bo, "digest", undefined);
  assert.equal(w.runs("digest"), "Mia", "nor does deleting the line");
  // Mia's own later saves decide nothing either: the file says what the routine does, the record says who runs it.
  w.saves(w.mia, "digest", undefined);
  assert.equal(w.runs("digest"), "Mia", "dropping the line is an edit, not a hand-over");
  w.saves(w.mia, "digest", "Bo");
  assert.equal(w.runs("digest", "Bo"), "Mia", "nor is writing another name");
  w.restart();
  assert.equal(w.runs("digest", "Bo"), "Mia", "the record is on disk");
});

test("set, save, then schedule: a rename followed by an edit, and a person's return to the default, each run as decided", () => {
  const w = world();
  // Mia makes it, is renamed, and goes on maintaining it with the old name still in the file.
  w.saves(w.mia, "digest", "Mia", true);
  w.mia.profile.name = "Mira";
  assert.equal(w.runs("digest", "Mia"), "Mira");
  w.saves(w.mia, "digest", "Mia");
  assert.equal(w.runs("digest", "Mia"), "Mira", "her edit after the rename does not stop her routine");
  w.saves(w.bo, "digest", "Mia");
  assert.equal(w.runs("digest", "Mia"), "Mira", "nor does a colleague's");

  // A person says: the default agent. That is a decision, not the absence of one, though the file still asks for Mia.
  w.runners().set("box1", "digest", undefined, { kind: "person", id: "p-cy" }, "assigned");
  assert.equal(w.runs("digest", "Mia"), "Ada", "it runs as the default agent, not refused");
  assert.equal(decideRunner(w.deps, { slug: "digest", runAs: "Mia", boxId: "box1" }, w.nameOf).bound, undefined, "and is recorded as a default run");
  w.saves(w.mia, "digest", "Mira");
  assert.equal(w.runs("digest", "Mira"), "Ada", "a save naming herself does not take it back: setting it does");
  publishBinding(routineDefaultPath(w.root, "box1"), { box: "box1", agent: "a-bo", name: "Bo", source: "admin", at: new Date().toISOString() }, true);
  assert.equal(w.runs("digest", "Mira"), "Bo", "following the default means following it when it changes");
  w.restart();
  assert.equal(w.runs("digest", "Mira"), "Bo", "the decision is on disk, distinct from no record");
  assert.equal(w.runs("never-decided", "Mira"), "refused", "where nobody decided, the file's request for another agent is still refused");

  // An agent making a routine that names nobody decides too: the default agent, and later lines in the file do not change it.
  w.saves(w.mia, "notes", undefined, true);
  w.saves(w.mia, "notes", "Mira");
  assert.equal(w.runs("notes", "Mira"), "Bo");
});

test("naming another agent borrows nothing; a copy has no record; a routine made anew at an old name starts over", () => {
  const w = world();
  w.saves(w.bo, "retro", "Mia", true);
  assert.equal(w.runs("retro", "Mia"), "refused", "Bo naming Mia");
  assert.equal(w.runs("retro"), "Ada", "without the line it runs as the default agent");
  w.saves(w.mia, "digest", "Mia", true);
  // `cp -r digest digest-2` by hand, unseen: same bytes, no record.
  assert.equal(w.runs("digest-2", "Mia"), "refused");
  // The copy made by Mia through a command the host compared: it is a new routine, and hers.
  w.saves(w.mia, "digest-2", "Mia", true);
  assert.equal(w.runs("digest-2", "Mia"), "Mia");
  // digest is removed; Bo makes a new one at the same name saying `agent: Mia`.
  w.saves(w.bo, "digest", "Mia", true);
  assert.equal(w.runs("digest", "Mia"), "refused", "the earlier record was about the routine that is gone");
  w.saves(w.bo, "digest", "Bo");
  assert.equal(w.runs("digest", "Bo"), "Bo", "Bo's own new routine may run as Bo");
});

test("a rename, a new default and a removed agent each have one stated result", () => {
  const w = world();
  w.saves(w.mia, "digest", "Mia", true);
  w.mia.profile.name = "Mira";
  assert.equal(w.runs("digest", "Mia"), "Mira", "the record holds an id: a rename changes nothing");
  w.agents.push({ id: "a-new", profile: { name: "Mia", boxId: "box1" } });
  assert.equal(w.runs("digest", "Mia"), "Mira", "and a newcomer taking the old name takes no routine");

  // Made on the page for the default agent, by a person: it keeps that agent when the default changes.
  w.runners().set("box1", "weekly", newRunner(w.deps, "a-ada", "box1", w.nameOf).agent, { kind: "person", id: "p-cy" }, "page");
  publishBinding(routineDefaultPath(w.root, "box1"), { box: "box1", agent: "a-bo", name: "Bo", source: "admin", at: new Date().toISOString() }, true);
  assert.equal(w.runs("weekly", "a-ada"), "Ada");
  assert.equal(w.runs("plain"), "Bo", "a routine nobody set a runner for follows the default");
  assert.equal(newRunner(w.deps, "a-mia", "box1", w.nameOf).agent, undefined, "the page still offers only the default agent for a new routine");

  w.mia.profile.hidden = true;
  const gone = decideRunner(w.deps, { slug: "digest", runAs: "Mia", boxId: "box1" }, w.nameOf);
  assert.equal(gone.agent, undefined);
  assert.match(gone.reason ?? "", /Mira, the agent set to run this automation, is no longer available.*POST \/api\/schedules\/runner/);
  // A person assigns another runner: the third place a record is written.
  w.runners().set("box1", "digest", "a-bo", { kind: "person", id: "p-cy" }, "assigned");
  assert.equal(w.runs("digest", "Mia"), "Bo");
  assert.deepEqual(w.runners().get("box1", "digest")?.by, { kind: "person", id: "p-cy" });
});

test("the scheduler's row and a page's copy of it name the same runner, a heartbeat included", () => {
  const w = world();
  const row = { slug: heartbeatSlug("a-mia"), runAs: "a-mia", boxId: "box1" };
  assert.equal(decideRunner(w.deps, row, w.nameOf).agent, "a-mia");
  assert.equal(decideRunner(w.deps, { ...row }, w.nameOf).agent, "a-mia");
  assert.equal(w.runs(heartbeatSlug("a-mia"), "a-mia", "box2"), "refused", "her heartbeat is in her own sandbox only");
});

test("upgrade: each older routine keeps the agent that was running it, once", () => {
  const w = world();
  const routines = [
    { slug: "own", runAs: "Mia" },          // Mia wrote it, on the old ledger
    { slug: "weekly", runAs: "a-ada" },     // made on the page: names the default by id
    { slug: "renamed", runAs: "Mimi" },     // names an agent by a name it no longer has; Mia ran it last
    { slug: "touched", runAs: "Mia" },      // Bo was the last writer on the old ledger, Mia its last run
    { slug: "borrowed", runAs: "Mia" },     // Bo wrote it and it never ran
    { slug: "plain" },
  ];
  const lastRan: Record<string, string> = { renamed: "a-mia", touched: "a-mia", plain: "a-ada" };
  const wrote: Record<string, string> = { own: "a-mia", touched: "a-bo", borrowed: "a-bo" };
  const upgrade = () => upgradeRunners(w.runners(), "box1", {
    routines, defaultAgent: w.deps.defaultAgent(), resolveAgent: name => w.deps.resolveAgent(name, "box1"),
    lastRan: slug => lastRan[slug], wrote: slug => wrote[slug], inBox: id => w.deps.canRun(id, "box1"),
  });
  upgrade();
  const after = () => Object.fromEntries(routines.map(r => [r.slug, w.runs(r.slug, r.runAs)]));
  const expected = { own: "Mia", weekly: "Ada", renamed: "Mia", touched: "Mia", borrowed: "refused", plain: "Ada" };
  assert.deepEqual(after(), expected);
  assert.deepEqual(w.runners().get("box1", "own")?.by, { kind: "host", id: "upgrade" });
  assert.equal(w.runners().get("box1", "plain"), undefined, "a file naming nobody needs no record");
  // Done once: a later look, after things moved, writes nothing more.
  wrote.borrowed = "a-mia";
  w.restart();
  upgrade();
  assert.deepEqual(after(), expected);
  assert.equal(w.runners().upgraded("box1"), true);
  assert.equal(w.runners().upgraded("box2"), false);
});

test("the record file survives a torn line and ignores rows it cannot read", () => {
  const w = world();
  w.saves(w.mia, "digest", "Mia", true);
  appendFileSync(w.path, JSON.stringify({ box: "box1", slug: "odd", runner: "a-bo", by: { kind: "robot", id: "x" } }) + "\n{torn");
  w.restart();
  assert.equal(w.runners().get("box1", "digest")?.runner, "a-mia");
  assert.equal(w.runners().get("box1", "odd"), undefined, "a row that does not say what kind of actor decided is not a record");
});
