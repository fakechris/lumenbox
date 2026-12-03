/**
 * What an agent's write of a routine file becomes (INV-2654): a new routine starts observed, by the
 * host's hand; a standing one keeps how it acts whatever the rewrite left out.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { routineAsWritten, shellSkillWrites, skillFileAsWritten } from "./routine-written.ts";
import { parseSkillFile, skillFrom } from "./skills.ts";

const SKILLS = "/home/box/work/skills";
const file = (lines: string, body = "Look, and say what changed.") => `---\nname: Price watch\ndescription: Use when prices are to be checked.\n${lines}\n---\n${body}\n`;
const modeOf = (content: string) => { const read = skillFrom("price-watch", parseSkillFile(content)); assert.ok("skill" in read, JSON.stringify(read)); return read.skill.mode; };

test("a routine an agent creates with no mode is written with mode: observe, and its author is told — with the end it lacks, once", () => {
  const born = routineAsWritten(undefined, file('schedule: "0 9 * * *"\nauthored_by: Ada'));
  assert.equal(modeOf(born.content), "observe", "the file itself says it, so the page and the next reader see what the scheduler does");
  assert.match(born.note ?? "", /starts in `mode: observe`.*nothing runs/s);
  assert.match(born.note ?? "", /It has no end: .*`until: <date>`, `max_runs: <n>` or `for: <task id>`/, "a recurring routine with no end is reminded of one, and not refused");

  const ending = routineAsWritten(undefined, file('schedule: "0 9 * * *"\nuntil: 2026-12-16'));
  assert.equal(modeOf(ending.content), "observe");
  assert.doesNotMatch(ending.note ?? "", /It has no end/, "one that says its end is not reminded");
  assert.doesNotMatch(routineAsWritten(undefined, file('schedule: "@at 2026-12-16T09:00"')).note ?? "", /It has no end/, "nor is a one-time routine, which ends by running");
  assert.equal(modeOf(routineAsWritten(undefined, file("trigger: message\nmatch: deploy failed")).content), "observe", "a listener is a routine too");

  const skill = file("scope: global");
  assert.equal(modeOf(routineAsWritten(skill, file('schedule: "@daily"')).content), "observe", "a skill that gains a schedule is a routine being created");
  assert.deepEqual(routineAsWritten(undefined, skill), { content: skill }, "a skill with nothing that fires is left exactly as written");
});

test("what the agent says is kept: mode: auto on a routine a person asked to act runs, and nothing is added", () => {
  const asked = file('schedule: "0 22 * * *"\nuntil: 2026-12-16\nmode: auto');
  assert.deepEqual(routineAsWritten(undefined, asked), { content: asked });
});

test("a rewrite never changes how a standing routine acts by leaving the line out", () => {
  const standing = file('schedule: "0 9 * * *"'), rewritten = file('schedule: "0 9 * * *"', "Look twice, and say what changed.");
  assert.deepEqual(routineAsWritten(standing, rewritten), { content: rewritten }, "a routine with no mode — a person's, a template's, one on disk before this rule — still has none, and still runs");
  assert.equal(modeOf(routineAsWritten(file('schedule: "0 9 * * *"\nmode: observe'), rewritten).content), "observe", "one being observed is not let loose by a rewrite that dropped the line");
  assert.equal(modeOf(routineAsWritten(file('schedule: "0 9 * * *"\nmode: off'), rewritten).content), "off");
  assert.equal(modeOf(routineAsWritten(file('schedule: "0 9 * * *"\nmode: auto'), rewritten).content), "auto", "and one a person let run stays running");
  assert.equal(routineAsWritten(file('schedule: "0 9 * * *"\nmode: observe'), rewritten).note, undefined, "nothing new happened, so nothing is said");
});

test("the rules apply to a skill's own file in the agent's box and nowhere else; a template's setup turn keeps the template's stamp instead", async () => {
  const content = file('schedule: "0 9 * * *"');
  const none = async () => undefined;
  assert.equal(modeOf((await skillFileAsWritten({ path: `${SKILLS}/price-watch/SKILL.md`, content, skills: SKILLS }, none)).content), "observe");
  assert.deepEqual(await skillFileAsWritten({ path: "/home/box/work/notes/SKILL.md", content, skills: SKILLS }, none), { content, note: "" }, "a file outside the skills directory is not a skill");
  assert.deepEqual(await skillFileAsWritten({ path: `${SKILLS}/price-watch/notes.md`, content, skills: SKILLS }, none), { content, note: "" }, "nor is a helper beside one");
  const setup = await skillFileAsWritten({ path: `${SKILLS}/price-watch/SKILL.md`, content, skills: SKILLS, templateSetup: "tpl1" }, none);
  assert.match(setup.content, /paused: true/);
  assert.match(setup.content, /authored_by: template:tpl1/);
  assert.equal(modeOf(setup.content), undefined, "a template's routine waits paused for its person, as before");
});

test("a routine written through the shell is read back after the command and held to the same rules", async () => {
  const files = new Map<string, string>([[`${SKILLS}/standing/SKILL.md`, file('schedule: "0 9 * * *"')]]);
  const box = {
    readFile: async (path: string) => { const content = files.get(path); if (content === undefined) throw new Error(`${path} does not exist`); return { content }; },
    writeFile: async (path: string, content: string) => { files.set(path, content); },
  };
  const after = await shellSkillWrites(box, SKILLS, ["price-watch", "standing", "untouched"]);
  files.set(`${SKILLS}/price-watch/SKILL.md`, file('schedule: "@every 30m"'));
  files.set(`${SKILLS}/standing/SKILL.md`, file('schedule: "0 9 * * *"', "Look twice."));
  const note = await after();
  assert.equal(modeOf(files.get(`${SKILLS}/price-watch/SKILL.md`)!), "observe", "the one the command created");
  assert.equal(modeOf(files.get(`${SKILLS}/standing/SKILL.md`)!), undefined, "not the one that was already running");
  assert.equal(note.match(/starts in `mode: observe`/g)?.length, 1, "and the command's result says so once");
  assert.equal(await (await shellSkillWrites(box, SKILLS, [])).call(undefined), "", "a command that wrote no skill is told nothing");
});

test("an agent's write does not make a routine urgent: the line it added is taken out and it is told; a line a person put there is kept (INV-2643)", async () => {
  const urgencyOf = (content: string) => { const read = skillFrom("price-watch", parseSkillFile(content)); assert.ok("skill" in read, JSON.stringify(read)); return read.skill.urgency; };
  const born = routineAsWritten(undefined, file("trigger: webhook\nurgency: urgent"));
  assert.equal(urgencyOf(born.content), undefined, "a new routine cannot arrive urgent by its author's word");
  assert.equal(modeOf(born.content), "observe", "and it still starts observed");
  assert.match(born.note ?? "", /took `urgency: urgent` out of the file.*a person sets it/s);
  assert.match(born.note ?? "", /starts in `mode: observe`/, "both things the host did are said");

  const standing = file("trigger: webhook\nmode: auto");
  const raised = routineAsWritten(standing, file("trigger: webhook\nmode: auto\nurgency: urgent"));
  assert.equal(urgencyOf(raised.content), undefined, "nor can a standing one be raised by a rewrite");
  assert.equal(modeOf(raised.content), "auto");

  const persons = file("trigger: webhook\nmode: auto\nurgency: urgent"), rewritten = file("trigger: webhook\nmode: auto\nurgency: urgent", "Look twice.");
  assert.deepEqual(routineAsWritten(persons, rewritten), { content: rewritten }, "one a person made urgent stays urgent when the agent rewrites the file");

  const kept = await skillFileAsWritten({ path: `${SKILLS}/price-watch/SKILL.md`, content: file("trigger: webhook\nmode: auto\nurgency: urgent"), skills: SKILLS }, async () => standing);
  assert.equal(urgencyOf(kept.content), undefined, "through the file tool as well, though the write names its own mode");
  assert.match(kept.note, /a person sets it/);
});
