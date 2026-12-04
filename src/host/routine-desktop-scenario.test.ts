/**
 * A routine and its agent's one desktop, on the real stack with a scripted model (docs/43, INV-2684): real turns in
 * the routine's own conversation and in the main one, the real tool dispatch, the real scheduler over a ledger on disk.
 */

import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { conversationIdle } from "../agents/conversation-idle.ts";
import { DisplayLease } from "../box/display-lease.ts";
import { runEpisode, type Script } from "./scenario.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

// ── 2026-12-03: a routine with no chat to report to moved into its own conversation and lost the desktop without a word ──
//
// The desktop is offered in the main conversation only, because an agent has one screen. Routines used to run there
// when they reported to no chat; since they have a conversation each, they run beside it. So the rule: a routine has the
// desktop when its file declares it, the screen is one conversation's at a time, and a routine that had it is told.

const SKILLS = "/home/box/work/skills";
const PORTAL = `---\nname: Portal check\ndescription: Use when the supplier portal is to be checked.\nschedule: "0 9 * * *"\ntimezone: UTC\nmode: auto\nallowed-tools: computer, read_file\n---\nOpen the portal on the desktop and say what changed.\n`;
const BRIEF = `---\nname: Old brief\ndescription: Use when the brief is due.\nschedule: "0 10 * * *"\ntimezone: UTC\n---\nLook at the dashboard and say what is on it.\n`;

test("a routine that declares the desktop drives it alone — the main conversation is refused meanwhile and the routine waits for a person's turn — and one that had it undeclared is told once (INV-2684)", { timeout: 120_000 }, async () => {
  const { mock } = await import("node:test");
  const { Scheduler } = await import("./schedule.ts");
  const { runRoutine } = await import("./routine-run.ts");
  const { routineBusy } = await import("./routine-start.ts");
  const { desktopLostNote } = await import("./routine-desktop.ts");
  const { RoutineResultLedger } = await import("./routine-resolve.ts");
  const { routinesOf } = await import("./routine-kinds.ts");
  const { parseSkillFile, skillFrom } = await import("./skills.ts");
  const { ExceptionLedger } = await import("./exceptions.ts");
  const dir = tempDir("agentbox-routine-desktop-");
  const HOUR = 3_600_000, DAY = 24 * HOUR, start = Date.parse("2026-12-07T08:00:00Z");
  mock.timers.enable({ apis: ["Date"], now: start });
  const lease = new DisplayLease();
  /** Who the screen did something for, in order: only a call that was let through reaches the box. */
  const screen: string[] = [];
  let driver = "", during: (() => Promise<void>) | undefined;
  const offeredTo = new Map<string, string[]>(), openings: [string, string][] = [], mainHeard: string[] = [], unexpected: string[] = [];
  const script: Script = ({ messages, offered, opened }) => {
    const last = JSON.stringify(messages.at(-1)?.content ?? "");
    const routine = /You are running the \*\*([^*]+)\*\* skill/.exec(opened)?.[1];
    if (routine === "Portal check") {
      offeredTo.set(routine, offered);
      if (last.includes("tool_result")) return { say: "Portal check: nothing changed." };
      driver = "routine";
      return { call: "computer", input: { actions: [{ action: "click", coordinate: [10, 10] }] } };
    }
    if (routine === "Old brief") {
      offeredTo.set(routine, offered);
      // What opened this run: the newest of the host's prompts in the routine's conversation, which keeps its earlier runs.
      const opening = [...messages].reverse().map(message => JSON.stringify(message.content)).find(text => text.includes("You are running the")) ?? "";
      openings.push([new Date().toISOString().slice(0, 10), opening]);
      return { say: "Old brief: all quiet." };
    }
    if (opened.includes("click save")) {
      if (last.includes("tool_result")) { mainHeard.push(last); return { say: last.includes("Refused") ? "The desktop is busy; I will click save once it is free." : "Saved." }; }
      driver = "main";
      return { call: "computer", input: { actions: [{ action: "click", coordinate: [40, 30] }] } };
    }
    unexpected.push(opened.slice(0, 200));
    return { say: "?" };
  };
  let result: Awaited<ReturnType<typeof runEpisode>> | undefined;
  try {
    result = await runEpisode({
      team: [{ name: "Nova" }], says: [], script, maxRounds: 200, display: 1, displayLease: lease,
      files: { [`${SKILLS}/portal-check/SKILL.md`]: PORTAL, [`${SKILLS}/old-brief/SKILL.md`]: BRIEF },
      box: {
        computer: async () => {
          screen.push(driver);
          const meanwhile = during;
          during = undefined;
          await meanwhile?.();
          return { action_count: 1, duration_ms: 1 } as never;
        },
      },
      drive: async ({ bus, registry, frontId, files }) => {
        const routines = () => routinesOf("box-1", [...files].flatMap(([path, content]) => {
          const slug = new RegExp(`^${SKILLS}/([^/]+)/SKILL\\.md$`).exec(path)?.[1];
          const read = slug === undefined ? undefined : skillFrom(slug, parseSkillFile(content));
          if (read !== undefined && "problem" in read) assert.fail(read.problem);
          return read === undefined ? [] : [read.skill];
        })).scheduled;
        const pending: Promise<unknown>[] = [];
        const exceptions = new ExceptionLedger(join(dir, "exceptions.jsonl"));
        const results = new RoutineResultLedger(join(dir, "routine-results.jsonl"));
        const ledgerPath = join(dir, "schedules.jsonl");
        // The brief ran in the main conversation before routines had their own: a start with no conversation and no chat.
        appendFileSync(ledgerPath, `${JSON.stringify({ slug: "old-brief", at: "2026-12-01T10:00:00.000Z", event: "started", agent: frontId })}\n${JSON.stringify({ slug: "old-brief", at: "2026-12-01T10:01:00.000Z", event: "finished", agent: frontId, result: "done" })}\n`);
        const scheduler = new Scheduler({
          due: async () => routines(),
          run: (agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin) => {
            const run = runRoutine({
              registry, bus, usage: { spentByTurns: () => 0 }, display: lease,
              prompt: (id, text, options) => registry.withContext(id, options.conversation ?? "main", async () => {
                bus.sendFromUser(id, text, options);
                await bus.runExclusive(id, { userDriven: true, conversation: options.conversation ?? "main" });
              }),
              settleIn: (agentId, conversation) => conversationIdle(bus, agentId, conversation),
              delivery: () => ({ ledger: results, recentChat: () => [], deliverToChat: async () => ({ delivered: true }) }),
            }, { agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin });
            pending.push(run.catch(() => {}));
            return run;
          },
          busy: routineBusy(bus, registry, () => undefined, lease),
          lostDesktop: desktopLostNote({ exceptions, hasDesktop: () => true }),
          defaultAgent: () => frontId,
          path: ledgerPath,
        });
        const at = async (day: number, hour: number) => {
          mock.timers.setTime(Date.parse("2026-12-07T00:00:00Z") + day * DAY + hour * HOUR);
          await scheduler.tick();
        };
        const settled = async () => {
          while (pending.length > 0) await Promise.all(pending.splice(0));
          await new Promise(resolve => setImmediate(resolve));
        };
        /** A person's message in the main conversation, and its turn to the end. */
        const person = async (line: string) => {
          bus.sendFromUser(frontId, line);
          await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
        };
        const ledger = () => readFileSync(ledgerPath, "utf8").trim().split("\n").map(line => JSON.parse(line) as { slug: string; event: string; code?: string; at: string });
        const of = (slug: string, event: string) => ledger().filter(line => line.slug === slug && line.event === event && line.at >= "2026-12-07");

        // The routine that declared the desktop has it, and while its run is on the screen a person asks for a click.
        during = () => person("Please click save in the form.");
        await at(0, 9);
        await settled();
        assert.ok(offeredTo.get("Portal check")!.includes("computer"), "the routine that named the desktop tool is offered it, in its own conversation");
        assert.ok(!offeredTo.get("Portal check")!.includes("bash"), "and only what it named: the declaration is the one that narrows it (INV-691)");
        assert.deepEqual(screen, ["routine"], "while the routine's run had the screen, the main conversation's click never reached it");
        assert.match(mainHeard[0] ?? "", /Refused: your desktop is in use by your own conversation \\+"routine\/portal-check\\+"/, "the main conversation was told who has it");
        assert.equal(lease.seatOf(frontId), undefined, "the run over, the desktop is nobody's");
        await person("Please click save in the form.");
        assert.deepEqual(screen, ["routine", "main"], "and the same request works once the routine has finished");

        // The other way round: a person's turn is using the desktop when the routine comes due.
        during = () => at(1, 9);
        await person("Please click save in the form.");
        await settled();
        assert.deepEqual(screen, ["routine", "main", "main"], "the routine did not start beside the person's turn");
        assert.deepEqual(of("portal-check", "skipped").map(line => line.code), ["desktop_in_use"], "its window is on the run list as skipped, with why");
        assert.equal(of("portal-check", "started").length, 1);
        await at(2, 9);
        await settled();
        assert.deepEqual([screen.at(-1), of("portal-check", "started").length], ["routine", 2], "and it runs at its next window, the screen being free");

        // The routine that used to have the desktop and declares nothing: none now, and told once what to write.
        await at(2, 10);
        await settled();
        await at(3, 10);
        await settled();
        assert.ok(!offeredTo.get("Old brief")!.includes("computer") && offeredTo.get("Old brief")!.includes("bash"), "an undeclared routine has no desktop tool, and is not narrowed");
        assert.deepEqual(openings.map(([day, opened]) => [day, /\[host\] This routine used to run in your main conversation.*`allowed-tools:`.*`computer`/s.test(opened)]), [["2026-12-09", true], ["2026-12-10", false]], "its next run is told what changed and what to add, and the run after is not told again");
        const noted = exceptions.list().filter(entry => entry.subject === "old-brief");
        assert.deepEqual(noted.map(entry => [entry.resolution, entry.resolvedBy, /no longer has the desktop.*`allowed-tools:`/.test(entry.reason)]), [["dismissed", "host", true]], "and it is one closed line on the list of what went wrong");
        assert.equal(exceptions.list().filter(entry => entry.subject === "portal-check").length, 0, "the one that declares it is told nothing");
      },
    });
    assert.deepEqual(unexpected, []);
  } finally {
    mock.timers.reset();
    result?.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
