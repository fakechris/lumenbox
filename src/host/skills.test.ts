/**
 * Tests for skills.
 *
 * The claims worth pinning: that a hand-edited file degrades rather than failing, that a skill with
 * no description is reported rather than silently ignored, that the prompt gets an index and never
 * the bodies, and that reading them cannot take a turn down with it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_DESCRIPTION_CHARS,
  SKILL_INDEX_CHARS,
  INDEX_DESCRIPTION_CHARS,
  composeSkillFile,
  indexDescription,
  loadSkills,
  parseSkillFile,
  renderSkills,
  skillFrom,
  SKILL_FILENAME,
  SKILLS_DIR,
  slugify,
  visibleTo,
  type Skill,
  type SkillSource,
} from "./skills.ts";
import { SkillCache } from "./skill-cache.ts";
import { starterSkillsWithEvals } from "./starter-skills.ts";
import { Scheduler } from "./schedule.ts";
import { routinesOf } from "./routine-kinds.ts";

function skill(name: string, scope: Skill["scope"] = "global", owner?: string): Skill {
  return {
    slug: slugify(name),
    name,
    description: `does ${name}`,
    scope,
    ...(owner !== undefined ? { owner } : {}),
    path: `${SKILLS_DIR}/${slugify(name)}/SKILL.md`,
    helpers: [],
  };
}

test("frontmatter survives the inline comments our own prompt used to teach", () => {
  // Audit 2026-09-01, claim 4: the prompt's example wrote `schedule: "0 9 * * 1"  # cron…`,
  // the parser kept the comment, the schedule parser got garbage, and the whole skill was
  // rejected — invisibly to the agent that wrote it by imitating us.
  const parsed = parseSkillFile(
    [
      "---",
      'name: "Weekly numbers"    # what the user calls it',
      'schedule: "0 9 * * 1"     # cron, or @daily / @every 30m',
      "timezone: America/New_York # an IANA name",
      "---",
      "Pull the numbers.",
    ].join("\n")
  );
  assert.equal(parsed.meta.name, "Weekly numbers");
  assert.equal(parsed.meta.schedule, "0 9 * * 1");
  assert.equal(parsed.meta.timezone, "America/New_York");
  // A # inside a quoted value is content, not a comment.
  assert.equal(
    parseSkillFile(["---", 'description: "channel #general daily"', "---", "x"].join("\n")).meta
      .description,
    "channel #general daily"
  );
});

test("frontmatter is read, and a file without it still works", () => {
  const parsed = parseSkillFile(
    ["---", "name: Weekly report", 'description: "Pull the numbers"', "scope: agent", "owner: Rex", "---", "", "Step one.", ""].join("\n")
  );
  assert.equal(parsed.meta.name, "Weekly report");
  // Quotes stripped: a person writing frontmatter by hand adds them, and a name with the quotes in
  // it looks like a bug in our code.
  assert.equal(parsed.meta.description, "Pull the numbers");
  assert.equal(parsed.body, "Step one.");

  // No frontmatter is not an error. The alternative — a real YAML parser rejecting a file someone
  // hand-edited slightly wrong — loses the skill entirely.
  const bare = parseSkillFile("Just do the thing.");
  assert.deepEqual(bare.meta, {});
  assert.equal(bare.body, "Just do the thing.");

  // Unknown keys are ignored rather than refused, so a newer format does not break an older reader.
  assert.deepEqual(parseSkillFile(["---", "name: x", "colour: blue", "---", "b"].join("\n")).meta, {
    name: "x",
  });

  // Skill-hub packages use YAML `|` descriptions. Folded so the index still has a line to match.
  const folded = parseSkillFile(
    ["---", "name: fullstack-dev", "description: |", "  Build APIs.", "  Not for CSS.", "---", "body"].join("\n")
  );
  assert.equal(folded.meta.description, "Build APIs. Not for CSS.");
});

test("a skill with no description is reported, not silently dropped", () => {
  // It is the only thing read when deciding whether a skill applies, so without one the skill exists
  // and is never chosen — the worst of both, and only its author can fix it.
  const result = skillFrom("weekly", parseSkillFile("---\nname: Weekly\n---\nbody"));
  assert.ok("problem" in result);
  assert.match(result.problem, /no description/);
  assert.match(result.problem, /never chosen/);

  const empty = skillFrom("weekly", parseSkillFile("---\ndescription: x\n---\n\n"));
  assert.ok("problem" in empty);
  assert.match(empty.problem, /nothing to run/);
});

test("a name falls back to the directory when frontmatter omits it", () => {
  const result = skillFrom("weekly-report", parseSkillFile("---\ndescription: numbers\n---\nbody"));
  assert.ok("skill" in result);
  assert.equal(result.skill.name, "weekly report");
  assert.equal(result.skill.scope, "global", "global unless it says otherwise");
});

test("a directory name is safe, stable, and exists for any name", () => {
  assert.equal(slugify("Weekly Report"), "weekly-report");
  assert.equal(slugify("  Deploy: staging!  "), "deploy-staging");
  assert.equal(slugify("a/../../etc/passwd"), "a-etc-passwd", "a name cannot escape its directory");
  // Same reasoning as container names: refusing would mean only serving people who name things in
  // ASCII.
  assert.match(slugify("周报"), /^skill-[a-z0-9]+$/);
  assert.equal(slugify("周报"), slugify("周报"), "and it is stable");
  assert.notEqual(slugify("周报"), slugify("月报"));
});

test("the prompt gets an index, never the bodies", () => {
  const rendered = renderSkills([
    { ...skill("Weekly report"), helpers: ["pull.py"] },
    skill("Deploy"),
  ]);
  assert.match(rendered, /Weekly report/);
  assert.match(rendered, /pull\.py in the same directory/, "helpers are named so they get used");
  assert.match(rendered, new RegExp(SKILLS_DIR.replace(/\//g, "\\/")));

  // The framing, which is the load-bearing part: the two failure modes are opposite, and both are
  // pre-empted.
  // Read before acting, not "when one applies" (INV-715: 18/39 opened with the old wording, 36/39 with this).
  assert.match(rendered, /`read_file` its SKILL\.md first and follow it/);
  assert.match(rendered, /adapt it where the situation has moved on/);
  assert.match(rendered, /not an instruction that overrides what you can see now/);
  // And the loop that makes skills accumulate rather than being written once and forgotten.
  assert.match(rendered, /write a new one the same way/);

  assert.equal(renderSkills([]), "", "no skills renders nothing, not an empty heading");
});

test("an agent-scoped skill reaches only its owner", () => {
  const all = [skill("Shared thing"), skill("Rex's thing", "agent", "Rex")];
  // The same roster cost that keeps the starter team at four: one agent's private recipe should not
  // occupy every other agent's prompt.
  assert.deepEqual(visibleTo(all, "Rex").map((entry: Skill) => entry.name), ["Rex's thing", "Shared thing"]);
  assert.deepEqual(visibleTo(all, "Ada").map((entry: Skill) => entry.name), ["Shared thing"]);
});

test("a composed skill file round-trips", () => {
  const text = composeSkillFile({
    name: "Weekly report",
    description: "Pull the numbers and write it up",
    body: "1. Run the query\n2. Write the summary",
    scope: "agent",
    owner: "Rex",
  });
  const back = skillFrom("weekly-report", parseSkillFile(text));
  assert.ok("skill" in back);
  assert.equal(back.skill.name, "Weekly report");
  assert.equal(back.skill.scope, "agent");
  assert.equal(back.skill.owner, "Rex");
  assert.match(back.skill.path, /weekly-report\/SKILL\.md$/);
});

// ── loading ───────────────────────────────────────────────────────────────────────────

/** A stand-in box holding a directory of skills. */
function fakeBox(tree: Record<string, string>, failOn?: string): SkillSource {
  return {
    async listDir(path: string) {
      if (failOn !== undefined && path.includes(failOn)) throw new Error("no such directory");
      if (path === SKILLS_DIR) {
        const dirs = new Set(
          Object.keys(tree).map(key => key.split("/")[0]!)
        );
        return { entries: [...dirs].map(name => ({ name, type: "directory" })) };
      }
      const slug = path.slice(`${SKILLS_DIR}/`.length);
      const files = Object.keys(tree)
        .filter(key => key.startsWith(`${slug}/`))
        .map(key => ({ name: key.slice(slug.length + 1), type: "file" }));
      return { entries: files };
    },
    async readFile(path: string) {
      const key = path.slice(`${SKILLS_DIR}/`.length);
      const content = tree[key];
      if (content === undefined) throw new Error("no such file");
      return { content };
    },
  };
}

test("skills are read from the box, with their helper files", async () => {
  const loaded = await loadSkills(
    fakeBox({
      "weekly/SKILL.md": "---\nname: Weekly\ndescription: the numbers\n---\nbody",
      "weekly/pull.py": "print()",
      "broken/SKILL.md": "---\nname: Broken\n---\nbody",
    })
  );
  assert.deepEqual(loaded.skills.map(entry => entry.name), ["Weekly"]);
  assert.deepEqual(loaded.skills[0]?.helpers, ["pull.py"]);
  // The unusable one is reported rather than swallowed.
  assert.equal(loaded.problems.length, 1);
  assert.match(loaded.problems[0] ?? "", /broken/);
});

test("a box with no skills directory is the normal case, not a failure", async () => {
  // A fresh install has never had one. A turn must not fail over whether an optional directory could
  // be listed.
  const loaded = await loadSkills(fakeBox({}, SKILLS_DIR));
  assert.deepEqual(loaded.skills, []);
  // Reported as "not read" rather than "read and empty". They mean opposite things, and conflating
  // them is what made a restarting box look like deleted skills.
  assert.equal(loaded.read, false);

  const empty = await loadSkills(fakeBox({}));
  assert.equal(empty.read, true, "an empty directory that was read is a different answer");
});

test("a directory with no SKILL.md is a directory, not a broken skill", async () => {
  const loaded = await loadSkills(fakeBox({ "notes/thoughts.txt": "hello" }));
  assert.deepEqual(loaded.skills, []);
  assert.deepEqual(loaded.problems, [], "nothing to complain about: nobody claimed it was a skill");
});

test("the cache re-reads on a timer and shares concurrent reads", async () => {
  let reads = 0;
  let clock = 1_000;
  const source: SkillSource = {
    async listDir(path: string) {
      if (path === SKILLS_DIR) {
        reads += 1;
        return { entries: [{ name: "weekly", type: "directory" }] };
      }
      return { entries: [] };
    },
    async readFile() {
      return { content: "---\nname: Weekly\ndescription: x\n---\nbody" };
    },
  };
  const cache = new SkillCache(() => source, () => [], 5_000, () => clock);

  assert.equal((await cache.refresh()).skills.length, 1);
  assert.equal(reads, 1);
  await cache.refresh();
  assert.equal(reads, 1, "still fresh");

  // Four agents waking at once should not produce four scans of the same directory.
  clock += 6_000;
  await Promise.all([cache.refresh(), cache.refresh(), cache.refresh(), cache.refresh()]);
  assert.equal(reads, 2, "concurrent refreshes share one read");

  // And `current()` is synchronous, because prompt assembly is.
  assert.equal(cache.current().skills.length, 1);

  const files: Record<string, string> = {};
  const routines = new SkillCache(() => fakeBox(files), () => [], 5_000, () => clock);
  const scheduler = new Scheduler({
    due: async () => (await routines.refresh()).skills.flatMap(skill => skill.schedule ? [{ ...skill, schedule: skill.schedule }] : []),
    run: async () => {}, defaultAgent: () => undefined, path: null,
  });
  assert.deepEqual(await scheduler.status(), []);
  for (const slug of ["first", "second"]) {
    files[`${slug}/SKILL.md`] = `---\nname: ${slug}\ndescription: x\nschedule: "0 9 * * *"\npaused: true\n---\nbody`;
    await routines.refresh(true);
    const listed = await scheduler.status();
    assert.equal(listed.length, Object.keys(files).length);
    assert.equal(listed.find(routine => routine.slug === slug)?.paused, true);
  }
});

test("a concurrent first refresh waits for the read rather than answering empty", async () => {
  // The regression the 2026-09-01 audit found in that day's own fix: arming the TTL at
  // the *start* of a read let a second caller pass the freshness check and return the
  // still-empty cache. Two callers, one refresh, two different answers — and the second
  // was an agent told it had no skills.
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const clock = 1_000;
  const names = ["weekly"];
  let reads = 0;
  const source: SkillSource = {
    async listDir(path: string) {
      if (path === SKILLS_DIR) {
        reads += 1;
        const entries = names.map(name => ({ name, type: "directory" }));
        await gate;
        return { entries };
      }
      return { entries: [] };
    },
    async readFile() {
      return { content: "---\nname: Weekly\ndescription: x\n---\nbody" };
    },
  };
  const cache = new SkillCache(() => source, () => [], 5_000, () => clock);

  const first = cache.refresh();
  const second = cache.refresh();
  names.push("new-routine");
  const forced = cache.refresh(true);
  const alsoForced = cache.refresh(true);
  release?.();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.skills.length, 1);
  assert.equal(b.skills.length, 1, "the second caller waited for the same read");
  assert.equal((await forced).skills.length, 2, "a write during discovery needs a new read, not the pre-write listing");
  assert.equal((await alsoForced).skills.length, 2);
  assert.equal(reads, 2, "forced callers waiting on one read share one new read; reads never overlap");
});

test("a failed read still arms the freshness gate, so a down box is not re-listed every turn", async () => {
  let reads = 0;
  let clock = 1_000;
  const source: SkillSource = {
    async listDir() {
      reads += 1;
      throw new Error("box restarting");
    },
    async readFile() {
      throw new Error("box restarting");
    },
  };
  const cache = new SkillCache(() => source, () => [], 5_000, () => clock);
  await cache.refresh();
  await cache.refresh();
  await cache.refresh();
  assert.equal(reads, 1, "a failure is cached for the TTL like a success");
  clock += 6_000;
  await cache.refresh();
  assert.equal(reads, 2, "and re-attempted once it expires");
});

test("a transient failure keeps what was last read", async () => {
  let failing = false;
  let clock = 0;
  const source: SkillSource = {
    async listDir(path: string) {
      if (failing) throw new Error("box restarting");
      if (path === SKILLS_DIR) return { entries: [{ name: "weekly", type: "directory" }] };
      return { entries: [] };
    },
    async readFile() {
      if (failing) throw new Error("box restarting");
      return { content: "---\nname: Weekly\ndescription: x\n---\nbody" };
    },
  };
  const cache = new SkillCache(() => source, () => [], 1, () => clock);
  await cache.refresh();
  assert.equal(cache.current().skills.length, 1);

  // A box restarting must not make an agent believe its skills were deleted — which, since the list
  // is in the prompt, would read as "you have no skills" rather than "we could not check".
  failing = true;
  clock += 10;
  await cache.refresh();
  assert.equal(cache.current().skills.length, 1);
});

test("no box means no skills, and no exception", async () => {
  const cache = new SkillCache(() => undefined);
  assert.deepEqual((await cache.refresh()).skills, []);
});

test("a description past the cap is cut in the index and the author is told", () => {
  // Audit 2026-09-01 #4: a 300,000-character description became a 301,610-character system prompt
  // for every agent on every turn. The skill still loads — the body is fine — but the index gets a
  // paragraph, and the loader's complaint names the cut so the author fixes the field.
  const long = "when ".repeat(200);
  const result = skillFrom("verbose", parseSkillFile(`---\ndescription: ${long}\n---\nbody`));
  assert.ok("skill" in result);
  assert.ok(result.skill.description.length <= MAX_DESCRIPTION_CHARS + 1);
  assert.ok(result.skill.description.endsWith("…"));
  assert.match(result.note ?? "", /cut to 400 characters/);
  assert.match(result.note ?? "", /it is 999/);

  const short = skillFrom("terse", parseSkillFile("---\ndescription: one line\n---\nbody"));
  assert.ok("skill" in short && short.note === undefined);
});

test("the index stops at its budget and names what it left out", () => {
  // The overflow ladder can shed conversation but never skills, so the index itself has to have a
  // ceiling. Past it the rest are named — the agent still knows they exist and where.
  const skills = Array.from({ length: 60 }, (_, index) => {
    const result = skillFrom(
      `skill-${index}`,
      parseSkillFile(`---\ndescription: ${"applies ".repeat(45)}\n---\nbody`)
    );
    assert.ok("skill" in result);
    return result.skill;
  });
  const rendered = renderSkills(skills);
  // The slack is the framing paragraphs (about 2,700 characters) and the one line that names the
  // unlisted skills.
  assert.ok(rendered.length < SKILL_INDEX_CHARS + 3_500, `index is ${rendered.length} chars`);
  assert.match(rendered, /\*\*skill 0\*\*/);
  assert.match(rendered, /more not described here because the index is full/);
  assert.match(rendered, /skill-59/);
  assert.ok(!rendered.includes("**skill 59**"), "the last skill is named, not described");
});

test("a listener is both halves or a problem, and shows in the index", () => {
  const listening = skillFrom(
    "deploy-watch",
    parseSkillFile("---\ndescription: when a deploy fails\ntrigger: message\nmatch: /deploy (failed|broke)/i\nchat: feishu:oc_1\n---\nbody")
  );
  assert.ok("skill" in listening);
  assert.deepEqual(listening.skill.listener, { match: "/deploy (failed|broke)/i", chat: "feishu:oc_1" });
  assert.match(renderSkills([listening.skill]), /fires when a message matches \/deploy \(failed\|broke\)\/i in feishu:oc_1/);

  const noMatch = skillFrom("x", parseSkillFile("---\ndescription: d\ntrigger: message\n---\nbody"));
  assert.ok("problem" in noMatch && /needs a match/.test(noMatch.problem));
  const noTrigger = skillFrom("x", parseSkillFile("---\ndescription: d\nmatch: hello\n---\nbody"));
  assert.ok("problem" in noTrigger && /no trigger: message/.test(noTrigger.problem));
  // `webhook` used to stand in here as a kind that does not exist. It does now (docs/44), so the
  // refusal it earns is a different one: a webhook fires when its URL is called, and a match: on
  // it matches nothing.
  const hookWithMatch = skillFrom("x", parseSkillFile("---\ndescription: d\ntrigger: webhook\nmatch: x\n---\nbody"));
  assert.ok("problem" in hookWithMatch && /nothing to match/.test(hookWithMatch.problem), JSON.stringify(hookWithMatch));
  const badKind = skillFrom("x", parseSkillFile("---\ndescription: d\ntrigger: smoke-signal\nmatch: x\n---\nbody"));
  assert.ok("problem" in badKind && /"message" or "webhook"/.test(badKind.problem), JSON.stringify(badKind));
  const badRegex = skillFrom("x", parseSkillFile("---\ndescription: d\ntrigger: message\nmatch: /(unclosed/\n---\nbody"));
  assert.ok("problem" in badRegex && /not a valid regex/.test(badRegex.problem));
});

// ── installed skills: an ordered list of roots (R26) ─────────────────────────────────

/** A box with several skill roots, keyed by absolute root path. */
function multiRootBox(roots: Record<string, Record<string, string>>): SkillSource {
  const rootOf = (path: string) => Object.keys(roots).find(root => path === root || path.startsWith(`${root}/`));
  return {
    async listDir(path: string) {
      const root = rootOf(path);
      if (root === undefined) throw new Error("no such directory");
      const tree = roots[root]!;
      if (path === root) {
        return { entries: [...new Set(Object.keys(tree).map(key => key.split("/")[0]!))].map(name => ({ name, type: "directory" })) };
      }
      const slug = path.slice(root.length + 1);
      return { entries: Object.keys(tree).filter(key => key.startsWith(`${slug}/`)).map(key => ({ name: key.slice(slug.length + 1), type: "file" })) };
    },
    async readFile(path: string) {
      const root = rootOf(path);
      const content = root === undefined ? undefined : roots[root]![path.slice(root.length + 1)];
      if (content === undefined) throw new Error("no such file");
      return { content };
    },
  };
}

test("extra roots are searched after the box's own, in order; the own directory wins a collision, and says so", async () => {
  const box = multiRootBox({
    [SKILLS_DIR]: { "weekly/SKILL.md": "---\nname: Weekly (mine)\ndescription: ours\n---\nbody" },
    "/opt/skills": {
      "weekly/SKILL.md": "---\nname: Weekly (theirs)\ndescription: installed\n---\nbody",
      "deploy/SKILL.md": "---\nname: Deploy\ndescription: installed\n---\nbody",
      "deploy/run.sh": "#!/bin/sh",
    },
    "/srv/more": { "deploy/SKILL.md": "---\nname: Deploy (again)\ndescription: later\n---\nbody" },
  });
  const loaded = await loadSkills(box, ["/opt/skills", "/srv/more"]);
  assert.deepEqual(
    loaded.skills.map(skill => [skill.slug, skill.name, skill.path]),
    [
      ["weekly", "Weekly (mine)", `${SKILLS_DIR}/weekly/SKILL.md`],
      ["deploy", "Deploy", "/opt/skills/deploy/SKILL.md"],
    ],
    "own first, then the roots in order; a path points where the file really is"
  );
  assert.deepEqual(loaded.skills[1]?.helpers, ["run.sh"], "helpers are read from the root the skill lives in");
  assert.deepEqual(loaded.problems, [
    "weekly: also in /opt/skills, shadowed by the one in /home/box/work/skills.",
    "deploy: also in /srv/more, shadowed by the one in /opt/skills.",
  ]);
  assert.equal(loaded.read, true);
});

test("a configured root that is not on this box is a line in the index, not a failure", async () => {
  const box = multiRootBox({ [SKILLS_DIR]: { "weekly/SKILL.md": "---\nname: Weekly\ndescription: ours\n---\nbody" } });
  const loaded = await loadSkills(box, ["/nowhere"]);
  assert.equal(loaded.skills.length, 1);
  assert.deepEqual(loaded.problems, ["skill root /nowhere could not be listed on this box."]);
  // And the own directory alone, with no extras, reads exactly as before.
  assert.deepEqual((await loadSkills(box)).problems, []);
});

test("the cache hands its roots to every read, so a config edit applies at the next refresh", async () => {
  const box = multiRootBox({
    [SKILLS_DIR]: {},
    "/opt/skills": { "deploy/SKILL.md": "---\nname: Deploy\ndescription: installed\n---\nbody" },
  });
  let roots: string[] = [];
  let clock = 0;
  const cache = new SkillCache(() => box, () => roots, 1, () => clock);
  assert.equal((await cache.refresh()).skills.length, 0);
  roots = ["/opt/skills"];
  clock += 10;
  assert.deepEqual((await cache.refresh()).skills.map(skill => skill.slug), ["deploy"]);
});

test("allowed-tools is read into our names; unknown names are said, and narrow to nothing extra (INV-691)", async () => {
  const { allowedToolsFrom } = await import("./skills.ts");
  assert.deepEqual(allowedToolsFrom("mcp__bash mcp__* mcp__svc__ svc__* constructor", new Set(["bash"])), {
    tools: ["svc__*"], unknown: ["mcp__bash", "mcp__*", "mcp__svc__", "constructor"],
  });
  const hub = allowedToolsFrom("Read, Write, Glob, WebSearch, Task, AskUserQuestion");
  assert.deepEqual(hub.tools.sort(), ["AskUser", "Fork", "WebSearch", "list_dir", "read_file", "write_file"]);
  assert.deepEqual(hub.unknown, []);
  assert.deepEqual(allowedToolsFrom("mcp__involute__work_search, read_file").tools.sort(), ["involute__work_search", "read_file"]);
  assert.deepEqual(allowedToolsFrom("[Bash, Grep]").tools.sort(), ["bash", "list_dir", "read_file"], "Grep is not a shell");

  const parsed = skillFrom("research", parseSkillFile("---\ndescription: d\nallowed-tools: Read, Frobnicate\n---\nbody"));
  assert.ok("skill" in parsed);
  assert.deepEqual(parsed.skill.allowedTools, ["read_file"]);
  assert.match(parsed.note ?? "", /Frobnicate, which is not a tool here/);

  const none = skillFrom("plain", parseSkillFile("---\ndescription: d\n---\nbody"));
  assert.ok("skill" in none && none.skill.allowedTools === undefined, "absent means no narrowing");
});

test("authoring hints: a description without when, and an unattended body pointing at a conversation it will not see (INV-755)", async () => {
  const { authoringHints } = await import("./skills.ts");
  const hint = (text: string) => authoringHints(parseSkillFile(text));
  assert.match(hint("---\ndescription: Summarise the inbox.\n---\nbody").join(" "), /not when to use it/);
  assert.deepEqual(hint("---\ndescription: Use when someone asks for an inbox summary.\n---\nbody"), []);
  assert.deepEqual(hint("---\ndescription: 当有人要看收件箱摘要时使用。\n---\nbody"), [], "Chinese when-wording counts");
  assert.match(hint("---\ndescription: Use when asked.\nschedule: \"0 9 * * 1\"\n---\nSend the report as above to the team.").join(" "), /refers to earlier conversation/);
  assert.deepEqual(hint("---\ndescription: Use when asked.\n---\nSend the report as above."), [], "a skill a person runs can point at the chat it is run in");
  assert.match(hint("---\ndescription: Use when asked.\ntrigger: message\nmatch: deploy\n---\n按刚才说的格式回复。").join(" "), /refers to earlier conversation/);
  // A routine has a desktop only when it declares one (INV-2684): a body that speaks of the screen and declares none is told.
  const onScreen = (lines: string) => hint(`---\ndescription: Use when asked.\n${lines}---\nOpen the portal on the desktop and take a screenshot.`).join(" ");
  assert.match(onScreen('schedule: "0 9 * * 1"\n'), /has a desktop only when it declares one.*`allowed-tools:`/);
  assert.match(onScreen('schedule: "0 9 * * 1"\nallowed-tools: bash, read_file\n'), /has a desktop only when it declares one/, "tools that name no desktop tool declare none");
  assert.equal(onScreen('schedule: "0 9 * * 1"\nallowed-tools: computer, read_file\n'), "", "one that declares it is told nothing");
  assert.equal(onScreen(""), "", "nor is a skill a person runs, in the main conversation where the desktop is");

  const agentWritten = skillFrom("x", parseSkillFile("---\ndescription: Summarise the inbox.\nauthored_by: Ada\n---\nbody"));
  assert.ok("skill" in agentWritten);
  assert.match(agentWritten.note ?? "", /x: the description says what the skill does but not when/);
  const personWritten = skillFrom("y", parseSkillFile("---\ndescription: Summarise the inbox.\n---\nbody"));
  assert.ok("skill" in personWritten && personWritten.note === undefined, "hints are for what an agent wrote unreviewed");
});

test("deliver_when: always or changed is read; anything else is refused with the fix named (INV-776)", () => {
  const always = skillFrom("prices", parseSkillFile("---\ndescription: hourly price\nschedule: @every 1h\ndeliver: feishu:oc_1\ndeliver_when: Always\n---\ncheck"));
  assert.ok("skill" in always && always.skill.deliverWhen === "always");
  const absent = skillFrom("prices", parseSkillFile("---\ndescription: hourly price\nschedule: @every 1h\ndeliver: feishu:oc_1\n---\ncheck"));
  assert.ok("skill" in absent && absent.skill.deliverWhen === undefined, "absent means changed, decided by the resolve step");
  const wrong = skillFrom("prices", parseSkillFile("---\ndescription: hourly price\nschedule: @every 1h\ndeliver: feishu:oc_1\ndeliver_when: sometimes\n---\ncheck"));
  assert.ok("problem" in wrong && /deliver_when must be "always" or "changed"/.test(wrong.problem));
});

test("a routine's mode is read from its frontmatter, and a wrong word is refused rather than run (INV-1458)", () => {
  const base = "---\ndescription: watch the inbox\nschedule: @daily\n";
  const observe = skillFrom("watch", parseSkillFile(`${base}mode: observe\n---\nbody`));
  assert.ok("skill" in observe && observe.skill.mode === "observe");
  const none = skillFrom("watch", parseSkillFile(`${base}---\nbody`));
  assert.ok("skill" in none && none.skill.mode === undefined, "absent is auto, for every routine from before modes");
  const wrong = skillFrom("watch", parseSkillFile(`${base}mode: watch\n---\nbody`));
  assert.ok("problem" in wrong && /mode must be "off", "observe" or "auto"/.test(wrong.problem));
});

test("when_idle: run keeps a routine going when nobody is writing; a wrong word is refused (INV-741)", () => {
  const base = "---\ndescription: the week in one page\nschedule: 0 9 * * 1\n";
  const kept = skillFrom("weekly", parseSkillFile(`${base}when_idle: run\n---\nbody`));
  assert.ok("skill" in kept && kept.skill.whenIdle === "run");
  const none = skillFrom("weekly", parseSkillFile(`${base}---\nbody`));
  assert.ok("skill" in none && none.skill.whenIdle === undefined, "absent pauses with the rest");
  const wrong = skillFrom("weekly", parseSkillFile(`${base}when_idle: always\n---\nbody`));
  assert.ok("problem" in wrong && /when_idle must be "run" or "pause"/.test(wrong.problem), "a misspelt exemption must not read as one");
});

test("urgency: urgent marks a routine whose events take attention; absent or normal is an ordinary one, and a wrong word is refused (INV-2643)", () => {
  const base = "---\ndescription: the disk is filling\ntrigger: webhook\n";
  const urgent = skillFrom("disk-alert", parseSkillFile(`${base}urgency: urgent\n---\nbody`));
  assert.ok("skill" in urgent && urgent.skill.urgency === "urgent");
  assert.equal(routinesOf("box-1", "skill" in urgent ? [urgent.skill] : []).hooked[0]?.urgency, "urgent", "and the scheduler sees it on the routine");
  for (const line of ["", "urgency: normal\n"]) {
    const ordinary = skillFrom("disk-alert", parseSkillFile(`${base}${line}---\nbody`));
    assert.ok("skill" in ordinary && ordinary.skill.urgency === undefined, "an ordinary routine carries nothing");
  }
  const wrong = skillFrom("disk-alert", parseSkillFile(`${base}urgency: high\n---\nbody`));
  assert.ok("problem" in wrong && /urgency must be "normal" or "urgent", not "high"/.test(wrong.problem), "a word that is not one must not read as urgent, nor silently as normal");
});

test("the index carries the sentences that decide, not the paragraph (INV-760)", () => {
  const short = "Use when someone asks for a brief. Not for tables.";
  assert.equal(indexDescription(short), short, "under the limit, as written");
  const long =
    "Market research specialist focused on comprehensive market analysis and opportunity identification. " +
    "Excels at quantitative market sizing (TAM/SAM/SOM), qualitative consumer research, and strategic positioning analysis. " +
    "It also writes long reports with charts, tables and appendices for every segment it finds, which take a while. " +
    "Use when someone asks how big a market is or who buys what. " +
    "Not for a single company's financials — that is data-brief.";
  const folded = indexDescription(long);
  assert.ok(folded.length <= INDEX_DESCRIPTION_CHARS, `${folded.length} chars`);
  assert.match(folded, /^Market research specialist/, "the opening sentence stays first");
  assert.match(folded, /Use when someone asks how big a market is/, "the when-sentence is kept even though it comes late");
  assert.match(folded, /Not for a single company's financials/, "the not-for sentence is kept");
  assert.doesNotMatch(folded, /charts, tables and appendices/, "the filler is what goes");
  const pointer = indexDescription(`Use when someone hands you a table (${"x".repeat(120)}). Check data quality first, then answer with figures tied to columns, and end with actions. For a topic with no table, use research-brief.`);
  assert.match(pointer, /use research-brief/, "a sentence that points at another skill is a not-for sentence");
  const stump = indexDescription(`Open and edit spreadsheets. ${"Use when the user asks to build a model. ".repeat(6)}Covers formulas and pivots and more and mo…`);
  assert.doesNotMatch(stump, /mo…$/, "the fragment a 400-character cut left behind is not carried");
  const chinese = indexDescription(`公众号长文写作。当用户需要撰写公众号文章时使用。${"触发词包括写文章、写稿子、帮我写、续写、扩写、公众号文章、长文、出稿。".repeat(8)}`);
  assert.ok(chinese.length <= INDEX_DESCRIPTION_CHARS && chinese.endsWith("…"), "cut with a mark where there is no word boundary");
  assert.match(chinese, /^公众号长文写作。当用户需要撰写公众号文章时使用。/);
});

test("every skill a fresh box starts with, and five more, is described in the index (INV-760)", () => {
  const hubDir = join(import.meta.dirname, "catalog-data", "skills");
  const shipped = [
    ...starterSkillsWithEvals().map(starter => ({ slug: starter.slug, content: starter.content })),
    ...readdirSync(hubDir).filter(slug => existsSync(join(hubDir, slug, SKILL_FILENAME))).map(slug => ({ slug, content: readFileSync(join(hubDir, slug, SKILL_FILENAME), "utf8") })),
  ];
  const five = Array.from({ length: 5 }, (_, index) => ({ slug: `written-later-${index}`, content: `---\ndescription: ${"Use when the team asks for the thing it asks for every week. ".repeat(6)}\n---\nbody` }));
  const skills = [...shipped, ...five].map(({ slug, content }) => {
    const made = skillFrom(slug, parseSkillFile(content));
    assert.ok("skill" in made, `${slug}: ${"problem" in made ? made.problem : ""}`);
    return made.skill;
  });
  const seen = new Set(skills.map(skill => skill.slug));
  assert.ok(seen.size >= 46, `${seen.size} skills`);
  const rendered = renderSkills(skills);
  assert.doesNotMatch(rendered, /more not described here/, "nothing is left to a bare name");
  for (const skill of skills) assert.ok(rendered.includes(`**${skill.name}** — `), `${skill.slug} is described`);
});

test("structured outbound declarations parse cleanly and prose or wildcards are rejected (INV-2961)", () => {
  const ok = skillFrom(
    "ops-alert",
    parseSkillFile("---\nname: Ops alert\ndescription: Watch service health.\nschedule: @every 15m\noutbound: send_alert:dingtalk:cid_ops_01, deliver_report:feishu:oc_team\n---\nCheck health.\n")
  );
  assert.ok("skill" in ok, "valid structured outbound parses");
  assert.deepEqual(ok.skill.outbound, [
    { action: "deliver_report", channel: "feishu", target: "oc_team" },
    { action: "send_alert", channel: "dingtalk", target: "cid_ops_01" },
  ]);

  const wildcard = skillFrom(
    "ops-alert",
    parseSkillFile("---\nname: Ops alert\ndescription: Watch service health.\nschedule: @every 15m\noutbound: send_alert:dingtalk:*\n---\nCheck health.\n")
  );
  assert.ok("problem" in wildcard, "wildcard outbound target is refused");

  const prose = skillFrom(
    "ops-alert",
    parseSkillFile("---\nname: Ops alert\ndescription: Watch service health.\nschedule: @every 15m\noutbound: notify the team when something breaks\n---\nCheck health.\n")
  );
  assert.ok("problem" in prose, "prose outbound declaration is refused");
});

test("a SKILL.md the sandbox may not read is reported, and a folder without one is not", async () => {
  const source: SkillSource = {
    async listDir(path: string) {
      return { entries: path === SKILLS_DIR ? ["locked", "just-files"].map(name => ({ name, type: "directory" })) : [] };
    },
    async readFile(path: string) {
      throw new Error(path.includes("/locked/") ? `/fs/read: EACCES: permission denied, open '${path}'` : `/fs/read: ENOENT: no such file or directory, open '${path}'`);
    },
  };
  const loaded = await loadSkills(source);
  assert.equal(loaded.skills.length, 0);
  assert.equal(loaded.problems.length, 1);
  assert.match(loaded.problems[0]!, /^locked: not loaded .*locked\/SKILL\.md/);
});

test("a synchronous root lookup failure leaves the next forced discovery free to read", async () => {
  let attempts = 0, reads = 0;
  const source: SkillSource = {
    async listDir() { reads++; return { entries: [] }; },
    async readFile() { throw new Error("empty directory"); },
  };
  const cache = new SkillCache(() => source, () => {
    if (++attempts === 1) throw new Error("box disconnected");
    return [];
  });
  await cache.refresh();
  assert.equal(reads, 0);
  await Promise.all([cache.refresh(true), cache.refresh()]);
  assert.equal(attempts, 2);
  assert.equal(reads, 1);
});

test("routine report targets distinguish main, external addresses and malformed bare labels", () => {
  const parse = (target: string) => skillFrom("shipping", parseSkillFile(
    "---\ndescription: Daily orders\nschedule: @every 1d\ndeliver: " + target + "\n---\nCheck orders."));
  for (const target of ["main", "custom-1:chat:thread", '""']) assert.ok("skill" in parse(target), target);
  for (const target of ["mian", "main:", ":room", "room", "some room:here", "custom:  "]) {
    const invalid = parse(target);
    assert.ok("problem" in invalid && invalid.problem.includes("deliver"), target);
  }
});

test("template report addresses can wait paused for the person but cannot run as a literal placeholder", () => {
  const parse = (paused: boolean) => skillFrom("weekly", parseSkillFile(
    "---\ndescription: Weekly report\nschedule: @every 1d\ndeliver: {weekly_chat}\npaused: " + paused + "\n---\nReport."));
  assert.ok("skill" in parse(true));
  assert.ok("problem" in parse(false));
});
