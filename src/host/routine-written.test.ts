/**
 * What an agent's write of a routine file becomes (INV-2654): a new routine starts observed, by the
 * host's hand; a standing one keeps how it acts whatever the rewrite left out. And which writes make
 * a routine at all (INV-2689): that is where its count of runs starts.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { noteAsLoaded, routineAsWritten, shellSkillWrites, skillFileAsWritten, unindexedRoutine } from "./routine-written.ts";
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
  const own = { path: `${SKILLS}/price-watch/SKILL.md`, skills: SKILLS };
  const made = await skillFileAsWritten({ ...own, content }, none);
  assert.deepEqual([modeOf(made.content), made.born], ["observe", true], "a routine where there was no file: observed, and made");
  assert.deepEqual(await skillFileAsWritten({ path: "/home/box/work/notes/SKILL.md", content, skills: SKILLS }, none), { content, note: "", born: false }, "a file outside the skills directory is not a skill");
  assert.deepEqual(await skillFileAsWritten({ path: `${SKILLS}/price-watch/notes.md`, content, skills: SKILLS }, none), { content, note: "", born: false }, "nor is a helper beside one");
  const acting = file('schedule: "0 9 * * *"\nmode: auto\nmax_runs: 3');
  assert.deepEqual(await skillFileAsWritten({ ...own, content: acting }, none), { content: acting, note: "", born: true }, "one that says its mode is written as it is, and is made all the same");
  assert.equal((await skillFileAsWritten({ ...own, content: acting }, async () => content)).born, false, "written over a routine that is there, it is that routine still");
  assert.equal((await skillFileAsWritten({ ...own, content: acting }, async () => file("scope: global"))).born, true, "over a skill that had nothing to fire, it is a routine being made");
  assert.equal((await skillFileAsWritten({ ...own, content: file("scope: global") }, none)).born, false, "and a skill that is no routine makes none");
  const setup = await skillFileAsWritten({ path: `${SKILLS}/price-watch/SKILL.md`, content, skills: SKILLS, templateSetup: "tpl1" }, none);
  assert.equal(setup.born, true, "a template's routine is made by its setup turn like any other");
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
  const made: string[] = [];
  const saved: [string, boolean, boolean][] = [];
  const after = await shellSkillWrites(box, SKILLS, ["price-watch", "standing", "untouched"], slug => made.push(slug), (slug, content, born) => saved.push([slug, born, content === files.get(`${SKILLS}/${slug}/SKILL.md`)]));
  files.set(`${SKILLS}/price-watch/SKILL.md`, file('schedule: "@every 30m"'));
  files.set(`${SKILLS}/standing/SKILL.md`, file('schedule: "0 9 * * *"', "Look twice."));
  const note = await after();
  assert.equal(modeOf(files.get(`${SKILLS}/price-watch/SKILL.md`)!), "observe", "the one the command created");
  assert.equal(modeOf(files.get(`${SKILLS}/standing/SKILL.md`)!), undefined, "not the one that was already running");
  assert.equal(note.match(/starts in `mode: observe`/g)?.length, 1, "and the command's result says so once");
  assert.deepEqual(made, ["price-watch"], "the one it created is the only routine it made");
  assert.deepEqual(saved.map(([slug, born]) => [slug, born]), [["price-watch", true], ["standing", false]], "each file the command changed is passed on as its author's save, the untouched one is not (INV-3421)");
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

test("a routine written under .lumenbox/skills is refused unless the operator indexed that directory", () => {
  const routine = file('schedule: "0 9 * * *"'), misplaced = "/home/box/work/.lumenbox/skills/price-watch/SKILL.md";
  const refused = unindexedRoutine(misplaced, SKILLS, routine);
  assert.equal(refused?.isError, true);
  assert.match(refused?.text ?? "", /Write it to \/home\/box\/work\/skills\/price-watch\/SKILL\.md instead/);
  assert.equal(unindexedRoutine(misplaced, SKILLS, routine, () => ["/home/box/work/.lumenbox/skills/"]), undefined, "an edit in a configured root reaches the box");
  assert.equal(unindexedRoutine(".lumenbox/skills/price-watch/SKILL.md", SKILLS, routine, () => ["/home/box/work/.lumenbox/skills"]), undefined, "relative to the work directory too");
  assert.notEqual(unindexedRoutine(misplaced, SKILLS, routine, () => ["/home/box/work/.lumenbox/skill"]), undefined, "a root is a directory, not a prefix");
  assert.equal(unindexedRoutine(misplaced, SKILLS, file("scope: global")), undefined, "a plain skill is not a routine");
});

test("correcting an invalid report target registers a scheduled file exactly once", async () => {
  const { makesRoutine } = await import("./routine-written.ts");
  const invalid = "---\nschedule: '@daily'\ndeliver: missing\n---\nWrite a summary.";
  const valid = invalid.replace("missing", "main");
  assert.equal(makesRoutine(undefined, invalid), false);
  assert.equal(makesRoutine(invalid, valid), true);
  assert.equal(makesRoutine(valid, valid + " More."), false);
});

test("a file that will not load is said not to load, in the loader's own words, and is never said to have started (INV-3469)", async () => {
  const own = { path: `${SKILLS}/price-watch/SKILL.md`, skills: SKILLS }, none = async () => undefined;
  const unread = file("schedule: every weekdy at 7");
  const loaderSays = skillFrom("price-watch", parseSkillFile(unread));
  assert.ok("problem" in loaderSays, "the loader refuses a schedule it cannot read");
  const told = await skillFileAsWritten({ ...own, content: unread }, none);
  assert.ok(told.note.includes(loaderSays.problem), "the sentence is the one the skills page shows");
  assert.match(told.note, /does not load it as it stands.*no schedule or trigger in it fires/s);
  assert.doesNotMatch(told.note, /starts in `mode: observe`/, "a routine that fires nothing has not started");
  assert.match(told.content, /^mode: observe$/m, "the file is still written as a new routine's is: fixing the schedule is all it takes");

  const good = await skillFileAsWritten({ ...own, content: file('schedule: "0 9 * * *"') }, none);
  assert.match(good.note, /^\n\nThis routine starts in `mode: observe`/, "a schedule that reads is told what it was always told");
  assert.equal(noteAsLoaded("price-watch", file('schedule: "0 9 * * *"'), "as it was"), "as it was");
  assert.equal(noteAsLoaded("price-watch", file("scope: global"), undefined), undefined, "a skill that loads and has nothing to say is told nothing");

  const blank = "---\nname: Price watch\n---\nLook.\n";
  assert.match((await skillFileAsWritten({ ...own, content: blank }, none)).note, /does not load it as it stands: price-watch: no description/, "any reason the loader has, not only a schedule");
  const urgent = await skillFileAsWritten({ ...own, content: file("schedule: every weekdy at 7\nurgency: urgent") }, none);
  assert.match(urgent.note, /took `urgency: urgent` out of the file.*does not load it as it stands/s, "what the host did to the file is still said");
  assert.doesNotMatch(urgent.note, /starts in `mode: observe`/);
});

test("a shell command that leaves a routine file the loader refuses is told the same (INV-3469)", async () => {
  const path = `${SKILLS}/price-watch/SKILL.md`, files = new Map<string, string>();
  const box = { readFile: async (at: string) => { const content = files.get(at); if (content === undefined) throw new Error("no such file"); return { content }; },
    writeFile: async (at: string, content: string) => { files.set(at, content); } };
  const after = await shellSkillWrites(box, SKILLS, ["price-watch"]);
  files.set(path, file("schedule: every weekdy at 7"));
  const told = await after();
  assert.match(told, /does not load it as it stands: price-watch: .*a cron schedule has five/s);
  assert.doesNotMatch(told, /starts in `mode: observe`/);
});

test("a file that loads is told what the loader noted about it: the skills page's own lines, whether or not it is stamped (INV-3470)", async () => {
  const own = { path: `${SKILLS}/price-watch/SKILL.md`, skills: SKILLS }, none = async () => undefined;
  const vague = "---\nname: Price watch\ndescription: Checks prices.\nschedule: \"0 9 * * *\"\nmode: auto\nmax_runs: 3\n---\nDo it as discussed above.\n";
  const told = await skillFileAsWritten({ ...own, content: vague }, none);
  assert.match(told.note, /^\n\nThe host loads this file and notes \(advice, nothing is refused\):\n- price-watch: the description says what the skill does but not when/);
  assert.match(told.note, /- price-watch: it runs unattended but its body refers to earlier conversation/);
  assert.equal(told.content, vague, "advice changes nothing in the file");

  // One set of rules: the lines are the ones the loader gives the skills page for the same file once it is stamped.
  const stamped = vague.replace("mode: auto", "mode: auto\nauthored_by: agent:a1");
  const page = skillFrom("price-watch", parseSkillFile(stamped));
  assert.ok("skill" in page && page.note !== undefined);
  for (const line of page.note.split("\n")) assert.ok(told.note.includes(`- ${line}`), line);
  const once = (await skillFileAsWritten({ ...own, content: stamped }, none)).note;
  assert.equal(once.split("the description says what the skill does").length, 2, "a stamped file's hints are said once, not twice");

  const unknownTool = file('schedule: "0 9 * * *"\nmode: auto\nmax_runs: 3\nallowed-tools: read_file, NoSuchTool');
  assert.match((await skillFileAsWritten({ ...own, content: unknownTool }, none)).note, /- price-watch: allowed-tools names NoSuchTool, which is not a tool here/, "the loader's own notes too");

  const born = await skillFileAsWritten({ ...own, content: vague.replace("mode: auto\n", "") }, none);
  assert.match(born.note, /^\n\nThis routine starts in `mode: observe`.*\n\nThe host loads this file and notes/s, "after what the host did to the file");
  const clean = file('schedule: "0 9 * * *"\nmode: auto\nmax_runs: 3');
  assert.deepEqual(await skillFileAsWritten({ ...own, content: clean }, none), { content: clean, note: "", born: true }, "a file with nothing to note is told nothing more than before");
});
