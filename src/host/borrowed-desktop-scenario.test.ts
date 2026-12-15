import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A routine that drives a desktop borrows one of its own for each run, on the real stack with a scripted model (docs/43,
 * docs/120, INV-2684): real turns in the routine's own conversation and in the main one, the real tool dispatch, the real
 * scheduler over a ledger on disk, and the box's own lending code over a real browser profile.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { conversationIdle } from "../agents/conversation-idle.ts";
import { DisplayLease } from "../box/display-lease.ts";
import { borrowDesktop, profileOf, returnDesktop } from "../boxd/borrowed-desktop.ts";
import { runEpisode, type Script } from "./scenario.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

// ── 2026-12-04: a routine that used the desktop lost it when routines got their own conversation ──
//
// Taking the agent's own desktop for a run would refuse the person in the main conversation meanwhile, which is not
// acceptable. So a routine that declares a desktop tool borrows a free desktop per run, with the agent's browser login
// copied in one way, and gives it back however the run ends.

const SKILLS = "/home/box/work/skills";
const PORTAL = `---\nname: Portal check\ndescription: Use when the supplier portal is to be checked.\nschedule: "0 9 * * *"\ntimezone: UTC\nmode: auto\nallowed-tools: computer, read_file\n---\nOpen the portal on the desktop and say what changed.\n`;
const BRIEF = `---\nname: Old brief\ndescription: Use when the brief is due.\nschedule: "0 10 * * *"\ntimezone: UTC\n---\nLook at the dashboard and say what is on it.\n`;

const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** The agent's own browser profile, logged in once: a cookie database and local storage, as the box's Chromium keeps them. */
function loggedIn(home: string, index: number): string {
  const profile = profileOf(index, home), cookies = join(profile, "Default", "Cookies");
  mkdirSync(join(profile, "Default", "Local Storage", "leveldb"), { recursive: true });
  const db = new DatabaseSync(cookies);
  db.exec("PRAGMA journal_mode=delete; CREATE TABLE cookies(host_key TEXT, name TEXT, encrypted_value BLOB)");
  db.prepare("INSERT INTO cookies VALUES (?, ?, ?)").run("portal.example", "session", Buffer.from("v10sealed"));
  db.close();
  for (const name of ["CURRENT", "MANIFEST-000001", "000003.log", "LOCK"]) writeFileSync(join(profile, "Default", "Local Storage", "leveldb", name), name);
  writeFileSync(join(profile, "Default", "History"), "pages the agent visited");
  return cookies;
}

test("a routine that declares a desktop borrows one per run with the login copied in, the person keeps the agent's own, and every loan is given back (INV-2684)", { timeout: 120_000 }, async () => {
  const { mock } = await import("node:test");
  const { Scheduler } = await import("./schedule.ts");
  const { runRoutine } = await import("./scenario-routine.ts");
  const { routineBusy } = await import("./routine-start.ts");
  const { desktopLostNote } = await import("./routine-desktop.ts");
  const { BorrowedDesktops } = await import("./borrowed-desktop.ts");
  const { RoutineResultLedger } = await import("./routine-resolve.ts");
  const { routinesOf } = await import("./routine-kinds.ts");
  const { parseSkillFile, skillFrom } = await import("./skills.ts");
  const { ExceptionLedger } = await import("./exceptions.ts");
  const dir = tempDir("agentbox-borrowed-desktop-"), home = join(dir, "box-home");
  const HOUR = 3_600_000, DAY = 24 * HOUR;
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-07T08:00:00Z") });
  const lease = new DisplayLease();
  /** Every screen action, with the desktop it reached and whose turn sent it. */
  const screen: { display: number | undefined; by: string }[] = [];
  let during: (() => Promise<void>) | undefined, failing = false;
  const offeredTo = new Map<string, string[]>(), openings: [string, string][] = [], mainHeard: string[] = [], unexpected: string[] = [];
  const script: Script = ({ messages, offered, opened }) => {
    const last = JSON.stringify(messages.at(-1)?.content ?? "");
    const routine = /You are running the \*\*([^*]+)\*\* skill/.exec(opened)?.[1];
    if (routine === "Portal check") {
      offeredTo.set(routine, offered);
      if (last.includes("Routine outcome recorded")) return { say: "Portal check: nothing changed." };
      if (last.includes("tool_result")) return { call: "ReportRoutineOutcome", input: { outcome: "done", summary: "Portal check: nothing changed." } };
      return { call: "computer", input: { actions: [{ action: "click", coordinate: [10, 10] }] } };
    }
    if (routine === "Old brief") {
      offeredTo.set(routine, offered);
      if (last.includes("Routine outcome recorded")) return { say: "Old brief: all quiet." };
      const opening = [...messages].reverse().map(message => JSON.stringify(message.content)).find(text => text.includes("You are running the")) ?? "";
      openings.push([new Date().toISOString().slice(0, 10), opening]);
      return { call: "ReportRoutineOutcome", input: { outcome: "done", summary: "Old brief: all quiet." } };
    }
    if (opened.includes("click save")) {
      if (last.includes("tool_result")) { mainHeard.push(last); return { say: "Saved." }; }
      return { call: "computer", input: { actions: [{ action: "click", coordinate: [40, 30] }] } };
    }
    unexpected.push(opened.slice(0, 200));
    return { say: "?" };
  };
  let result: Awaited<ReturnType<typeof runEpisode>> | undefined;
  try {
    result = await runEpisode({
      team: [{ name: "Nova" }, { name: "Bob" }], says: [], script, maxRounds: 400, display: 2, displayLease: lease,
      files: { [`${SKILLS}/portal-check/SKILL.md`]: PORTAL, [`${SKILLS}/old-brief/SKILL.md`]: BRIEF },
      box: {
        computer: async (_actions, request) => {
          screen.push({ display: request?.display, by: during !== undefined ? "routine" : "main" });
          const meanwhile = during;
          during = undefined;
          await meanwhile?.();
          return { success: true, screenshot: "UklGR", action_count: 1, duration_ms: 1, outcome: "ok", effect: "observed_change", progress: { executed_count: 1, dispatch: "sent" } } as never;
        },
      },
      drive: async ({ bus, registry, frontId, files }) => {
        const own = registry.displayIndexFor(frontId), colleagues = registry.displayIndexFor(registry.list().find(agent => agent.id !== frontId)!.id), boxId = registry.boxOf(frontId).id;
        assert.equal(own, 2, "the episode's agent drives desktop 2, as its turns are told");
        const cookies = loggedIn(home, own), before = digest(cookies);

        // The box, as far as lending goes: its real code over a real home, with the desktops themselves stood in for.
        const running = new Set<number>([own, colleagues]), returned: number[] = [];
        const displays = {
          assertOwner: () => {}, has: (index: number) => running.has(index),
          ensure: async (index: number) => { running.add(index); return {} as never; },
          stopNow: async (index: number) => { running.delete(index); returned.push(index); return { stopped: true }; },
        };
        const lender = {
          borrowDisplay: (request: Parameters<typeof borrowDesktop>[1]) => borrowDesktop(displays, request, home),
          returnDisplay: (request: Parameters<typeof returnDesktop>[2]) => returnDesktop(displays, { forget: () => {} }, request, home),
          ensureDisplay: async () => ({}) as never,
        };
        const borrowedPath = join(dir, "borrowed-desktops.json");
        const lending = (on: DisplayLease) => new BorrowedDesktops({ lease: on, registry, boxFor: () => lender, boxById: () => lender, path: borrowedPath });
        const desktops = lending(lease);
        const loans = () => (JSON.parse(readFileSync(borrowedPath, "utf8")) as { loans: unknown[] }).loans;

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
          run: (agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, _urgency, token) => {
            const run = runRoutine({
              registry, bus, usage: { spentByTurns: () => 0 }, desktops,
              prompt: (id, text, options) => registry.withContext(id, options.conversation ?? "main", async () => {
                bus.sendFromUser(id, text, fixtureAdmission(options));
                await bus.runExclusive(id, { userDriven: true, conversation: options.conversation ?? "main" });
                if (failing) throw new Error("the box went away in the middle of the run");
              }),
              settleIn: (agentId, conversation) => conversationIdle(bus, agentId, conversation),
              delivery: () => ({ ledger: results, recentChat: () => [], deliverToChat: async () => ({ delivered: true }) }),
            }, { agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, run: token });
            pending.push(run.catch(() => {}));
            return run;
          },
          busy: (skill, agent) => routineBusy(bus, registry, () => undefined)(skill, agent) ?? desktops.unavailable(skill, agent),
          lostDesktop: desktopLostNote({ exceptions, hasDesktop: () => true }),
          defaultAgent: () => frontId,
          path: ledgerPath,
        });
        const told: string[] = [];
        scheduler.stallExplain = stall => told.push(`${stall.slug}: ${stall.code}`);
        const at = async (day: number, hour: number) => {
          mock.timers.setTime(Date.parse("2026-12-07T00:00:00Z") + day * DAY + hour * HOUR);
          await scheduler.tick();
        };
        const settled = async () => {
          while (pending.length > 0) await Promise.all(pending.splice(0));
          await new Promise(resolve => setImmediate(resolve));
        };
        const person = async (line: string) => {
          bus.sendFromUser(frontId, line, fixtureAdmission());
          await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
        };
        const ledger = () => readFileSync(ledgerPath, "utf8").trim().split("\n").map(line => JSON.parse(line) as { slug: string; event: string; code?: string; result?: string; at: string });
        const of = (slug: string, event: string) => ledger().filter(line => line.slug === slug && line.event === event && line.at >= "2026-12-07");

        // Day 0: the routine runs on a desktop of its own; while its click is on that screen, the person asks for one on the agent's.
        let lentDuring: number | undefined, copiedLogin = false;
        during = async () => {
          lentDuring = lease.lentTo(frontId, "routine/portal-check");
          copiedLogin = lentDuring !== undefined && existsSync(join(profileOf(lentDuring, home), "Default", "Cookies"));
          await person("Please click save in the form.");
        };
        await at(0, 9);
        await settled();
        assert.ok(offeredTo.get("Portal check")!.includes("computer") && !offeredTo.get("Portal check")!.includes("bash"), "the routine is offered the desktop it named, and only what it named (INV-691)");
        assert.ok(lentDuring !== undefined && ![own, colleagues].includes(lentDuring), `the run borrowed a free desktop — not the agent's own (${own}), not a colleague's (${colleagues}): ${lentDuring}`);
        assert.ok(copiedLogin, "and the agent's login was in its browser profile");
        assert.deepEqual(screen, [{ display: lentDuring, by: "routine" }, { display: own, by: "main" }], "the routine's click went to the borrowed desktop; the person's, made during the run, to the agent's own");
        assert.equal(mainHeard.length, 1);
        assert.match(mainHeard[0]!, /dispatch=sent/, "and it was sent to the screen then and there,");
        assert.doesNotMatch(mainHeard[0]!, /Refused|in use|belongs to another|USER_IN_CONTROL/i, "not refused or queued behind the run");
        assert.deepEqual([lease.lentTo(frontId, "routine/portal-check"), returned, running.has(lentDuring!), existsSync(profileOf(lentDuring!, home))], [undefined, [lentDuring], false, false], "the run over, the desktop was given back: stopped, its copy deleted");
        assert.deepEqual(loans(), [], "and nothing is left on the record");
        assert.deepEqual(of("portal-check", "finished").map(line => line.result), ["done"]);

        // Day 1: the run fails in the middle. The desktop is given back all the same.
        failing = true;
        await at(1, 9);
        await settled();
        failing = false;
        assert.deepEqual(of("portal-check", "finished").map(line => line.result), ["done", "failed"]);
        assert.deepEqual([returned.length, lease.lentTo(frontId, "routine/portal-check"), loans()], [2, undefined, []], "a failed run gives its desktop back too");

        // A host stops in the middle of a run: the loan is on the record, and the next host gives it back when the box connects.
        const crashed = await lending(new DisplayLease()).borrow(frontId, "routine/portal-check");
        assert.ok("index" in crashed);
        assert.equal(loans().length, 1, "the loan was written down before the host stopped");
        const restarted = lending(new DisplayLease());
        assert.ok(existsSync(profileOf(crashed.index, home)) && running.has(crashed.index));
        await restarted.sweep(boxId);
        assert.deepEqual([returned.at(-1), running.has(crashed.index), existsSync(profileOf(crashed.index, home)), loans()], [crashed.index, false, false, []], "found at the next start and given back");

        // Every other desktop is lent: the window is skipped with why, and a person is told once, not at each window.
        for (let index = 2; index <= 32; index++) if (index !== colleagues) lease.lend({ agentId: "elsewhere", conversation: `routine/r${index}`, boxId, index });
        await at(2, 9);
        await settled();
        await at(3, 9);
        await settled();
        assert.deepEqual(of("portal-check", "skipped").map(line => line.code), ["no_free_desktop", "no_free_desktop"], "both windows are on the run list as skipped, with why");
        assert.deepEqual(told, ["portal-check: no_free_desktop"], "told once");
        for (let index = 2; index <= 32; index++) lease.giveBack("elsewhere", `routine/r${index}`);
        await at(4, 9);
        await settled();
        assert.deepEqual(of("portal-check", "finished").map(line => line.result), ["done", "failed", "done"], "and it runs at the next window a desktop is free");

        // The routine that used to have the desktop and declares nothing: no desktop, nothing borrowed, told once what to write.
        const lent = returned.length;
        await at(4, 10);
        await settled();
        await at(5, 10);
        await settled();
        assert.ok(!offeredTo.get("Old brief")!.includes("computer") && offeredTo.get("Old brief")!.includes("bash"), "an undeclared routine has no desktop tool, and is not narrowed");
        assert.equal(returned.length, lent, "and borrows nothing");
        assert.deepEqual(openings.map(([day, opened]) => [day, /\[host\] This routine used to run in your main conversation.*`allowed-tools:`.*`computer`.*borrows a desktop/s.test(opened)]), [["2026-12-11", true], ["2026-12-12", false]], "its next run is told what changed and what to add, and the run after is not");
        assert.deepEqual(exceptions.list().filter(entry => entry.subject === "old-brief").map(entry => [entry.resolution, entry.resolvedBy]), [["dismissed", "host"]], "and it is one closed line on the list of what went wrong");

        assert.equal(digest(cookies), before, "the agent's own login is byte for byte what it was before any of this");
      },
    });
    assert.deepEqual(unexpected, []);
  } finally {
    mock.timers.reset();
    result?.cleanup();
  }
});
