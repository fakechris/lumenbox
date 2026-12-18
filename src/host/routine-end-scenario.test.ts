import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A routine's end and a new routine's first mode, on the real stack with a scripted model (docs/43):
 * the agent's own write_file and edit_file calls, the real parse of what landed in the box, the
 * real scheduler over a ledger on disk, and real turns for every run.
 */

import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { conversationIdle } from "../agents/conversation-idle.ts";
import { runEpisode, type Script, type ScriptedReply } from "./scenario.ts";
import { routinesOf } from "./routine-kinds.ts";
import { Scheduler } from "./schedule.ts";
import { parseSkillFile, skillFrom } from "./skills.ts";
import { SkillProvenance } from "./skill-provenance.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

// ── 2026-12-03, two rules of routines that only a sentence held (INV-2654) ───────────────────
//
// The prompt told an agent to write `mode: observe` on a routine it created and to delete a routine whose reason was
// over; the code ran a routine with no mode at once, and for ever. An agent that left the line out had a new routine
// acting unwatched, and one set up "for the next ten days" was still costing its run a month on.

const SKILLS = "/home/box/work/skills";
const MORNING = `---\nname: Morning brief\ndescription: Use when the morning brief is due.\nschedule: "0 9 * * *"\ntimezone: UTC\n---\nRead the calendar and say what is on today.\n`;
const NIGHTLY = `---\nname: Nightly inbox\ndescription: Use when the nightly inbox check is due.\nschedule: "0 22 * * *"\ntimezone: UTC\nuntil: 2026-12-16\nmode: auto\nauthored_by: Nova\nbecause: asked for every night until the 16th\n---\nCheck the inbox and say what is new.\n`;
const PRICES = `---\nname: Price watch\ndescription: Use when prices are to be checked.\nschedule: "0 21 * * *"\ntimezone: UTC\nauthored_by: Nova\nbecause: they mentioned prices twice\n---\nLook at the price page and say what moved.\n`;

test("confirmed organisation Skill schedule registers separately and stays paused without delivery", async () => {
  const path = `${SKILLS}/weekly-notes-local/SKILL.md`, home = tempDir("skill-paused-");
  const misplaced = "/home/box/work/.lumenbox/skills/weekly-notes-local/SKILL.md";
  const confirmed = "I confirm Monday at 09:00 Asia/Shanghai. Leave the routine paused.";
  const content = '---\ndescription: Run weekly notes\nschedule: "0 9 * * 1"\ntimezone: Asia/Shanghai\nagent: Nova\nmode: auto\npaused: true\n---\nUse the organisation weekly-notes Skill.';
  const provenance = new SkillProvenance(null);
  const receipts: string[] = [];
  const result = await runEpisode({
    team: [{ name: "Nova" }], says: [],
    skillProvenance: provenance,
    onEvent: event => { if (event.type === "told") receipts.push(event.text); },
    script: ({ messages }): ScriptedReply => {
      const latest = JSON.stringify(messages.at(-1)?.content);
      if (latest.includes(confirmed)) return { call: "write_file", input: { path: misplaced, content } };
      if (latest.includes("Retry in the indexed directory")) return { call: "write_file", input: { path, content } };
      return { say: "No automatic delivery configured." };
    },
    drive: async ({ say, files, frontId }) => {
      const due = async () => {
        const file = files.get(path);
        if (file === undefined) return [];
        const made = skillFrom("weekly-notes-local", parseSkillFile(file));
        assert.ok("skill" in made);
        return routinesOf("personal", [made.skill]).scheduled;
      };
      const scheduler = new Scheduler({ path: join(home, "schedules.jsonl"), due,
        defaultAgent: () => frontId, resolveAgent: () => frontId, run: async () => assert.fail("paused routine ran") });
      provenance.pausedSchedule = async slug => (await scheduler.status()).some(row => row.slug === slug && row.boxId === "personal" && row.paused);
      await say("Set up weekly notes for manual use only.");
      assert.equal(files.has(path), false);
      assert.equal(receipts.length, 0);
      await say(confirmed);
      assert.equal(files.has(misplaced), false);
      assert.deepEqual(await scheduler.status(), []);
      assert.match(receipts.at(-1) ?? "", /was not registered: that directory is not indexed/);
      assert.ok(receipts.at(-1)?.includes(path));
      await say("Retry in the indexed directory");
      assert.match(receipts.at(-1) ?? "", /weekly-notes-local.*registered as paused/);
      const scheduled = await due();
      assert.equal(scheduled[0]?.timezone, "Asia/Shanghai");
      assert.equal(scheduled[0]?.deliver, undefined);
      assert.equal(scheduled[0]?.hostOutbound, undefined);
      const [row] = await scheduler.status();
      assert.equal(row?.boxId, "personal");
      assert.equal(row?.paused, true);
      assert.equal(row?.nextRun, undefined);
      assert.match(JSON.stringify(await scheduler.runNow("weekly-notes-local", "personal")), /is paused/);
    },
  });
  result.cleanup();
});

test("repairing an invalid paused schedule gives a new registration receipt", async () => {
  const path = `${SKILLS}/repair-weekly/SKILL.md`;
  const provenance = new SkillProvenance(null);
  const receipts: string[] = [];
  const result = await runEpisode({
    team: [{ name: "Nova" }], says: [], skillProvenance: provenance,
    onEvent: event => { if (event.type === "told") receipts.push(event.text); },
    script: ({ messages }): ScriptedReply => {
      const latest = JSON.stringify(messages.at(-1)?.content);
      if (latest.includes("Create the paused schedule")) return { call: "write_file", input: { path,
        content: '---\ndescription: Run weekly notes\nschedule: invalid-cron\npaused: true\n---\nRead the notes.' } };
      if (latest.includes("Fix the invalid cron")) return { call: "edit_file", input: { path, old: "invalid-cron", new: '"0 9 * * 1"' } };
      if (latest.includes("Update only the instructions")) return { call: "edit_file", input: { path, old: "Read the notes.", new: "Review the notes." } };
      return { say: "Done." };
    },
    drive: async ({ say, files }) => {
      provenance.pausedSchedule = async slug => {
        const loaded = skillFrom(slug, parseSkillFile(files.get(path)!));
        return "skill" in loaded && !!loaded.skill.schedule && loaded.skill.paused === true;
      };
      await say("Create the paused schedule");
      assert.match(receipts.join("\n"), /could not be verified/);
      await say("Fix the invalid cron");
      assert.equal(parseSkillFile(files.get(path)!).meta.schedule, "0 9 * * 1", "the repair was written");
      assert.match(receipts.at(-1) ?? "", /registered as paused/);
      await say("Update only the instructions");
      assert.equal(receipts.length, 2, "unchanged valid registration needs no new receipt");
    },
  });
  result.cleanup();
});

test("an agent-written routine with no mode observes; one asked for ten nights runs ten and says once that it ended; a person's routine is unchanged (INV-2654)", { timeout: 120_000 }, async () => {
  const { mock } = await import("node:test");
  const { Scheduler } = await import("./schedule.ts");
  const { runRoutine } = await import("./scenario-routine.ts");
  const { RoutineResultLedger } = await import("./routine-resolve.ts");
  const { routinesOf } = await import("./routine-kinds.ts");
  const { parseSkillFile, skillFrom } = await import("./skills.ts");
  const { ExceptionLedger, noteRoutineEnded } = await import("./exceptions.ts");
  const dir = tempDir("agentbox-routine-end-");
  const HOUR = 3_600_000, start = Date.parse("2026-12-07T08:00:00Z");
  mock.timers.enable({ apis: ["Date"], now: start });
  const ran: string[] = [], toolResults: string[] = [], unexpected: string[] = [];
  const day = () => new Date().toISOString().slice(0, 10);
  const script: Script = ({ messages }) => {
    const last = JSON.stringify(messages.at(-1)?.content ?? ""), all = JSON.stringify(messages);
    const scheduled = all.includes("[scheduled]") ? /You are running the \*\*([^*]+)\*\* skill/.exec(all)?.[1] : undefined;
    if (scheduled !== undefined) { ran.push(`${scheduled} ${day()}`); return { say: `${scheduled}: nothing new.` }; }
    if (last.includes("tool_result")) toolResults.push(last);
    if (all.includes("mention the weather")) {
      if (!all.includes('"name":"edit_file"')) return { call: "edit_file", input: { path: `${SKILLS}/morning-brief/SKILL.md`, old: "say what is on today.", new: "say what is on today, and the weather." } };
      return { say: "The morning brief mentions the weather now." };
    }
    if (all.includes("every night until the 16th")) {
      const written = (all.match(/"name":"write_file"/g) ?? []).length;
      if (written === 0) return { call: "write_file", input: { path: `${SKILLS}/nightly-inbox/SKILL.md`, content: NIGHTLY } };
      // Its own idea, while it is there — and it does not say a mode.
      if (written === 1) return { call: "write_file", input: { path: `${SKILLS}/price-watch/SKILL.md`, content: PRICES } };
      return { say: "Set up: the inbox check runs every night until the 16th. I also drafted a price watch; it is only being observed for now." };
    }
    unexpected.push(all.slice(0, 200));
    return { say: "?" };
  };
  let result: Awaited<ReturnType<typeof runEpisode>> | undefined;
  try {
    result = await runEpisode({
      team: [{ name: "Nova" }], says: [], script, maxRounds: 1_000,
      // On disk before any of this: a routine a person wrote, with no mode line.
      files: { [`${SKILLS}/morning-brief/SKILL.md`]: MORNING },
      drive: async ({ bus, registry, frontId, files, say }) => {
        // The routines are whatever skill files the box holds now, read the way the host reads them.
        const routines = () => routinesOf("box-1", [...files].flatMap(([path, content]) => {
          const slug = new RegExp(`^${SKILLS}/([^/]+)/SKILL\\.md$`).exec(path)?.[1];
          const read = slug === undefined ? undefined : skillFrom(slug, parseSkillFile(content));
          if (read !== undefined && "problem" in read) assert.fail(read.problem);
          return read === undefined ? [] : [read.skill];
        })).scheduled;
        const pending: Promise<unknown>[] = [], told: string[] = [];
        const exceptions = new ExceptionLedger(join(dir, "exceptions.jsonl"));
        const results = new RoutineResultLedger(join(dir, "routine-results.jsonl"));
        const boot = () => {
          const scheduler = new Scheduler({
            due: async () => routines(),
            run: (agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, urgency, liveRun) => {
              const run = runRoutine({
                registry, bus, usage: { spentByTurns: () => 0 },
                prompt: (id, text, options) => registry.withContext(id, options.conversation ?? "main", async () => {
                  bus.sendFromUser(id, text, fixtureAdmission(options));
                  await bus.runExclusive(id, { userDriven: true, conversation: options.conversation ?? "main" });
                }),
                settleIn: (agentId, conversation) => conversationIdle(bus, agentId, conversation),
                delivery: () => ({ ledger: results, recentChat: () => [], deliverToChat: async () => ({ delivered: true }) }),
              }, { agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, urgency, run: liveRun });
              pending.push(run.catch(() => {}));
              return run;
            },
            ended: ended => noteRoutineEnded(exceptions, ended),
            defaultAgent: () => frontId,
            path: join(dir, "schedules.jsonl"),
          });
          scheduler.endExplain = ended => { told.push(`${ended.name}: ${ended.reason}`); };
          return scheduler;
        };
        let scheduler = boot();
        /** The hours of one day at which something is due: 09:00, 21:00, 22:00. */
        const days = async (from: number, to: number) => {
          for (let n = from; n < to; n++) for (const hour of [9, 21, 22]) {
            mock.timers.setTime(Date.parse("2026-12-07T00:00:00Z") + n * 24 * HOUR + hour * HOUR);
            await scheduler.tick();
            while (pending.length > 0) await Promise.all(pending.splice(0));
            await new Promise(resolve => setImmediate(resolve));
          }
        };

        await say("Please check the inbox every night until the 16th and tell me what is new.");
        await say("One more thing: have the morning brief mention the weather too.");
        const nightly = files.get(`${SKILLS}/nightly-inbox/SKILL.md`)!, prices = files.get(`${SKILLS}/price-watch/SKILL.md`)!, morning = files.get(`${SKILLS}/morning-brief/SKILL.md`)!;
        assert.equal(nightly, NIGHTLY, "the routine the person asked to act was written as the agent wrote it: it said auto, and its end");
        assert.match(prices, /^mode: observe$/m, "the one the agent wrote with no mode has mode: observe in its file, put there by the host");
        assert.match(toolResults.find(text => text.includes("price-watch")) ?? "", /starts in `mode: observe`.*It has no end: /, "and the agent was told so in that write's result, with the end it lacks");
        assert.doesNotMatch(toolResults.find(text => text.includes("nightly-inbox")) ?? "", /observe|It has no end/, "the one that said both was told nothing");
        assert.match(morning, /and the weather\./, "the agent's edit of the person's routine landed");
        assert.doesNotMatch(morning, /^mode:/m, "and gave it no mode: a routine that was already running is not turned to observing by an edit");

        await days(0, 6);
        scheduler = boot(); // the host restarts in the middle of the ten nights
        await days(6, 11);
        const nights = ran.filter(line => line.startsWith("Nightly inbox")).map(line => line.slice(-10));
        assert.deepEqual(nights, Array.from({ length: 10 }, (_, n) => `2026-12-${String(7 + n).padStart(2, "0")}`), "the nightly check ran on each of the ten nights, the 7th to the 16th");
        assert.deepEqual(told, ["Nightly inbox: it was to run until 2026-12-16"], "on the eleventh it did not run, and that it ended was said");
        scheduler = boot();
        await days(11, 13);
        assert.equal(ran.filter(line => line.startsWith("Nightly inbox")).length, 10, "nor on the twelfth or thirteenth, after another restart");
        assert.equal(told.length, 1, "and it was said once");

        const ledger = readFileSync(join(dir, "schedules.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { slug: string; event: string; reason?: string });
        const of = (slug: string, event: string) => ledger.filter(line => line.slug === slug && line.event === event);
        assert.deepEqual(of("nightly-inbox", "ended").map(line => line.reason), ["it was to run until 2026-12-16"], "one line on its run list says it ended and why");
        assert.deepEqual([of("nightly-inbox", "skipped").length, of("nightly-inbox", "held").length], [0, 0], "it is not a stall and not a pause");
        assert.deepEqual(exceptions.list().map(entry => [entry.subject, entry.resolution, entry.reason.split(". It will")[0]]), [["nightly-inbox", "dismissed", "Routine Nightly inbox ended: it was to run until 2026-12-16"]], "and one closed line on the exception list, with nothing open");

        assert.deepEqual([ran.filter(line => line.startsWith("Price watch")).length, of("price-watch", "observed").length, of("price-watch", "started").length], [0, 13, 0], "the price watch never ran: each of its thirteen windows is on record as what it would have done");
        assert.equal(ran.filter(line => line.startsWith("Morning brief")).length, 13, "and the person's morning brief, with no mode in its file, ran every morning as it always had");
        assert.deepEqual((await scheduler.status()).map(row => [row.slug, row.mode, row.modeDefaulted, row.ended?.code]).sort(), [["morning-brief", "auto", true, undefined], ["nightly-inbox", "auto", false, "until"], ["price-watch", "observe", false, undefined]], "which is what the automations page is given");
      },
    });
    assert.deepEqual(unexpected, []);
    assert.deepEqual(result.score.refusals, []);
  } finally {
    mock.timers.reset();
    result?.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
