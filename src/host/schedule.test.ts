/**
 * Tests for scheduled skills.
 *
 * Three of these are about the ways an automation goes wrong quietly rather than loudly: firing twice
 * for one window, piling runs on top of each other, and catching up on a backlog nobody asked for.
 * Each is cheap to get wrong and expensive to notice, because the symptom is a bill.
 */

import { mock, test } from "node:test";
import { SUPERSEDED } from "./event-urgency.ts";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  describeSchedule,
  isDue,
  knownTimezone,
  nextFire,
  parseSchedule,
  Scheduler,
  type Schedule,
  triggerPrompt,
  type Scheduled,
} from "./schedule.ts";
import { NOT_STARTED, type RoutineReason } from "./routine-runs.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function scheduleOf(text: string) {
  const result = parseSchedule(text);
  assert.ok("schedule" in result, `expected ${text} to parse: ${JSON.stringify(result)}`);
  return result.schedule;
}

const at = (iso: string) => new Date(iso);

test("cron fields, ranges, lists and steps are read", () => {
  assert.deepEqual(scheduleOf("0 9 * * 1-5").hours, [9]);
  assert.deepEqual(scheduleOf("0 9 * * 1-5").daysOfWeek, [1, 2, 3, 4, 5]);
  assert.deepEqual(scheduleOf("0,30 * * * *").minutes, [0, 30]);
  assert.deepEqual(scheduleOf("*/15 * * * *").minutes, [0, 15, 30, 45]);
  assert.equal(scheduleOf("* * * * *").minutes, undefined, "a star is any, not a list of sixty");
  assert.deepEqual(scheduleOf("@daily").hours, [0]);
  assert.equal(scheduleOf("@every 30m").everyMs, 1_800_000);
  assert.equal(scheduleOf("@every 2 hours").everyMs, 7_200_000);
});

test("a schedule that cannot be read is refused with what would work", () => {
  // Refused rather than approximated: a schedule meaning something slightly different from what its
  // author expected is worse than one that did not load.
  const wrong = parseSchedule("0 9 * *");
  assert.ok("problem" in wrong);
  assert.match(wrong.problem, /has 4 field\(s\); a cron schedule has five/);

  const named = parseSchedule("@yearly");
  assert.ok("problem" in named);
  assert.match(named.problem, /@every 30m/, "the message names the forms that do work");

  for (const bad of ["61 * * * *", "0 25 * * *", "0 9 * * 9", "abc * * * *", "0 9-5 * * *"]) {
    assert.ok("problem" in parseSchedule(bad), `${bad} should be refused`);
  }

  // A sub-minute interval is refused rather than silently rounded: an automation that claims to run
  // every ten seconds and runs every sixty is lying to whoever wrote it.
  const tooFast = parseSchedule("@every 0 m");
  assert.ok("problem" in tooFast);
});

test("one window fires once, however often the clock is checked", () => {
  // The scheduler ticks twice a minute so a busy event loop cannot make it miss a window. That makes
  // this the thing standing between a daily report and two daily reports.
  const daily = scheduleOf("0 9 * * *");
  assert.equal(isDue(daily, at("2026-08-20T09:00:10"), undefined), true);
  assert.equal(isDue(daily, at("2026-08-20T09:00:40"), at("2026-08-20T09:00:10")), false);
  // The next day is a different window.
  assert.equal(isDue(daily, at("2026-08-21T09:00:05"), at("2026-08-20T09:00:10")), true);
});

test("a missed window is not caught up", () => {
  // Two days down: "the daily report" arguably wants two runs and "check every hour" emphatically
  // does not want forty-eight, and a cron expression cannot say which. So nothing is replayed.
  const daily = scheduleOf("0 9 * * *");
  assert.equal(
    isDue(daily, at("2026-08-22T14:00:00"), at("2026-08-20T09:00:00")),
    false,
    "14:00 is not the window, however many were missed"
  );
  assert.equal(isDue(daily, at("2026-08-22T09:00:00"), at("2026-08-20T09:00:00")), true);
});

test("an interval schedule waits its interval", () => {
  const every30 = scheduleOf("@every 30m");
  assert.equal(isDue(every30, at("2026-08-20T09:00:00"), undefined), true, "first run is immediate");
  assert.equal(isDue(every30, at("2026-08-20T09:20:00"), at("2026-08-20T09:00:00")), false);
  assert.equal(isDue(every30, at("2026-08-20T09:30:00"), at("2026-08-20T09:00:00")), true);
});

test("a schedule in a named zone fires at that zone's clock, not the host's", () => {
  // "06:30 ET" fired at 06:30 wherever the machine happened to be. The instants below are
  // absolute, so this test says the same thing on any developer's laptop and in CI.
  const brief = scheduleOf("30 6 * * *");
  const NY = "America/New_York";
  // 2026-08-20 is EDT (UTC-4), so 06:30 in New York is 10:30 UTC.
  assert.equal(isDue(brief, new Date("2026-08-20T10:30:00Z"), undefined, NY), true);
  assert.equal(isDue(brief, new Date("2026-08-20T06:30:00Z"), undefined, NY), false, "06:30 UTC is 02:30 in New York");
  // And in January the same wall clock is an hour later in UTC, which is the half nobody
  // gets right by hand — a scheduler that drifts twice a year looks correct for months.
  assert.equal(isDue(brief, new Date("2026-01-20T11:30:00Z"), undefined, NY), true, "EST");
  assert.equal(isDue(brief, new Date("2026-01-20T10:30:00Z"), undefined, NY), false);
});

test("a zone shifts the day and the weekday too, not only the hour", () => {
  // 22:00 Sunday in New York is Monday 02:00 UTC: an implementation that converted the
  // hour and kept the host's weekday would fire on the wrong day, once a week, forever.
  const retro = scheduleOf("0 22 * * 0");
  const NY = "America/New_York";
  assert.equal(isDue(retro, new Date("2026-08-24T02:00:00Z"), undefined, NY), true, "Sunday 22:00 ET");
  assert.equal(isDue(retro, new Date("2026-08-23T02:00:00Z"), undefined, NY), false, "Saturday 22:00 ET");
});

test("an unknown zone is refused where it is written, not where it fires", () => {
  // The failure this prevents is silent: an unrecognised name would fall back to the host
  // clock and run at plausible-looking wrong times forever. "ET" is the common mistake.
  assert.equal(knownTimezone("America/New_York"), true);
  assert.equal(knownTimezone("Asia/Shanghai"), true);
  assert.equal(knownTimezone("ET"), false);
  assert.equal(knownTimezone("Eastern"), false);
});

test("weekday and day-of-month schedules are respected", () => {
  const weekdays = scheduleOf("0 9 * * 1-5");
  assert.equal(isDue(weekdays, at("2026-08-21T09:00:00"), undefined), true, "Friday");
  assert.equal(isDue(weekdays, at("2026-08-22T09:00:00"), undefined), false, "Saturday");

  const monthly = scheduleOf("0 0 1 * *");
  assert.equal(isDue(monthly, at("2026-09-01T00:00:00"), undefined), true);
  assert.equal(isDue(monthly, at("2026-09-02T00:00:00"), undefined), false);
});

test("a schedule reads as words, not as cron", () => {
  assert.equal(describeSchedule(scheduleOf("0 18 * * 1-5"), "zh"), "周一、周二、周三、周四、周五 18:00");
  assert.equal(describeSchedule(scheduleOf("* 8 * * 2"), "zh"), "周二 08 时的每一分钟");
  assert.equal(describeSchedule(scheduleOf("@every 30m"), "zh"), "每 30 分钟");
  // A cron expression is not something to make a person read back.
  assert.match(describeSchedule(scheduleOf("0 9 * * 1-5")), /at 09:00/);
  assert.match(describeSchedule(scheduleOf("0 9 * * 1-5")), /on Mon, Tue, Wed, Thu, Fri/);
  assert.match(describeSchedule(scheduleOf("@every 2 hours")), /every 2 hour/);
  assert.match(describeSchedule(scheduleOf("@every 30m")), /every 30 minute/);
});

test("a description never claims a schedule runs less often than it does", () => {
  // This text is what a person reviews before leaving an automation running unattended, and what
  // the model is told a scheduled turn is for. Understating the frequency is worse than showing
  // them the cron expression.
  //
  // All three were wrong: only the first minute was read, an unrestricted minute field was treated
  // as minute zero, and the month was ignored entirely.
  assert.match(describeSchedule(scheduleOf("* 9 * * *")), /every minute of 09:00/);
  assert.match(describeSchedule(scheduleOf("* * * * *")), /every minute/);
  assert.match(describeSchedule(scheduleOf("0,30 * * * *")), /every hour at :00, :30/);
  assert.match(describeSchedule(scheduleOf("0,30 9 * * *")), /at 09:00, 09:30/);
  assert.match(describeSchedule(scheduleOf("0 0 1 3 *")), /in Mar/);
  assert.match(describeSchedule(scheduleOf("15 * * * *")), /every hour at :15/);
});

test("a scheduled turn says it was a timer, not a person", () => {
  const prompt = triggerPrompt("Weekly report", "/home/box/work/skills/weekly/SKILL.md", "at 09:00");
  // The distinction it exists for: an agent that believes someone is waiting asks clarifying
  // questions nobody will answer, and hurries.
  assert.match(prompt, /started by a timer, not by a person/);
  assert.match(prompt, /Nobody is waiting on a reply/);
  assert.match(prompt, /Weekly report/);
  assert.match(prompt, /SKILL\.md/);
  // And how its output reaches anyone, since nobody is watching the screen.
  assert.match(prompt, /write it under \/home\/box\/work and say the path/);
  assert.match(prompt, /this will come round again/, "so it does not retry in place");
});

// ── the runner ────────────────────────────────────────────────────────────────────────

function runnerFixture(options: { hold?: boolean } = {}) {
  const runs: { agent: string; prompt: string }[] = [];
  const lines: string[] = [];
  let release: (() => void) | undefined;
  let clock = at("2026-08-20T09:00:00");

  const skill: Scheduled = {
    slug: "weekly",
    name: "Weekly report",
    path: "/home/box/work/skills/weekly/SKILL.md",
    schedule: scheduleOf("@every 30m"),
  };

  const scheduler = new Scheduler({
    due: async () => [skill],
    run: async (agent, prompt) => {
      runs.push({ agent, prompt });
      if (options.hold === true) {
        await new Promise<void>(resolve => {
          release = resolve;
        });
      }
    },
    defaultAgent: () => "agent-ada",
    now: () => clock,
    log: line => lines.push(line),
    // No run history: these tests are about the firing rules, and a default path would have them
    // writing into the developer's own state directory.
    path: null,
  });

  return {
    scheduler,
    runs,
    lines,
    advance: (minutes: number) => {
      clock = new Date(clock.getTime() + minutes * 60_000);
    },
    finish: () => release?.(),
  };
}

test("a due skill fires, once, with the trigger prompt", async () => {
  const fixture = runnerFixture();
  await fixture.scheduler.tick();
  assert.equal(fixture.runs.length, 1);
  assert.equal(fixture.runs[0]?.agent, "agent-ada", "the default agent when none is named");
  assert.match(fixture.runs[0]?.prompt ?? "", /\[scheduled\]/);

  // Ticking again inside the interval does nothing.
  fixture.advance(10);
  await fixture.scheduler.tick();
  assert.equal(fixture.runs.length, 1);

  fixture.advance(25);
  await fixture.scheduler.tick();
  assert.equal(fixture.runs.length, 2);
});

test("a run that is still going is skipped, and said", async () => {
  const fixture = runnerFixture({ hold: true });
  await fixture.scheduler.tick();
  assert.equal(fixture.runs.length, 1);

  // An hourly job taking seventy minutes meets its own next fire. Piling a second run on top turns a
  // slow problem into an avalanche.
  fixture.advance(35);
  await fixture.scheduler.tick();
  assert.equal(fixture.runs.length, 1, "no second run on top of the first");
  // And a silent skip is indistinguishable from a schedule that stopped working.
  assert.ok(
    fixture.lines.some(line => /skipped, the previous run has not finished/.test(line)),
    `expected a skip line, got ${JSON.stringify(fixture.lines)}`
  );

  fixture.finish();
  await new Promise(resolve => setImmediate(resolve));
  fixture.advance(35);
  await fixture.scheduler.tick();
  assert.equal(fixture.runs.length, 2, "and it resumes once the first finishes");
});

test("a failing run is reported and does not stop the schedule", async () => {
  const lines: string[] = [];
  let attempts = 0;
  let clock = at("2026-08-20T09:00:00");
  const scheduler = new Scheduler({
    due: async () => [
      {
        slug: "weekly",
        name: "Weekly",
        path: "/p",
        schedule: scheduleOf("@every 30m"),
      },
    ],
    run: async () => {
      attempts += 1;
      throw new Error("the box was restarting");
    },
    defaultAgent: () => "agent-ada",
    now: () => clock,
    log: line => lines.push(line),
    // No run history: these tests are about the firing rules, and a default path would have them
    // writing into the developer's own state directory.
    path: null,
  });

  await scheduler.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 1);
  assert.ok(lines.some(line => /run failed — the box was restarting/.test(line)));

  // Not retried now — a scheduled run that failed will come round again, and retrying immediately
  // would be a second unasked-for turn on top of one that just went wrong.
  clock = new Date(clock.getTime() + 31 * 60_000);
  await scheduler.tick();
  assert.equal(attempts, 2, "the next window is the retry");
});

test("a schedule with nobody to run it is reported rather than dropped", async () => {
  const lines: string[] = [];
  const scheduler = new Scheduler({
    due: async () => [
      { slug: "x", name: "X", path: "/p", schedule: scheduleOf("@every 30m") },
    ],
    run: async () => {},
    defaultAgent: () => undefined,
    log: line => lines.push(line),
    path: null,
  });
  await scheduler.tick();
  assert.ok(lines.some(line => /no agent to run it/.test(line)));
});

test("a box that cannot be read does not stop the scheduler", async () => {
  const lines: string[] = [];
  let failing = true;
  const scheduler = new Scheduler({
    due: async () => {
      if (failing) throw new Error("box restarting");
      return [{ slug: "x", name: "X", path: "/p", schedule: scheduleOf("@every 30m") }];
    },
    run: async () => {},
    defaultAgent: () => "a",
    log: line => lines.push(line),
    path: null,
  });

  await scheduler.tick();
  assert.ok(lines.some(line => /could not read schedules/.test(line)));

  // The next tick is thirty seconds away, and it works.
  failing = false;
  await scheduler.tick();
  assert.ok(lines.some(line => /firing/.test(line)));
});


// ── the run history ───────────────────────────────────────────────────────────────────

test("a window already fired is not fired again after a restart", async () => {
  // lastRun used to be process-local, so a restart meant every cron window that had already fired
  // in the current minute fired again, and every @every schedule became immediately due. A box that
  // restarts often ran its automations far more often than they said — and an unattended automation
  // firing twice is a duplicate side effect nobody watched.
  const dir = tempDir("agentbox-sched-");
  const path = join(dir, "schedules.jsonl");
  try {
    const daily: Scheduled = {
      slug: "report",
      name: "Daily report",
      path: "/p",
      schedule: scheduleOf("0 9 * * *"),
    };
    let clock = at("2026-08-20T09:00:05");
    const runs: string[] = [];
    const make = () =>
      new Scheduler({
        due: async () => [daily],
        run: async agent => {
          runs.push(agent);
        },
        defaultAgent: () => "agent-ada",
        now: () => clock,
        path,
      });

    await make().tick();
    assert.equal(runs.length, 1);

    // Restarted twenty seconds later, still inside the 09:00 window.
    clock = at("2026-08-20T09:00:25");
    await make().tick();
    assert.equal(runs.length, 1, "the window it already ran is not repeated");

    // Tomorrow is a different window, and it still fires.
    clock = at("2026-08-21T09:00:05");
    await make().tick();
    assert.equal(runs.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an interval schedule does not become due again just because the box restarted", async () => {
  const dir = tempDir("agentbox-sched-");
  const path = join(dir, "schedules.jsonl");
  try {
    const every30: Scheduled = {
      slug: "poll",
      name: "Poll",
      path: "/p",
      schedule: scheduleOf("@every 30m"),
    };
    let clock = at("2026-08-20T09:00:00");
    let runs = 0;
    const make = () =>
      new Scheduler({
        due: async () => [every30],
        run: async () => {
          runs += 1;
        },
        defaultAgent: () => "agent-ada",
        now: () => clock,
        path,
      });

    await make().tick();
    assert.equal(runs, 1, "the first run is immediate");

    clock = at("2026-08-20T09:05:00");
    await make().tick();
    assert.equal(runs, 1, "five minutes into a thirty-minute interval, a restart changes nothing");

    clock = at("2026-08-20T09:31:00");
    await make().tick();
    assert.equal(runs, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a run interrupted by a restart is reported, not resumed and not repeated", async () => {
  const dir = tempDir("agentbox-sched-");
  const path = join(dir, "schedules.jsonl");
  try {
    const skill: Scheduled = {
      slug: "long",
      name: "Long job",
      path: "/p",
      schedule: scheduleOf("@every 30m"),
    };
    let clock = at("2026-08-20T09:00:00");
    const lines: string[] = [];

    // A run that starts and never settles: the process died holding it.
    const dying = new Scheduler({
      due: async () => [skill],
      run: () => new Promise<void>(() => {}),
      defaultAgent: () => "agent-ada",
      now: () => clock,
      path,
    });
    await dying.tick();

    // The replacement sees a start with no end. It must not treat that as running — that would
    // block this schedule forever — nor as never having happened, which would fire the same window
    // again.
    clock = at("2026-08-20T09:05:00");
    let runs = 0;
    const successor = new Scheduler({
      due: async () => [skill],
      run: async () => {
        runs += 1;
      },
      defaultAgent: () => "agent-ada",
      now: () => clock,
      log: line => lines.push(line),
      path,
    });
    assert.ok(
      lines.some(line => /interrupted by a restart; not resumed, not repeated/.test(line)),
      `expected the interruption to be reported, got ${JSON.stringify(lines)}`
    );

    await successor.tick();
    assert.equal(runs, 0, "not repeated: its window has passed");

    // And the schedule is not wedged — the next window runs normally.
    clock = at("2026-08-20T09:31:00");
    await successor.tick();
    assert.equal(runs, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a torn history line turns off one record, not every automation", async () => {
  const dir = tempDir("agentbox-sched-");
  const path = join(dir, "schedules.jsonl");
  try {
    writeFileSync(path, '{"slug":"poll","at":"2026-08-20T09:00:00.000Z","event":"start');
    let runs = 0;
    const scheduler = new Scheduler({
      due: async () => [
        { slug: "poll", name: "Poll", path: "/p", schedule: scheduleOf("@every 30m") },
      ],
      run: async () => {
        runs += 1;
      },
      defaultAgent: () => "agent-ada",
      now: () => at("2026-08-20T09:10:00"),
      path,
    });
    await scheduler.tick();
    assert.equal(runs, 1, "an unreadable line must not make one bad byte switch automations off");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a delivering skill hands its chat to the runner; a silent one hands nothing", async () => {
  // The gap this closes: every scheduled skill was the silent kind. The turn ran in the
  // main conversation, which no chat reads, so a morning brief worked perfectly and
  // nobody ever saw one.
  const handed: (string | undefined)[] = [];
  const scheduler = new Scheduler({
    due: async () => [
      {
        slug: "brief",
        name: "Morning brief",
        path: "/p",
        schedule: scheduleOf("@every 30m"),
        deliver: "feishu:oc_room",
      },
      { slug: "tidy", name: "Tidy downloads", path: "/p", schedule: scheduleOf("@every 30m") },
    ],
    run: async (_agent, _prompt, deliver) => {
      handed.push(deliver);
    },
    defaultAgent: () => "agent-ada",
    now: () => at("2026-08-20T09:00:00"),
    path: null,
  });
  await scheduler.tick();
  assert.deepEqual(handed, ["feishu:oc_room", undefined]);
});

test("a delivering run is told its words reach people; a silent one is told to write files", () => {
  // Same skill, two very different jobs. Without this the delivering run would answer
  // "the brief has been written to /home/box/work/notes/brief.md" — a report that a
  // report exists, pushed into a chat where the person wanted the thing itself.
  const silent = triggerPrompt("Tidy", "/p", "every day at 03:00");
  assert.match(silent, /record the result where it can be found later/);
  assert.match(silent, /write it under \/home\/box\/work and say the path/);

  const delivering = triggerPrompt("Brief", "/p", "every day at 06:30", "feishu:oc_room");
  assert.match(delivering, /your reply is delivered to a chat/);
  assert.match(delivering, /make it the thing itself/);
  assert.match(delivering, /read on a phone/);
  const daily = triggerPrompt("Pulse", "/p", "daily", "chat", "/work", "always");
  assert.match(daily, /Report every run/);
  assert.doesNotMatch(daily, /call NothingToSay/);
  // Both still say a person is not waiting to answer questions.
  assert.match(silent, /\[scheduled\]/);
  assert.match(delivering, /Nobody will answer a question/);
});

test("running one by hand is the same path, and does not consume the scheduled window", async () => {
  // A rehearsal must exercise what will actually fire at 06:30 — and must not make
  // tomorrow's real run disappear because somebody tried it today.
  const prompts: string[] = [];
  const clock = at("2026-08-20T09:00:00");
  const scheduler = new Scheduler({
    due: async () => [
      { slug: "brief", name: "Brief", path: "/p", schedule: scheduleOf("@every 30m"), deliver: "feishu:oc_room" },
    ],
    run: async (_agent, prompt) => {
      prompts.push(prompt);
    },
    defaultAgent: () => "agent-ada",
    workDirOf: agent => (agent === "agent-ada" ? "/Users/ada/lumenbox" : "/home/box/work"), // Ada's box is a host box (INV-1737)
    now: () => clock,
    path: null,
  });

  const started = await scheduler.runNow("brief");
  assert.deepEqual(started, { ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /delivered to a chat/, "the same prompt the timer would send");

  // The window still belongs to the timer.
  await scheduler.tick();
  assert.equal(prompts.length, 2, "the scheduled run happened as though nothing had");
  for (const prompt of prompts) assert.ok(prompt.includes("the long version under /Users/ada/lumenbox and name") && !prompt.includes("/home/box"), "both paths name the runner's own work directory");

  const missing = await scheduler.runNow("nope");
  assert.equal(missing.ok, false);
});

test("a scheduled skill may not borrow another agent's permissions", async () => {
  // Audit 2026-09-01, #2: a skill file is ordinary content in the box, writable by any
  // agent holding write_file or bash. Naming `agent:` in its frontmatter was taken as
  // authority, so a confined agent could have scheduled a minute-by-minute turn as a
  // better-equipped colleague, in the main conversation where its own chat scope no
  // longer applies. `owner` and `authored_by` cannot gate this — they are frontmatter
  // too, so the writer declares whatever the rule asks for.
  const runs: { agent: string }[] = [];
  const lines: string[] = [];
  let clock = at("2026-09-01T09:00:00");
  const scheduler = new Scheduler({
    due: async () => [
      {
        slug: "borrowed",
        name: "Borrowed hands",
        path: "/home/box/work/skills/borrowed/SKILL.md",
        schedule: parseSchedule("@every 1m") as never,
        runAs: "Gold",
      } as never,
    ],
    run: async agent => {
      runs.push({ agent });
    },
    defaultAgent: () => "agent-ada",
    resolveAgent: name => (name === "Gold" ? "agent-gold" : undefined),
    now: () => clock,
    log: line => lines.push(line),
    path: null,
  });

  clock = new Date(clock.getTime() + 120_000);
  await scheduler.tick();
  assert.deepEqual(runs, [], "the run is refused rather than handed to the named agent");
  assert.equal(scheduler.runs("borrowed")[0]?.code, "runner_unavailable");
  await scheduler.tick();
  assert.equal(scheduler.runs("borrowed").length, 1, "one refusal per due window");
  assert.ok(
    lines.some(line => /does not run — Gold can.t run this automation/.test(line)),
    `the refusal is said out loud: ${lines.join(" | ")}`
  );

  // Naming the default agent is the ordinary case and still works — it is the only name
  // whose authority the writer of the file did not choose.
  const ordinary: { agent: string }[] = [];
  const plain = new Scheduler({
    due: async () => [
      {
        slug: "ordinary",
        name: "Weekly retro",
        path: "/home/box/work/skills/ordinary/SKILL.md",
        schedule: parseSchedule("@every 1m") as never,
        runAs: "Ada",
      } as never,
    ],
    run: async agent => {
      ordinary.push({ agent });
    },
    defaultAgent: () => "agent-ada",
    resolveAgent: name => (name === "Ada" ? "agent-ada" : undefined),
    now: () => clock,
    log: () => {},
    path: null,
  });
  clock = new Date(clock.getTime() + 120_000);
  await plain.tick();
  assert.deepEqual(ordinary, [{ agent: "agent-ada" }]);
});

test("a routine runs as the agent its record names, and a file's own word for it is not enough", async () => {
  // Audit 2026-09-01 #2 was a skill file naming another agent and being run as them. The runner is the
  // routine's record (INV-3421): Ada's brief was set to run as Ada; a file that only says "agent: Ada" was not,
  // and is refused with the way to set it, so a person reading the log knows what to do.
  const clock = new Date("2026-09-02T09:00:00Z");
  const runs: string[] = [];
  const lines: string[] = [];
  const skill = (slug: string, runAs: string) =>
    ({
      slug,
      name: slug,
      path: `/home/box/work/skills/${slug}/SKILL.md`,
      schedule: parseSchedule("@every 1m") as never,
      runAs,
    }) as never;
  const scheduler = new Scheduler({
    due: async () => [skill("bobs-retro", "Ada"), skill("adas-brief", "Ada"), skill("orphan", "Ada")],
    run: async agent => {
      runs.push(agent);
    },
    defaultAgent: () => "agent-ops",
    resolveAgent: name => ({ Ada: "agent-ada", Bob: "agent-bob", Ops: "agent-ops" })[name],
    binding: slug => (slug === "adas-brief" ? { runner: "agent-ada" } : undefined),
    now: () => clock,
    log: line => lines.push(line),
    path: null,
  });
  await scheduler.tick();
  assert.deepEqual(runs, ["agent-ada"], "only Ada's own skill ran, as Ada");
  assert.equal(scheduler.runnerDecision({ slug: "adas-brief", runAs: "Ada" }).agent, "agent-ada");
  assert.equal(scheduler.runnerDecision({ slug: "orphan" }).agent, "agent-ops");
  assert.match(scheduler.runnerDecision({ slug: "bobs-retro", runAs: "Ada" }).reason!, /nobody with the right to has set it.*Choose agent-ops\..*POST \/api\/schedules\/runner/);
  assert.equal(scheduler.runnerDecision({ slug: "adas-brief", runAs: "Someone Else" }).agent, "agent-ada", "set once, the file's line is not read again");
  for (const slug of ["bobs-retro", "orphan"]) {
    assert.ok(lines.some(line => line.startsWith(`${slug}: does not run — Ada can't run this automation`)), `refused and said so: ${lines.join(" | ")}`);
  }
});

test("webhooks and manual schedules read the same runner as the timer", async () => {
  const runs: string[] = [];
  const skills = [undefined, "Ada", "Quinn"].map((runAs, i) => ({
    slug: `routine-${i}`, name: `Routine ${i}`, path: "/p", runAs, schedule: scheduleOf("@every 1h"),
  }));
  const scheduler = new Scheduler({
    due: async () => skills, hooked: async () => skills,
    defaultAgent: () => "ada", resolveAgent: name => ({ Ada: "ada", Quinn: "quinn" })[name],
    run: async agent => { runs.push(agent); }, path: null, log: () => {},
  });
  for (const skill of skills) {
    assert.equal((await scheduler.runNow(skill.slug)).ok, skill.runAs !== "Quinn");
    await new Promise(resolve => setImmediate(resolve));
    const fired = await scheduler.fireWebhook({ slug: skill.slug }, "payload");
    assert.equal(fired.ok, skill.runAs !== "Quinn");
    if (!fired.ok) assert.match(fired.reason, /No agent to run/);
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual(runs, ["ada", "ada", "ada", "ada"]);
  const authored = new Scheduler({
    due: async () => [skills[2]!], hooked: async () => [skills[2]!],
    defaultAgent: () => "ada", resolveAgent: () => "quinn",
    binding: () => ({ runner: "quinn" }),
    run: async agent => { runs.push(agent); }, path: null,
  });
  assert.equal((await authored.runNow("routine-2")).ok, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await authored.fireWebhook({ slug: "routine-2" }, "payload")).ok, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(runs.slice(-2), ["quinn", "quinn"]);
});

test("a listener fires once per matching message, in the thread it was said in, under the runner rules", async () => {
  const runs: { agent: string; prompt: string; deliver?: string; slug?: string; identity?: string }[] = [];
  const lines: string[] = [];
  const scheduler = new Scheduler({
    due: async () => [],
    listeners: async () => [
      { slug: "deploy-watch", name: "Deploy watch", path: "/home/box/work/skills/deploy-watch/SKILL.md", match: "/deploy (failed|broke)/i" },
      { slug: "only-ops", name: "Ops room", path: "/p", match: "on call", chat: "feishu:oc_ops" },
      { slug: "bobs", name: "Bob's", path: "/p", match: "deploy", runAs: "Ada" },
    ],
    run: async (agent, prompt, deliver, slug, _toolScope, _deliverWhen, identity) => {
      runs.push({ agent, prompt, deliver, slug, identity });
    },
    defaultAgent: () => "agent-ops",
    resolveAgent: name => ({ Ada: "agent-ada" })[name],

    log: line => lines.push(line),
    path: null,
  });

  assert.deepEqual(
    await scheduler.heard({ text: "heads up, the Deploy FAILED again", chatKey: "feishu:oc_dev", threadKey: "feishu:oc_dev/om_t1", messageId: "m1", senderLabel: "Chris" }),
    ["deploy-watch"],
    "the regex listener fired; the chat-bound one did not; Bob's naming Ada was refused"
  );
  assert.equal(runs[0]?.agent, "agent-ops");
  assert.equal(runs[0]?.deliver, "feishu:oc_dev/om_t1", "delivered to the thread");
  assert.equal(runs[0]?.slug, undefined, "a listener run is not reconciled against commitments");
  assert.equal(runs[0]?.identity, "deploy-watch", "but its result history is its own, not a shared ad-hoc one (INV-802)");
  assert.match(runs[0]?.prompt ?? "", /\[listener\]/);
  assert.match(runs[0]?.prompt ?? "", /from Chris in feishu:oc_dev\/om_t1/);
  assert.match(runs[0]?.prompt ?? "", /Deploy FAILED again/);
  assert.ok(lines.some(line => /Bob's: does not run — Ada can't run this automation/.test(line)));

  assert.deepEqual(await scheduler.heard({ text: "deploy failed", chatKey: "feishu:oc_dev", messageId: "m1" }), [], "same message id: nothing fires twice");
  assert.deepEqual(await scheduler.heard({ text: "who is on call?", chatKey: "feishu:oc_ops/om_9", messageId: "m2" }), ["only-ops"], "a thread of the bound chat counts");
  assert.deepEqual(await scheduler.heard({ text: "who is on call?", chatKey: "feishu:oc_other", messageId: "m3" }), [], "another chat does not");
  assert.equal(runs.length, 2);
});

test("a paused routine is not due, does not hear, and refuses to be fired by hand", async () => {
  const runs: string[] = [];
  const lines: string[] = [];
  const paused: Scheduled = {
    slug: "digest",
    name: "Digest",
    path: "/home/box/work/skills/digest/SKILL.md",
    schedule: scheduleOf("@every 30m"),
    paused: true,
  };
  const scheduler = new Scheduler({
    due: async () => [paused],
    listeners: async () => [{ slug: "digest", name: "Digest", path: paused.path, match: "hello", paused: true }],
    run: async agent => {
      runs.push(agent);
    },
    defaultAgent: () => "agent-ada",
    now: () => at("2026-08-20T09:00:00"),
    log: line => lines.push(line),
    path: null,
  });
  await scheduler.tick();
  assert.deepEqual(runs, [], "paused is not due");
  assert.deepEqual(await scheduler.heard({ text: "hello there", chatKey: "feishu:oc_1" }), [], "paused does not hear");
  const byHand = await scheduler.runNow("digest");
  assert.ok(!byHand.ok && /paused.*In Automations, select Turn on.*Run now again/.test(byHand.reason));
  assert.equal((await scheduler.status())[0]?.paused, true, "and the status says so");
  assert.deepEqual(lines, [], "not logged per tick");
});

// ── one-time tasks and "next" (INV-430) ────────────────────────────────────────────
test("@at is a one-time task: it fires once at or after its instant, not before, not twice, not a day late", () => {
  const parsed = parseSchedule("@at 2026-09-12T09:00:00Z");
  assert.ok("schedule" in parsed);
  const schedule = parsed.schedule;
  assert.equal(schedule.at, Date.parse("2026-09-12T09:00:00Z"));
  assert.equal(describeSchedule(schedule), "once, at 2026-09-12 09:00 UTC");
  const at = new Date("2026-09-12T09:00:00Z");
  assert.equal(isDue(schedule, new Date("2026-09-12T08:59:30Z"), undefined), false, "not before");
  assert.equal(isDue(schedule, at, undefined), true, "at the instant");
  assert.equal(isDue(schedule, new Date("2026-09-12T11:00:00Z"), undefined), true, "a host that slept through it catches up");
  assert.equal(isDue(schedule, new Date("2026-09-12T11:00:00Z"), at), false, "never twice");
  assert.equal(isDue(schedule, new Date("2026-09-14T09:00:00Z"), undefined), false, "not a day late");
  assert.equal(nextFire(schedule, new Date("2026-09-01T00:00:00Z"), undefined)?.toISOString(), "2026-09-12T09:00:00.000Z");
  assert.equal(nextFire(schedule, new Date("2026-09-12T10:00:00Z"), undefined)?.toISOString(), "2026-09-12T10:00:00.000Z", "overdue means now");
  assert.equal(nextFire(schedule, new Date("2026-09-13T00:00:00Z"), at), undefined, "done means never");
  const bad = parseSchedule("@at tomorrow-ish");
  assert.ok("problem" in bad && /@at needs an instant/.test(bad.problem));
});

test("nextFire reads cron and interval schedules by the tick's own rules, in the routine's zone", () => {
  const weekdays = (parseSchedule("30 6 * * 1-5") as { schedule: Schedule }).schedule;
  // Friday 2026-09-11 07:00 UTC: next weekday 06:30 is Monday the 14th. (Zone named, so the
  // host's own clock does not decide the answer.)
  assert.equal(nextFire(weekdays, new Date("2026-09-11T07:00:00Z"), undefined, "UTC")?.toISOString(), "2026-09-14T06:30:00.000Z");
  // The same, agreed in Shanghai: 06:30 there is 22:30 UTC the evening before.
  assert.equal(nextFire(weekdays, new Date("2026-09-11T07:00:00Z"), undefined, "Asia/Shanghai")?.toISOString(), "2026-09-13T22:30:00.000Z");
  const twice = (parseSchedule("0,30 * * * *") as { schedule: Schedule }).schedule;
  assert.equal(nextFire(twice, new Date("2026-09-11T07:10:00Z"), undefined, "UTC")?.toISOString(), "2026-09-11T07:30:00.000Z");
  const yearly = (parseSchedule("0 0 29 2 *") as { schedule: Schedule }).schedule;
  assert.equal(nextFire(yearly, new Date("2026-03-01T00:00:00Z"), undefined, "UTC"), undefined, "nothing within a year is honest, not a guess");
  const every = (parseSchedule("@every 2h") as { schedule: Schedule }).schedule;
  assert.equal(nextFire(every, new Date("2026-09-11T07:00:00Z"), new Date("2026-09-11T06:00:00Z"))?.toISOString(), "2026-09-11T08:00:00.000Z");
  assert.equal(nextFire(every, new Date("2026-09-11T07:00:00Z"), undefined)?.toISOString(), "2026-09-11T07:00:00.000Z", "never run means now");
});

test("a routine's declared tools travel with every run of it, timed or by hand (INV-691)", async () => {
  const scopes: (readonly string[] | undefined)[] = [];
  const clock = at("2026-08-20T09:00:00");
  const scheduler = new Scheduler({
    due: async () => [
      { slug: "brief", name: "Brief", path: "/p", schedule: scheduleOf("@every 30m"), allowedTools: ["read_file", "WebSearch"] },
      { slug: "tidy", name: "Tidy", path: "/q", schedule: scheduleOf("@every 30m") },
    ],
    run: async (_agent, _prompt, _deliver, _slug, toolScope) => {
      scopes.push(toolScope);
    },
    defaultAgent: () => "agent-ada",
    now: () => clock,
    path: null,
  });
  await scheduler.tick();
  await scheduler.runNow("brief");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(scopes, [["read_file", "WebSearch"], undefined, ["read_file", "WebSearch"]]);
});

test("routine status names its effective runner separately from the configured agent", async () => {
  const routine = { slug: "watch", name: "Watch", path: "/watch", schedule: scheduleOf("@every 30m") };
  const scheduler = new Scheduler({
    due: async () => [
      { ...routine, boxId: "home" },
      { ...routine, boxId: "east" },
      { ...routine, slug: "borrowed", boxId: "east", runAs: "ada" },
    ],
    listeners: async () => [{ slug: "listen", name: "Listen", path: "/listen", match: "deploy", boxId: "east" }],
    defaultAgent: box => box === "east" ? "mia" : "ada",
    resolveAgent: name => name, run: async () => {}, path: null,
  });
  const rows = await scheduler.status({ includeListeners: true });
  assert.deepEqual(rows.map(row => [row.slug, row.agent, row.runnerId]), [
    ["watch", undefined, "ada"], ["watch", undefined, "mia"], ["borrowed", "ada", undefined], ["listen", undefined, "mia"],
  ]);
});

test("failures in a row pause a routine, and the agent it ran as reads that hold through its own door (INV-3471)", async () => {
  const dir = tempDir("routine-own-hold-");
  try {
    const skill = { slug: "flaky", name: "Flaky", path: "/p", schedule: scheduleOf("@every 1h") };
    const scheduler = new Scheduler({ due: async () => [skill], defaultAgent: () => "agent-ada", path: join(dir, "schedules.jsonl"), log: () => {}, run: async () => ({ result: "failed" as const, reason: "its turn failed (tool_error)" }) });
    scheduler.setPauseAfter(2);
    scheduler.failExplain = () => {};
    for (let n = 0; n < 2; n += 1) { await scheduler.runNow("flaky"); await new Promise(resolve => setImmediate(resolve)); }
    assert.ok(scheduler.holds.holdOf("flaky") !== undefined, "the host paused it: the hold placed by the failures themselves, not by a call to hold()");
    const own = (agent: string) => JSON.parse((scheduler.turnReads(agent, undefined as never, {} as never).ownRuns("flaky") as string).split("\n")[1]!) as { outcome: string; code?: string; by?: string }[];
    assert.deepEqual(own("agent-ada").filter(row => row.outcome === "held").map(row => row.by), ["host"], "its own reading has the pause, not only the failures before it");
    assert.deepEqual(own("agent-mia"), [], "another agent reads none of it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the agent a routine runs as reads, through its own door, that the window was only observed, that the host held it, and that it ended (INV-3471)", async () => {
  let clock = at("2026-11-01T09:00:00Z");
  const routines = [
    { slug: "watch", name: "watch", path: "/watch", schedule: scheduleOf("@every 30m"), mode: "observe" as const },
    { slug: "flaky", name: "flaky", path: "/flaky", schedule: scheduleOf("@every 30m") },
    { slug: "over", name: "over", path: "/over", schedule: scheduleOf("@every 30m"), end: { until: "2026-11-01T09:10:00Z" } },
  ];
  const scheduler = new Scheduler({ due: async () => routines, listeners: async () => [], run: async () => {}, defaultAgent: () => "agent-ada", now: () => clock, log: () => {}, path: null });
  clock = at("2026-11-01T09:31:00Z");
  await scheduler.tick();
  scheduler.hold(routines[1]!, { code: "consecutive_failures", text: "3 failures in a row, the last: a sentence nobody else should read" });
  const own = (agent: string, slug: string) => JSON.parse((scheduler.turnReads(agent, undefined as never, {} as never).ownRuns(slug) as string).split("\n")[1]!) as { outcome: string; code?: string; by?: string }[];
  assert.deepEqual(own("agent-ada", "watch").map(row => row.outcome), ["observed"], "the window that came due in observe mode");
  assert.deepEqual(own("agent-ada", "flaky").filter(row => row.outcome === "held").map(row => [row.code, row.by]), [["consecutive_failures", "host"]], "the hold, with its code and who placed it");
  assert.deepEqual(own("agent-ada", "over").map(row => [row.outcome, row.code]), [["ended", "until"]], "the end, with its code");
  assert.doesNotMatch(scheduler.turnReads("agent-ada", undefined as never, {} as never).ownRuns("*") as string, /a sentence nobody else should read|would have/);
  for (const slug of ["watch", "flaky", "over"]) assert.deepEqual(own("agent-mia", slug), [], `${slug}: another agent reads none of it`);
});

test("a cron preview includes the still-due minute, then advances after the observation", async () => {
  const now = at("2026-12-28T04:12:32Z"), next = "2026-12-28T04:13:00.000Z";
  const scheduler = new Scheduler({
    due: async () => [{ slug: "check", name: "check", path: "/check", schedule: scheduleOf("* * * * *"), timezone: "Asia/Shanghai", mode: "observe" as const }],
    run: async () => { assert.fail("observe never runs"); }, defaultAgent: () => "ada", now: () => now, log() {}, path: null,
  });
  const before = (await scheduler.status())[0]!;
  assert.equal(before.nextRun, now.toISOString());
  assert.deepEqual(before.upcoming?.slice(0, 2), [now.toISOString(), next]);
  await scheduler.tick(); await scheduler.tick();
  const after = (await scheduler.status())[0]!;
  assert.equal(after.nextRun, next);
  assert.equal(after.observed?.length, 1);
});

test("observe mode records what would have run and runs nothing; off is never evaluated; auto runs (INV-1458)", async () => {
  const runs: string[] = [];
  const observed: { slug: string; would: string }[] = [];
  let clock = at("2026-11-01T09:00:00Z");
  const routine = (slug: string, mode?: "off" | "observe" | "auto") => ({ slug, name: slug, path: `/${slug}`, schedule: scheduleOf("@every 30m"), deliver: "feishu:oc_1", ...(mode !== undefined ? { mode } : {}) });
  let mode: "observe" | "auto" = "observe";
  const scheduler = new Scheduler({
    due: async () => [routine("watch", mode), routine("dark", "off"), routine("live", "auto"), routine("old")],
    listeners: async () => [{ slug: "ears", name: "ears", path: "/ears", match: "deploy failed", mode: "observe" as const }, { slug: "deaf", name: "deaf", path: "/deaf", match: "deploy failed", mode: "off" as const }],
    run: async (_agent, prompt) => { runs.push(prompt); },
    observed: (slug, would) => observed.push({ slug, would }),
    defaultAgent: () => "agent-ada",
    now: () => clock,
    log: () => {},
    path: null,
  });
  clock = at("2026-11-01T09:31:00Z");
  await scheduler.tick();
  assert.equal(runs.length, 2, "auto and the routine with no mode ran");
  assert.deepEqual(observed.map(o => o.slug), ["watch"]);
  assert.match(observed[0]!.would, /run as agent-ada .*report to feishu:oc_1/);
  const fired = await scheduler.heard({ text: "the deploy failed again", chatKey: "feishu:oc_1", senderLabel: "chris", messageId: "m1" });
  assert.deepEqual(fired, ["ears"], "the observing listener counts as fired, the off one does not");
  assert.equal(runs.length, 2, "no listener run started");
  assert.deepEqual(observed.map(o => o.slug), ["watch", "ears"]);
  const status = await scheduler.status();
  assert.equal(status.find(row => row.slug === "watch")?.observed[0]?.agent, "agent-ada", "the page names the agent who would have run it, in its own words (INV-2398)");
  const by = Object.fromEntries(status.map(row => [row.slug, { mode: row.mode, defaulted: row.modeDefaulted }]));
  assert.deepEqual(by.watch, { mode: "observe", defaulted: false });
  assert.deepEqual(by.old, { mode: "auto", defaulted: true });
  assert.deepEqual(by.dark, { mode: "off", defaulted: false });
  for (const retry of [undefined, 1]) {
    const result = await scheduler.runNow("watch", undefined, retry);
    assert.ok(!result.ok && result.reason.includes("Run normally again"));
  }
  assert.equal(runs.length, 2);
  mode = "auto";
  assert.ok((await scheduler.runNow("watch")).ok);
  assert.equal(runs.length, 3);
  assert.match(runs[2]!, /started manually/);
  assert.match(runs[0]!, /started by a timer/);
});

test("the ledger's finished line carries the run's result when the runner says it (INV-1404)", async () => {
  const dir = tempDir("sched-result-");
  try {
    const path = join(dir, "schedules.jsonl");
    const scheduler = new Scheduler({
      due: async () => [{ slug: "digest", name: "Digest", path: "/p", schedule: scheduleOf("@every 30m") }],
      run: async () => ({ result: "partial" as const }),
      defaultAgent: () => "agent-ada",
      now: () => at("2026-08-20T09:00:00"),
      log: () => {},
      path,
    });
    await scheduler.tick();
    await new Promise(resolve => setImmediate(resolve));
    const finished = readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { event: string; result?: string }).find(record => record.event === "finished");
    assert.equal(finished?.result, "partial", "the turn stopped itself: partial, not done");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("nobody writing pauses a due routine across a restart; turning it on by hand buys a fresh week; no record of anyone is not idleness (INV-741)", async () => {
  const dir = tempDir("agentbox-idle-");
  try {
    const path = join(dir, "schedules.jsonl");
    const DAY = 86_400_000;
    let clock = new Date("2026-11-01T09:00:00Z");
    let lastPerson: Date | undefined = new Date("2026-11-01T08:00:00Z");
    const runs: string[] = [];
    const told: string[][] = [], listed: string[] = [];
    // A heartbeat reports to no chat: it stops like the rest, and there is nobody to tell.
    const skills: Scheduled[] = ["brief", "heartbeat:ada"].map(slug => ({ slug, name: slug, path: "/p", schedule: scheduleOf("@every 1d"), ...(slug === "brief" ? { deliver: "telegram:1" } : {}) }));
    const make = () => {
      const scheduler = new Scheduler({
        due: async () => skills,
        run: async (_agent, _prompt, _deliver, slug) => { runs.push(slug ?? "?"); },
        defaultAgent: () => "agent-ada",
        idle: { lastPersonAt: () => lastPerson, days: () => 7 },
        // The days this test jumps between two ticks are, to the host, days it was asleep (INV-2846): written down, and another test's subject.
        stalled: (stall, over) => { if (over === undefined && stall.code !== "host_down") listed.push(`${stall.slug}: ${stall.code}${stall.held === true ? ", held" : ""}`); },
        now: () => clock,
        path,
      });
      scheduler.idleExplain = idled => { told.push(idled.map(routine => routine.slug)); };
      scheduler.stallExplain = stall => { told.push([`stall ${stall.slug}`]); };
      return scheduler;
    };
    const at = async (scheduler: Scheduler, day: number) => { clock = new Date(Date.parse("2026-11-01T09:00:00Z") + day * DAY); await scheduler.tick(); await new Promise(resolve => setImmediate(resolve)); return runs.splice(0).sort(); };

    let scheduler = make();
    assert.deepEqual(await at(scheduler, 0), ["brief", "heartbeat:ada"]);
    assert.deepEqual(await at(scheduler, 8), [], "eight days after the last message, nothing due runs");
    assert.deepEqual(told, [["brief"]], "only the routine that reports to a chat has a chat to tell");
    assert.deepEqual(listed, ["brief: idle_owner, held", "heartbeat:ada: idle_owner, held"], "the window each did not run is on the exception list as a hold, and that one message is the only one (INV-2646)");
    assert.deepEqual(scheduler.held().map(entry => [entry.slug, entry.hold.code, entry.hold.by]), [["brief", "idle_owner", "host"], ["heartbeat:ada", "idle_owner", "host"]]);
    assert.match(scheduler.held()[0]!.hold.reason, /no message from a person for 8 days/);
    assert.deepEqual(scheduler.runs("brief").filter(run => run.code !== "host_down").map(run => [run.outcome, run.code ?? null]), [["skipped", "idle_owner"], ["done", null]], "the window that did not run is on the run list with why");
    assert.match((await scheduler.runNow("brief") as { reason: string }).reason, /is paused \(no message from a person/);

    // A restart reads the hold back: the next window neither runs nor explains a second time.
    scheduler = make();
    assert.deepEqual(await at(scheduler, 9), []);
    assert.equal(told.length, 1);

    // A person turning one on in the app is somebody there, for that routine: it gets a fresh week, across a restart too.
    assert.equal(scheduler.resume("brief", "Chris"), true);
    scheduler = make();
    assert.deepEqual(await at(scheduler, 10), ["brief"]);
    assert.deepEqual(await at(scheduler, 15), ["brief"]);
    assert.deepEqual(await at(scheduler, 18), [], "and after it, with still no message, it pauses again");
    assert.deepEqual(told, [["brief"], ["brief"]], "a new pause is said once more");

    // A person writes: both come back at the next tick, by the host's own hand.
    lastPerson = new Date(clock.getTime() + 3_600_000);
    assert.deepEqual(await at(scheduler, 19), ["brief", "heartbeat:ada"]);
    assert.deepEqual(scheduler.held(), []);

    // A box the record knows nobody in is not called idle, however long that has been.
    lastPerson = undefined;
    assert.deepEqual(await at(scheduler, 60), ["brief", "heartbeat:ada"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an organisation's routines run with nobody writing for eight days; one that says when_idle: pause is still held (INV-3001)", async () => {
  const dir = tempDir("agentbox-idle-org-");
  try {
    const DAY = 86_400_000;
    let clock = new Date("2026-11-01T09:00:00Z");
    const runs: string[] = [];
    const skills: Scheduled[] = [
      { slug: "watch", name: "watch", path: "/p", schedule: scheduleOf("@every 1d") },
      { slug: "weekly", name: "weekly", path: "/p", schedule: scheduleOf("@every 1d"), whenIdle: "pause" },
    ];
    const scheduler = new Scheduler({
      due: async () => skills,
      run: async (_agent, _prompt, _deliver, slug) => { runs.push(slug ?? "?"); },
      defaultAgent: () => "agent-ada",
      idle: { lastPersonAt: () => new Date("2026-11-01T08:00:00Z"), days: () => 7, continuous: agent => agent === "agent-ada" },
      now: () => clock,
      path: join(dir, "schedules.jsonl"),
    });
    const at = async (day: number) => { clock = new Date(Date.parse("2026-11-01T09:00:00Z") + day * DAY); await scheduler.tick(); await new Promise(resolve => setImmediate(resolve)); return runs.splice(0).sort(); };
    assert.deepEqual(await at(0), ["watch", "weekly"]);
    assert.deepEqual(await at(8), ["watch"], "nobody writing is a monitor's normal state");
    assert.deepEqual(scheduler.held().map(entry => [entry.slug, entry.hold.code]), [["weekly", "idle_owner"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// INV-2036 review: a caller waiting on a webhook whose turn never started was told {ok:true} with no text.
test("a waiting webhook whose turn never started is told it did not run, and three of them do not pause it", async () => {
  const dir = tempDir("webhook-unstarted-");
  try {
    let started = false, outbound = 0, direct = 0, slowLookup = false;
    const hook = { slug: "intake", name: "Intake", path: "/p", webhook: true, deliver: "test:chat" };
    const ended: string[] = [];
    const scheduler = new Scheduler({
      due: async () => [], hooked: async () => {
        if (slowLookup) await new Promise(resolve => setTimeout(resolve, 30));
        return [hook];
      }, defaultAgent: () => "ada",
      run: async () => { outbound += 1; }, path: join(dir, "schedules.jsonl"), log: () => {},
      runAndSay: async () => {
        direct += 1;
        return started ? { said: "Filed.", result: "done", tokens: 100 } : { result: "failed", code: NOT_STARTED, reason: "its turn did not start: Ada is waiting on an earlier request in this chat (secret plan)" };
      },
      spentSinceAgent: () => 150, // the agent's other chat billed meanwhile: not this run's (INV-2153)
      finished: skill => { ended.push(skill.slug); },
    });
    for (let call = 0; call < 3; call++) {
      const fired = await scheduler.fireWebhook({ slug: hook.slug }, "payload", undefined, { wait: true });
      assert.equal(fired.ok, false, "never {ok:true} with empty text");
      assert.match(!fired.ok ? fired.reason : "", /Intake did not start. Review its status in Automations before retrying/);
      assert.doesNotMatch(!fired.ok ? fired.reason : "", /secret plan/, "the caller holds the routine's secret, not the chat: no wait reason");
      assert.equal(scheduler.runs(hook.slug)[0]?.outcome, "failed");
      assert.match(scheduler.runs(hook.slug)[0]?.reason ?? "", /its turn did not start/);
    }
    assert.equal(scheduler.holds.holdOf(hook.slug), undefined, "not the routine's failure: no pause");
    assert.deepEqual(ended, [], "and no issue with a Retry");
    started = true;
    assert.deepEqual(await scheduler.fireWebhook({ slug: hook.slug }, "payload", undefined, { wait: true }), { ok: true, said: "Filed." });
    assert.equal(scheduler.runs(hook.slug)[0]?.outcome, "done");
    assert.equal(scheduler.runs(hook.slug)[0]?.tokens, 100, "a run that started is billed its own turn's tokens");
    assert.deepEqual(await scheduler.fireWebhook({ slug: hook.slug }, "payload", undefined, { wait: performance.now() }), { ok: true, pending: true });
    assert.deepEqual({ direct, outbound }, { direct: 5, outbound: 0 }, "an expired wait does not send the result to the chat");
    slowLookup = true;
    assert.deepEqual(await scheduler.fireWebhook({ slug: "missing" }, "payload", undefined, { wait: performance.now() + 10 }),
      { ok: false, reason: 'No webhook routine "missing".' }, "the deadline cannot hide a slow refusal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("what a run is told of the urgent events before it is given up only by a run whose turn started: not by one that never started or made way (INV-2855)", async () => {
  const dir = tempDir("routine-missed-taken-");
  try {
    const hook = { slug: "disk-alert", name: "Disk alert", path: "/p", webhook: true, urgency: "urgent" as const };
    let end: unknown = { result: "failed", code: NOT_STARTED, reason: "its turn did not start: Ada is paused" };
    const prompts: string[] = [], read: string[] = [], taken: string[] = [];
    const scheduler = new Scheduler({
      due: async () => [], hooked: async () => [hook], defaultAgent: () => "ada", path: join(dir, "schedules.jsonl"), log: () => {},
      run: async (_agent, prompt) => { prompts.push(prompt); return end as never; },
    });
    scheduler.missed = slug => { read.push(slug); return { note: `\n\n[host] ${read.length} missed`, taken: () => { taken.push(slug); } }; };
    const call = async () => { assert.deepEqual(await scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 97%"), { ok: true }); await new Promise(resolve => setImmediate(resolve)); };
    await call();
    end = { result: "failed", code: SUPERSEDED, reason: "an urgent event took the agent's attention" };
    await call();
    assert.deepEqual([read, taken, prompts.length], [["disk-alert", "disk-alert"], [], 2], "each run's prompt read the count, and neither gave it up");
    end = { result: "failed", reason: "its turn failed (tool_error)" };
    await call();
    assert.match(prompts[2]!, /\[host\] 3 missed/);
    assert.deepEqual(taken, ["disk-alert"], "a turn that started and failed had read it");
    end = undefined;
    await call();
    assert.deepEqual(taken, ["disk-alert", "disk-alert"], "and so had one that was done");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-12-03: an agent paused at its spend line had 32 windows of two routines skipped in four hours, then every
// window skipped all afternoon behind a card nobody could answer. Each skip was a line in the ledger; nobody was told.
test("the windows a routine did not run are one stall: counted across a restart, told once per cause, ended by a run that is told what it missed (INV-2646)", async () => {
  const dir = tempDir("agentbox-stall-");
  try {
    const path = join(dir, "schedules.jsonl");
    let clock = Date.parse("2026-12-03T04:00:00Z");
    let blocked: RoutineReason | undefined;
    const listed: [number, string, boolean][] = [], told: string[] = [], prompts: string[] = [];
    const make = () => {
      const scheduler = new Scheduler({
        due: async () => [{ slug: "watch", name: "Watch", path: "/p", schedule: scheduleOf("@every 10m") }],
        run: async (_agent, prompt) => { prompts.push(prompt); },
        busy: () => blocked,
        stalled: (stall, over) => { listed.push([stall.count, stall.code, over === "started"]); },
        defaultAgent: () => "ada", now: () => new Date(clock), log: () => {}, path,
      });
      scheduler.stallExplain = stall => { told.push(`${stall.code} at ${stall.count}`); };
      return scheduler;
    };
    const windows = async (scheduler: Scheduler, n: number) => { for (let i = 0; i < n; i++) { clock += 600_000; await scheduler.tick(); await new Promise(resolve => setImmediate(resolve)); } };

    let scheduler = make();
    await windows(scheduler, 1);
    assert.equal(prompts.length, 1);
    assert.doesNotMatch(prompts[0]!, /skipped/, "a run that follows a run is told nothing about skips");

    blocked = { code: "member_paused", text: "Ada is paused; resume them, then run this again", by: "LumenBox (spend limit)" };
    await windows(scheduler, 16);
    const stall = scheduler.stalls.of("watch");
    assert.equal(stall?.count, 16, "sixteen windows, one stall");
    assert.equal(stall?.since, "2026-12-03T04:20:00.000Z", "since the first window that did not run");
    assert.deepEqual(listed.map(([count]) => count), [...Array(16).keys()].map(n => n + 1), "the list's one entry is given each new count");
    assert.deepEqual(told, ["member_paused at 1"], "a person is told once, not once per window");
    assert.equal(scheduler.runs("watch", 100).filter(run => run.outcome === "skipped").length, 16, "the run list still has every window");

    // A restart in the middle neither loses the count nor says it again.
    scheduler = make();
    await windows(scheduler, 2);
    assert.equal(scheduler.stalls.of("watch")?.count, 18);
    assert.deepEqual(told, ["member_paused at 1"]);

    // The agent is resumed, and what is in the way now is a card: another way out, so it is said once more.
    blocked = { code: "member_busy", text: "Ada is waiting on an earlier request in this chat (unfinished plan); answer or stop it there, then run this again", card: { id: "t12", title: "Host work: 39b1a312" } };
    await windows(scheduler, 3);
    assert.deepEqual(told, ["member_paused at 1", "member_busy at 19"]);
    assert.deepEqual([scheduler.stalls.of("watch")?.count, scheduler.stalls.of("watch")?.code, scheduler.stalls.of("watch")?.card?.id], [21, "member_busy", "t12"], "still one stall, now naming the card");

    blocked = undefined;
    await windows(scheduler, 1);
    assert.equal(prompts.length, 2, "the next window runs");
    assert.match(prompts[1]!, /\[host\] Since this routine last ran, 21 windows of it were skipped, the first at 2026-12-03 04:20Z/);
    assert.match(prompts[1]!, /18 because you were paused by LumenBox \(spend limit\)/);
    assert.match(prompts[1]!, /3 because this chat was waiting on an earlier request \(t12 "Host work: 39b1a312"\)/);
    assert.deepEqual(listed.at(-1), [21, "member_busy", true], "and the entry is closed with what it came to");
    assert.equal(scheduler.stalls.of("watch"), undefined);
    await windows(scheduler, 1);
    assert.doesNotMatch(prompts[2]!, /skipped/, "said to one run, not to every run after");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stalled routine that is switched off or removed has nothing due: its entry is closed once, and comes back with its count if it is turned on still blocked (INV-2646)", async () => {
  let clock = Date.parse("2026-12-03T04:00:00Z");
  const routine: Scheduled = { slug: "watch", name: "Watch", path: "/p", schedule: scheduleOf("@every 10m") };
  let routines: Scheduled[] = [routine];
  const listed: string[] = [];
  const scheduler = new Scheduler({
    due: async () => routines, run: async () => {}, busy: () => ({ code: "member_paused", text: "Ada is paused; resume them, then run this again" }),
    stalled: (stall, over) => { listed.push(`${stall.count} ${over ?? "skipped"}`); },
    defaultAgent: () => "ada", now: () => new Date(clock), log: () => {}, path: null,
  });
  const windows = async (n: number) => { for (let i = 0; i < n; i++) { clock += 600_000; await scheduler.tick(); } return listed.splice(0); };
  assert.deepEqual(await windows(2), ["1 skipped", "2 skipped"]);
  routines = [{ ...routine, paused: true }];
  assert.deepEqual(await windows(3), ["2 off"], "switched off: closed, and said once however many ticks pass");
  routines = [routine];
  assert.deepEqual(await windows(1), ["3 skipped"], "turned on and still blocked: listed again, counting from its last run");
  routines = [];
  assert.deepEqual(await windows(2), ["3 off"], "its file removed: closed again");
});

for (const urgency of ["urgent", undefined] as const) test(`overlap is listed after two windows, only urgent escalates by default (${urgency ?? "normal"})`, async () => {
  let clock = Date.parse("2026-12-03T04:00:00Z"), release: () => void = () => {};
  const listed: number[] = [], told: string[] = [];
  const scheduler = new Scheduler({
    due: async () => [{ slug: "slow", name: "Slow", path: "/p", ...(urgency ? { urgency } : {}), schedule: scheduleOf("@every 10m") }],
    run: () => new Promise<void>(resolve => { release = resolve; }),
    stalled: stall => { listed.push(stall.count); },
    defaultAgent: () => "ada", now: () => new Date(clock), log: () => {}, path: null,
  });
  scheduler.stallExplain = stall => { told.push(`${stall.code} at ${stall.count}`); };
  const window = async () => { clock += 600_000; await scheduler.tick(); await new Promise(resolve => setImmediate(resolve)); };
  await window();
  await window();
  assert.deepEqual([listed, told], [[], []], "one window lost to a slow run is on the run list and nowhere else");
  await window();
  assert.deepEqual([listed, told], [[2], urgency ? ["overlap_in_flight at 2"] : []]);
  release();
});

test("windows that passed while the host was not running are written down once at its first tick, counted in the stall, and not replayed (INV-2646)", async () => {
  const dir = tempDir("agentbox-host-down-");
  try {
    const path = join(dir, "schedules.jsonl");
    let clock = Date.parse("2026-12-01T09:00:00Z");
    const prompts: string[] = [], told: string[] = [], listed: [number, string, boolean][] = [];
    const routines: Scheduled[] = [
      { slug: "watch", name: "Watch", path: "/p", schedule: scheduleOf("@every 10m") },
      { slug: "daily", name: "Daily", path: "/p", schedule: scheduleOf("0 9 * * *"), timezone: "UTC" },
      { slug: "off", name: "Off", path: "/p", schedule: scheduleOf("@every 10m") },
    ];
    const make = () => {
      const scheduler = new Scheduler({
        due: async () => routines, run: async (_agent, prompt, _deliver, slug) => { prompts.push(`${slug}: ${prompt}`); },
        stalled: (stall, over) => { listed.push([stall.count, `${stall.slug}/${stall.code}`, over === "started"]); },
        defaultAgent: () => "ada", now: () => new Date(clock), log: () => {}, path,
      });
      scheduler.stallExplain = stall => { told.push(stall.slug); };
      return scheduler;
    };
    const tick = async (scheduler: Scheduler) => { await scheduler.tick(); await new Promise(resolve => setImmediate(resolve)); return prompts.splice(0); };

    assert.equal((await tick(make())).length, 3, "all three run at 09:00 on the 1st");
    routines[2] = { ...routines[2]!, paused: true };

    // The host is down until 10:35 on the 4th.
    clock = Date.parse("2026-12-04T10:35:00Z");
    const scheduler = make(), ran = await tick(scheduler);
    assert.deepEqual(ran.map(prompt => prompt.split(":")[0]), ["watch"], "one late run of the interval routine; the daily one waits for tomorrow, and nothing is caught up");
    const missed = (slug: string) => scheduler.runs(slug, 100).filter(run => run.code === "host_down");
    assert.equal(missed("watch").length, 1, "one line for the gap, not one per window");
    assert.match(missed("watch")[0]!.reason ?? "", /the host was not running: 440 windows passed since 2026-12-01 09:10Z and were not run/);
    assert.match(missed("daily")[0]!.reason ?? "", /3 windows passed since 2026-12-02 09:00Z/, "the 2nd, the 3rd and this morning's");
    assert.deepEqual(missed("off"), [], "a routine somebody switched off missed nothing");
    assert.match(ran[0]!, /440 windows of it were skipped, the first at 2026-12-01 09:10Z: 440 because the host was not running/, "the run that follows is told");
    assert.deepEqual(listed, [[440, "watch/host_down", false], [3, "daily/host_down", false], [440, "watch/host_down", true]], "on the list with a true count; the one that ran again is closed");
    assert.deepEqual(told, [], "nobody is told to do anything about it");
    assert.equal(scheduler.stalls.of("daily")?.count, 3);

    // The same process ticking again writes nothing more, and neither does a quick restart.
    clock += 60_000;
    assert.deepEqual(await tick(scheduler), []);
    assert.deepEqual(await tick(make()), []);
    assert.equal(missed("watch").length + missed("daily").length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// INV-2643. A second alert to a routine that was still handling the first was refused as "already running", and a
// routine an urgent event stopped was written down as having failed: three alerts and the monitor was paused.
test("urgent listener waits for protected work to finish without cancelling or losing the next message", async () => {
  let end!: () => void;
  let calls = 0;
  const scheduler = new Scheduler({
    path: null, due: async () => [], defaultAgent: () => "ada",
    listeners: async () => [{ slug: "watch", name: "Watch", path: "/watch", match: "watch", urgency: "urgent" }],
    run: async () => { if (++calls === 1) await new Promise<void>(resolve => { end = resolve; }); return { result: "done" }; },
  });
  scheduler.makeWay = () => { setImmediate(end); return false; };
  for (const messageId of ["a", "b"]) assert.deepEqual(await scheduler.heard({ messageId, chatKey: "test:room", text: "watch" }), ["watch"]);
  assert.equal(calls, 2);
});

test("an urgent call to a routine that is still running takes its place instead of being refused; an ordinary one is refused as before; a run that made way is not a failure", async () => {
  const dir = tempDir("webhook-urgent-");
  try {
    const alert = { slug: "disk-alert", name: "Disk alert", path: "/p", webhook: true, urgency: "urgent" }, plain = { slug: "intake", name: "Intake", path: "/p", webhook: true };
    const stops = new Map<string, () => void>(), events: { source: string; slug: string; subject: string; refused?: string; work: boolean }[] = [], ended: string[] = [];
    let runs = 0;
    const scheduler = new Scheduler({
      due: async () => [], hooked: async () => [alert, plain], defaultAgent: () => "ada", path: join(dir, "schedules.jsonl"), log: () => {},
      // A run goes on until it is stopped; one stopped for an urgent event says so, as a routine's run does (routine-run.ts).
      run: (_agent, _prompt, _deliver, slug) => new Promise(resolve => {
        runs += 1;
        stops.set(slug!, () => resolve({ result: "failed", code: SUPERSEDED, reason: "an urgent event took the agent's attention; it runs again at its next window" }));
      }),
      finished: skill => { ended.push(skill.slug); },
    });
    scheduler.intake = (event, work) => { events.push({ source: event.source, slug: event.skill.slug, subject: event.subject, ...(event.refused !== undefined ? { refused: event.refused.text } : {}), work: work !== undefined }); };
    scheduler.makeWay = (_agent, slug) => { stops.get(slug)?.(); };

    assert.deepEqual(await scheduler.fireWebhook({ slug: "intake" }, "first"), { ok: true });
    const second = await scheduler.fireWebhook({ slug: "intake" }, "second");
    assert.deepEqual(second, { ok: true, pending: true }, "the ordinary run retains ownership while the next call waits");

    for (let call = 0; call < 4; call++) assert.deepEqual(await scheduler.fireWebhook({ slug: "disk-alert" }, `db-1 at 9${call}%`), { ok: true }, "each alert is taken");
    assert.equal(runs, 5, "one run of the ordinary routine, and one for every alert");
    const made = scheduler.runs("disk-alert").filter(run => run.outcome !== "running");
    assert.deepEqual(made.map(run => run.code), [SUPERSEDED, SUPERSEDED, SUPERSEDED], "the three runs that made way say so");
    assert.equal(scheduler.holds.holdOf("disk-alert"), undefined, "three in a row do not pause the routine");
    assert.deepEqual(ended, [], "and none is an entry on the exception list");
    assert.deepEqual(events.map(event => [event.source, event.slug, event.subject, event.work]), [
      ["webhook", "intake", "first", true],
      ...[0, 1, 2, 3].map(call => ["webhook", "disk-alert", `db-1 at 9${call}%`, true]),
    ], "every call that started work went through the one intake; the queued second press did not start any");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failExplain fires on non-retrying routine failures and holds, but stays quiet while auto-retrying passing failures", async () => {
  const dir = tempDir("routine-fail-explain-");
  try {
    let result: { result: "failed" | "done"; reason?: string; modelFailure?: string } = { result: "failed", modelFailure: "network", reason: "its turn failed (network)" };
    const parsed = parseSchedule("@every 1h");
    if (!("schedule" in parsed)) throw new Error(parsed.problem);
    const failed: { slug: string; reason: string; held: boolean; deliver?: string }[] = [];
    const lifecycle: string[] = [];
    const skill = { slug: "morning-brief", name: "Morning brief", path: "/p", schedule: parsed.schedule, deliver: "dingtalk:cid_ops" };
    const scheduler = new Scheduler({
      due: async () => [skill], defaultAgent: () => "ada", path: join(dir, "schedules.jsonl"), log: () => {},
      run: async () => result,
    });
    scheduler.setPauseAfter(2);
    scheduler.failExplain = f => { failed.push({ slug: f.slug, reason: f.reason, held: f.held !== undefined, ...(f.deliver !== undefined ? { deliver: f.deliver } : {}) }); };
    scheduler.onLifecycle = event => { lifecycle.push(`${event.kind}:${event.kind === "failed" ? `${event.failure.slug}:${event.failure.held !== undefined}` : ""}`); };

    // First passing failure triggers automatic retry -> failExplain must stay quiet.
    await scheduler.runNow("morning-brief");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(failed.length, 0, "a passing failure that is about to auto-retry does not alert yet");

    // Non-passing failure -> failExplain fires immediately with deliver target.
    result = { result: "failed", reason: "its turn failed (tool_error)" };
    await scheduler.runNow("morning-brief");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(failed.length, 1);
    assert.deepEqual(failed[0], { slug: "morning-brief", reason: "its turn failed (tool_error)", held: false, deliver: "dingtalk:cid_ops" });

    // Second consecutive non-passing failure hits pauseAfter=2 -> failExplain fires with held=true.
    await scheduler.runNow("morning-brief");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(failed.length, 2);
    assert.equal(failed[1]?.held, true, "auto-pause after K failures is reported as held");
    assert.deepEqual(lifecycle, ["failed:morning-brief:false", "failed:morning-brief:true"], "onLifecycle emits unified failed events");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── a one-time routine's run is its run, not a window that was accounted for (INV-2832) ──────────
/** A scheduler on a clock the test moves, with one routine it may change, a blocker it may lift, and the instants a run started. */
function onceWorld(schedule: string, path: string | null = null) {
  const world = {
    clock: at("2026-12-08T09:00:10Z"), blocked: undefined as RoutineReason | undefined, ran: [] as string[],
    skill: { slug: "remind", name: "Remind", path: "/p", schedule: scheduleOf(schedule) } as Scheduled,
    open: () => new Scheduler({ due: async () => [world.skill], defaultAgent: () => "ada", path, now: () => world.clock, busy: () => world.blocked,
      run: async () => { world.ran.push(world.clock.toISOString()); return { result: "done" as const }; } }),
    /** Ticks every thirty seconds, as the host does, until the clock reads `until`. */
    async pass(scheduler: Scheduler, until: string) {
      while (world.clock < at(until)) { world.clock = new Date(world.clock.getTime() + 30_000); await scheduler.tick(); await new Promise(resolve => setImmediate(resolve)); }
    },
  };
  return world;
}

test("a one-time routine skipped at its instant runs once what stood in the way is gone, and only once", async () => {
  const world = onceWorld("@at 2026-12-08T09:00:00Z"), scheduler = world.open();
  world.blocked = { code: "member_paused", text: "Ada is paused" };
  await scheduler.tick();
  assert.deepEqual(world.ran, [], "its agent is paused: not run");
  assert.equal((await scheduler.status())[0]?.nextRun, world.clock.toISOString(), "and still to come, as the stall's words say");
  await world.pass(scheduler, "2026-12-08T09:05:10Z");
  const skipped = scheduler.runs("remind", 50).filter(run => run.outcome === "skipped").length;
  assert.ok(skipped >= 4 && skipped <= 6, `tried again each minute, not each tick: ${skipped} skips in five minutes`);

  world.blocked = undefined;
  await world.pass(scheduler, "2026-12-08T09:10:10Z");
  assert.equal(world.ran.length, 1, "it ran, once");
  assert.ok(Date.parse(world.ran[0]!) - Date.parse("2026-12-08T09:05:10Z") <= 90_000, "within a minute and a tick of the agent's return");
  assert.equal((await scheduler.status())[0]?.nextRun, undefined, "and nothing is to come");
  assert.equal(scheduler.stalls.of("remind"), undefined, "its stall is over");
});

test("a one-time routine that stays blocked for a day is not run late", async () => {
  const world = onceWorld("@at 2026-12-08T09:00:00Z"), scheduler = world.open();
  world.blocked = { code: "member_paused", text: "Ada is paused" };
  await scheduler.tick();
  world.blocked = undefined;
  world.clock = at("2026-12-09T09:00:30Z");
  await scheduler.tick();
  assert.deepEqual(world.ran, []);
  assert.equal((await scheduler.status())[0]?.nextRun, undefined);
});

test("a one-time routine still blocked when its day of grace is over is missed: its stall is closed as missed, a person is told once across a restart, its status says so, and a new instant is owed its run (INV-2854)", async () => {
  const path = join(tempDir("agentbox-once-missed-"), "schedules.jsonl"), world = onceWorld("@at 2026-12-08T09:00:00Z", path);
  const stalls: (string | undefined)[] = [], told: string[] = [];
  const open = () => {
    const scheduler = world.open();
    (scheduler as unknown as { deps: { stalled: (stall: unknown, over?: string) => void } }).deps.stalled = (_stall, over) => { stalls.push(over); };
    scheduler.onLifecycle = event => { if (event.kind === "ended") told.push(`${event.ended.code} ${event.ended.value}`); };
    return scheduler;
  };
  const scheduler = open();
  world.blocked = { code: "member_paused", text: "Ada is paused" };
  await world.pass(scheduler, "2026-12-08T09:03:10Z");
  assert.ok(scheduler.stalls.of("remind") !== undefined, "its stall is open, and says it runs at its next window");
  assert.equal((await scheduler.status())[0]?.ended, undefined, "inside its day of grace it is not missed");

  // Still blocked a day after its instant: it is never due again, so the stall's promise is no longer true.
  world.clock = at("2026-12-09T09:00:30Z");
  await scheduler.tick();
  assert.equal(scheduler.stalls.of("remind"), undefined, "the stall is over");
  assert.equal(stalls.at(-1), "missed", "closed as missed, not left open and not as a run that started");
  assert.deepEqual(told, ["missed 2026-12-08T09:00:00.000Z"], "a person is told");
  const [status] = await scheduler.status();
  assert.deepEqual([status?.ended?.code, status?.nextRun], ["missed", undefined], "and Automations can say why nothing is to come");
  assert.equal(scheduler.runs("remind")[0]?.outcome, "ended", "the moment is on the run list");
  assert.match(scheduler.runs("remind")[0]?.reason ?? "", /it was to run once at 2026-12-08 09:00Z and could not run then or in the day after/);

  // Told once: not at the next tick, not after a restart, and not when what stood in the way is gone — nothing runs late.
  world.blocked = undefined;
  await world.pass(scheduler, "2026-12-09T09:02:30Z");
  const restarted = open();
  await world.pass(restarted, "2026-12-09T09:04:30Z");
  assert.deepEqual([told.length, world.ran], [1, []]);
  assert.equal((await restarted.status())[0]?.ended?.code, "missed", "read back from the ledger, it is still missed");

  // A person may still run it by hand; a new instant in its file is a new routine to the clock.
  assert.deepEqual(await restarted.runNow("remind"), { ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(world.ran.length, 1);
  world.skill = { ...world.skill, schedule: scheduleOf("@at 2026-12-10T09:00:00Z") };
  assert.deepEqual([(await restarted.status())[0]?.ended, (await restarted.status())[0]?.nextRun], [undefined, "2026-12-10T09:00:00.000Z"]);
});

test("a one-time routine given a new instant under the same name runs at it", async () => {
  const world = onceWorld("@at 2026-12-08T09:00:00Z"), scheduler = world.open();
  await world.pass(scheduler, "2026-12-08T09:02:10Z");
  assert.equal(world.ran.length, 1);
  world.skill = { ...world.skill, schedule: scheduleOf("@at 2026-12-09T09:00:00Z") };
  assert.equal((await scheduler.status())[0]?.nextRun, "2026-12-09T09:00:00.000Z", "the new instant is to come");
  world.clock = at("2026-12-09T08:59:40Z");
  await world.pass(scheduler, "2026-12-09T09:02:10Z");
  assert.deepEqual(world.ran.map(when => when.slice(0, 16)), ["2026-12-08T09:00", "2026-12-09T09:00"], "once at each instant");
});

test("a one-time routine is the same after a restart: a skip is still owed its run, and a run is not repeated", async () => {
  const path = join(tempDir("agentbox-once-"), "schedules.jsonl"), world = onceWorld("@at 2026-12-08T09:00:00Z", path);
  world.blocked = { code: "member_busy", text: "its chat is waiting on an earlier request" };
  await world.open().tick();
  assert.deepEqual(world.ran, []);

  world.blocked = undefined;
  const restarted = world.open();
  assert.ok((await restarted.status())[0]?.nextRun !== undefined, "read back from the ledger, it is still to come");
  await world.pass(restarted, "2026-12-08T09:03:10Z");
  assert.equal(world.ran.length, 1, "the skipped run happens after the restart");

  const again = world.open();
  assert.equal((await again.status())[0]?.nextRun, undefined, "read back again, it has run");
  await world.pass(again, "2026-12-08T09:06:10Z");
  assert.equal(world.ran.length, 1, "and is not run a second time");
});

test("trying a one-time routine by hand does not take its real run, before a restart or after", async () => {
  const path = join(tempDir("agentbox-once-"), "schedules.jsonl"), world = onceWorld("@at 2026-12-08T09:00:00Z", path);
  world.clock = at("2026-12-08T08:00:00Z");
  const scheduler = world.open();
  assert.deepEqual(await scheduler.runNow("remind"), { ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(world.ran.length, 1, "the rehearsal ran");
  assert.equal((await scheduler.status())[0]?.nextRun, "2026-12-08T09:00:00.000Z", "and the real run is still to come");

  const restarted = world.open();
  assert.equal((await restarted.status())[0]?.nextRun, "2026-12-08T09:00:00.000Z", "after a restart too");
  world.clock = at("2026-12-08T08:59:40Z");
  await world.pass(restarted, "2026-12-08T09:02:10Z");
  assert.deepEqual(world.ran.map(when => when.slice(0, 16)), ["2026-12-08T08:00", "2026-12-08T09:00"]);

  // By hand after its instant, while its timed run is still owed: the timed run is owed all the same.
  const late = onceWorld("@at 2026-12-08T09:00:00Z"), second = late.open();
  late.blocked = { code: "member_paused", text: "Ada is paused" };
  await second.tick();
  late.blocked = undefined;
  assert.deepEqual(await second.runNow("remind"), { ok: true });
  await late.pass(second, "2026-12-08T09:03:10Z");
  assert.equal(late.ran.length, 2, "the run by hand and the one-time run");
});

test("a one-time routine in observe mode is observed once, not at every try", async () => {
  const world = onceWorld("@at 2026-12-08T09:00:00Z"), scheduler = world.open();
  world.skill = { ...world.skill, mode: "observe" };
  await world.pass(scheduler, "2026-12-08T09:05:10Z");
  assert.equal(scheduler.observedOf("remind", 50).length, 1);
  assert.deepEqual(world.ran, []);
});

// ── a routine's runs, as the running host holds them (routine-runs-live.ts) ──────────────────────
const turn = () => new Promise(resolve => setImmediate(resolve));

// INV-2844. The tick looked at "is it running", then waited up to thirty seconds for the routine's own check, then
// started; "Run now" in that wait started a second run, and the first of the two to end cleared the mark for both.
test("a run by hand while the tick waits for the routine's check is refused, and the routine reads as running until its one run ends", async () => {
  let clock = at("2026-12-08T09:00:10Z"), answer = (): void => {}, trial = 0;
  const ends: (() => void)[] = [];
  const skill = { slug: "watch", name: "Watch", path: "/p", schedule: scheduleOf("@every 1h"), check: "check.sh" };
  const scheduler = new Scheduler({
    due: async () => [skill], defaultAgent: () => "ada", path: null, now: () => clock, log: () => {},
    check: async (_skill, _agent, tried) => {
      if (tried !== undefined) { trial += 1; return { verdict: trial === 1 ? "changed" : "unchanged" }; }
      await new Promise<void>(resolve => { answer = resolve; });
      return { verdict: "changed", said: "new row" };
    },
    run: () => new Promise(resolve => { ends.push(() => resolve({ result: "done" })); }),
  });
  await scheduler.checks.try("watch");

  const tick = scheduler.tick();
  await turn();
  const byHand = await scheduler.runNow("watch");
  assert.match(!byHand.ok ? byHand.reason : "started a second run", /Watch is already running/, "the window that is being checked has the routine");
  answer();
  await tick;
  await turn();
  assert.equal(ends.length, 1, "one run, not two");
  assert.equal((await scheduler.status())[0]?.running, true);

  clock = new Date(clock.getTime() + 61 * 60_000);
  await scheduler.tick();
  assert.equal(ends.length, 1, "the next window is skipped behind the run still going, not piled on it");
  ends[0]!();
  await turn();
  assert.equal((await scheduler.status())[0]?.running, false);

  // A window whose check found nothing new gives the routine back: a run by hand is taken straight after.
  clock = new Date(clock.getTime() + 61 * 60_000);
  const quiet = scheduler.tick();
  await turn();
  answer();
  await quiet;
  await turn();
  assert.equal(ends.length, 2, "the change the cut-short window found is still owed, so this one ran");
});

test("two concurrent webhook calls start one run and serially admit the second", async () => {
  let open = (): void => {}, runs = 0;
  const gate = new Promise<void>(resolve => { open = resolve; }), ends: (() => void)[] = [];
  const scheduler = new Scheduler({
    due: async () => [], hooked: async () => [{ slug: "intake", name: "Intake", path: "/p", webhook: true }], defaultAgent: () => "ada", path: null, log: () => {},
    precheck: async () => { await gate; return undefined; },
    run: () => new Promise(resolve => { runs += 1; ends.push(() => resolve({ result: "done" })); }),
  });
  const calls = [scheduler.fireWebhook({ slug: "intake" }, "first"), scheduler.fireWebhook({ slug: "intake" }, "second")];
  await turn();
  open();
  const [first, second] = await Promise.all(calls);
  assert.deepEqual(first, { ok: true });
  assert.deepEqual(second, { ok: true, pending: true });
  assert.equal(runs, 1);
  assert.equal((await scheduler.status())[0]?.running, true);
  ends[0]!();
  await turn();
  assert.equal(runs, 2);
  ends[1]!();
  await turn();
  assert.equal((await scheduler.status())[0]?.running, false);
  assert.deepEqual(await scheduler.fireWebhook({ slug: "intake" }, "third"), { ok: true }, "and the routine is free again once that run ends");
});

// INV-2843. The host's retry of a run that failed on a passing cause was a timer nobody held: the failure was not
// counted or said until "the retry's end", and a retry that could not start, or a host that restarted first, had no end.
/** A daily routine whose runs fail on the network until told otherwise, with what a person was told and the retry timer under the test's hand. */
function retryWorld(path: string | null = null) {
  const world = {
    clock: at("2026-12-08T09:00:10Z"), outcome: { result: "failed", modelFailure: "network", reason: "its turn failed (network)" } as { result: "failed" | "done"; reason?: string; modelFailure?: string; code?: string },
    ran: 0, noted: [] as string[], told: [] as string[], busy: undefined as RoutineReason | undefined,
    skill: { slug: "brief", name: "Brief", path: "/p", schedule: scheduleOf("0 9 * * *"), timezone: "UTC", deliver: "feishu:oc_x" } as Scheduled,
    open() {
      const scheduler = new Scheduler({ due: async () => [world.skill], defaultAgent: () => "ada", path, now: () => world.clock, log: () => {}, busy: () => world.busy,
        finished: (_, _agent, result) => world.noted.push(String(result)),
        run: async () => { world.ran += 1; return world.outcome; } });
      scheduler.onLifecycle = event => { world.told.push(event.kind === "failed" ? `failed: ${event.failure.reason} → ${event.failure.deliver}` : event.kind); };
      return scheduler;
    },
    /** The clock and the timers move together. */
    async wait(ms: number) { world.clock = new Date(world.clock.getTime() + ms); mock.timers.tick(ms); await turn(); await turn(); },
  };
  return world;
}

test("temporary faults reach the exception ledger only after recovery ends (INV-3064)", async () => {
  for (const recovers of [true, false]) {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const world = retryWorld(), scheduler = world.open();
      await scheduler.tick();
      await turn();
      assert.deepEqual(world.noted, []);
      await world.wait(60_000);
      await world.wait(120_000);
      assert.deepEqual(world.noted, []);
      if (recovers) world.outcome = { result: "done" };
      await world.wait(240_000);
      assert.deepEqual(world.noted, [recovers ? "done" : "failed"]);
      assert.equal(world.ran, 4);
    } finally { mock.timers.reset(); }
  }
});

test("a retry declined after launch reports the original failure once", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const world = retryWorld(), scheduler = world.open();
    await scheduler.tick();
    await turn();
    world.outcome = { result: "failed", code: NOT_STARTED, reason: "paused" };
    await world.wait(60_000);
    assert.equal(world.ran, 2);
    assert.deepEqual(world.noted, ["failed"]);
    assert.deepEqual(world.told, ["failed: its turn failed (network) → feishu:oc_x"]);
  } finally { mock.timers.reset(); }
});

test("a retry that cannot start ends its run as the failure it was: said once, counted, and no longer retrying on the run list", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const world = retryWorld(), scheduler = world.open();
    await scheduler.tick();
    await turn();
    assert.deepEqual([world.ran, world.told, scheduler.runs("brief")[0]?.retrying], [1, [], 1], "failed on the network: retry 1 is coming and nobody is told yet");

    world.busy = { code: "member_busy", text: "its chat is waiting on an earlier request" };
    await world.wait(60_000);
    assert.deepEqual(world.noted, ["failed"]);
    assert.equal(world.ran, 1, "the retry did not start");
    assert.deepEqual(world.told, ["failed: its turn failed (network) → feishu:oc_x"], "so the failure is said, to the routine's chat");
    assert.equal((await scheduler.status())[0]?.failures, 1, "and is one of the failures in a row that pause it");
    const [run, ...earlier] = scheduler.runs("brief");
    assert.deepEqual([run?.outcome, run?.retrying, earlier.length], ["failed", undefined, 0], "one run on the list, failed, with no retry to come");
    await world.wait(600_000);
    assert.deepEqual([world.ran, world.told.length], [1, 1], "and that is the end of it");
  } finally {
    mock.timers.reset();
  }
});

test("a host that restarts while a retry is waiting closes that run as failed at its first tick, once", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const path = join(tempDir("agentbox-retry-"), "schedules.jsonl"), world = retryWorld(path);
    await world.open().tick();
    await turn();
    assert.deepEqual([world.ran, world.told], [1, []]);

    // Thirty seconds later a new process: the timer went with the old one.
    mock.timers.reset();
    mock.timers.enable({ apis: ["setTimeout"] });
    world.clock = new Date(world.clock.getTime() + 30_000);
    const restarted = world.open();
    assert.equal(restarted.runs("brief")[0]?.retrying, 1, "as the ledger left it");
    await restarted.tick();
    await turn();
    assert.deepEqual(world.told, ["failed: its turn failed (network) → feishu:oc_x"]);
    assert.deepEqual([restarted.runs("brief")[0]?.outcome, restarted.runs("brief")[0]?.retrying, restarted.holds.streakOf("brief")], ["failed", undefined, 1]);
    assert.equal(world.ran, 1, "the retry is not taken late: the window's run is over");

    const third = world.open();
    await third.tick();
    await world.wait(600_000);
    assert.deepEqual(world.noted, ["failed"]);
    assert.deepEqual([world.told.length, third.holds.streakOf("brief"), third.runs("brief").length, world.ran], [1, 1, 1, 1], "a second restart reads the same and says nothing more");
  } finally {
    mock.timers.reset();
  }
});

test("a retry that is waiting does not fire once the routine has run again, or once it has ended", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const world = retryWorld(), scheduler = world.open();
    await scheduler.tick();
    await turn();
    world.outcome = { result: "done" };
    assert.deepEqual(await scheduler.runNow("brief"), { ok: true }, "a person presses Run now, and it works");
    await turn();
    await world.wait(600_000);
    assert.equal(world.ran, 2, "the retry of the run that failed does not come on top of it");
    assert.deepEqual(scheduler.runs("brief").map(run => [run.outcome, run.retry, run.retrying]), [["done", undefined, undefined], ["failed", undefined, undefined]], "and that run no longer reads as retrying");
    assert.deepEqual(world.told, [], "nothing failed that a person has not already seen put right");

    // Its `until:` passes while a retry waits: the retry is not a run of a routine that is over.
    const ending = retryWorld(), second = ending.open();
    ending.skill = { ...ending.skill, end: { until: "2026-12-08T09:00:30Z" } };
    await second.tick();
    await turn();
    assert.equal(ending.ran, 1);
    await ending.wait(60_000);
    assert.equal(ending.ran, 1, "no run after the end");
    assert.deepEqual(ending.told.filter(line => line.startsWith("failed")), ["failed: its turn failed (network) → feishu:oc_x"], "and the failure it stood for is said");
  } finally {
    mock.timers.reset();
  }
});

// INV-2846. "When was a window last accounted for" was written live by one set of rules and read back by another, and
// the windows a suspended process slept through were looked for once, at the first tick after a start.
test("a window that passed while the host was asleep is written down and counted, as one that passed while it was not running", async () => {
  let clock = at("2026-12-07T09:00:10Z"), runs = 0;
  const skill = { slug: "daily", name: "Daily", path: "/p", schedule: scheduleOf("0 9 * * *"), timezone: "UTC" };
  const scheduler = new Scheduler({ due: async () => [skill], defaultAgent: () => "ada", path: null, now: () => clock, log: () => {}, run: async () => { runs += 1; return { result: "done" }; } });
  const tickAt = async (iso: string) => { clock = at(iso); await scheduler.tick(); await turn(); };
  await tickAt("2026-12-07T09:00:10Z");
  for (let second = 0; second <= 60; second += 30) await tickAt(new Date(Date.parse("2026-12-08T08:58:40Z") + second * 1000).toISOString());
  assert.deepEqual([runs, scheduler.stalls.of("daily")], [1, undefined], "yesterday's run, and ticks up to 08:59:40 with nothing to say");

  // The lid closes; the next tick is at 09:20.
  await tickAt("2026-12-08T09:20:00Z");
  assert.equal(runs, 1, "nothing is replayed");
  const [newest] = scheduler.runs("daily");
  assert.deepEqual([newest?.outcome, newest?.code], ["skipped", "host_down"]);
  assert.match(newest?.reason ?? "", /1 window passed since 2026-12-08 09:00Z and was not run/);
  assert.equal(scheduler.stalls.of("daily")?.count, 1, "and it is the routine's stall, which its next run is told");
  await tickAt("2026-12-08T09:20:30Z");
  assert.equal(scheduler.runs("daily").filter(run => run.code === "host_down").length, 1, "once for the gap");
});

test("a run by hand and a retry leave a schedule's phase alone after a restart, as they do before it", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const path = join(tempDir("agentbox-phase-"), "schedules.jsonl");
    let clock = at("2026-12-08T06:30:00Z"), outcome: { result: "done" | "failed"; reason?: string; modelFailure?: string } = { result: "failed", modelFailure: "network", reason: "its turn failed (network)" };
    const skill = { slug: "daily", name: "Daily", path: "/p", schedule: scheduleOf("@every 24h") };
    const open = () => new Scheduler({ due: async () => [skill], defaultAgent: () => "ada", path, now: () => clock, log: () => {}, run: async () => outcome });
    const scheduler = open();
    await scheduler.tick();
    await turn();
    // Its retry a minute later works, and at 10:00 somebody tries it by hand.
    outcome = { result: "done" };
    clock = at("2026-12-08T06:31:00Z");
    mock.timers.tick(60_000);
    await turn(); await turn();
    clock = at("2026-12-08T10:00:00Z");
    assert.deepEqual(await scheduler.runNow("daily"), { ok: true });
    await turn();
    assert.deepEqual(scheduler.runs("daily").map(run => [run.outcome, run.retry, run.manual]), [["done", undefined, true], ["done", 1, undefined], ["failed", undefined, undefined]]);
    const before = (await scheduler.status())[0];
    assert.deepEqual([before?.lastRun, before?.nextRun], ["2026-12-08T06:30:00.000Z", "2026-12-09T06:30:00.000Z"]);
    const after = (await open().status())[0];
    assert.deepEqual([after?.lastRun, after?.nextRun], [before?.lastRun, before?.nextRun], "read back from the ledger, the same");
  } finally {
    mock.timers.reset();
  }
});

test("a window that was observed or skipped is not due again after a restart, as it is not before one", async () => {
  const path = join(tempDir("agentbox-observed-"), "schedules.jsonl");
  let clock = at("2026-12-08T09:00:00Z"), busy: RoutineReason | undefined;
  const routines: Scheduled[] = [
    { slug: "look", name: "Look", path: "/p", schedule: scheduleOf("@every 1h"), mode: "observe" },
    { slug: "work", name: "Work", path: "/p", schedule: scheduleOf("@every 1h") },
  ];
  let runs = 0;
  const open = () => new Scheduler({ due: async () => routines, defaultAgent: () => "ada", path, now: () => clock, log: () => {}, busy: skill => (skill.slug === "work" ? busy : undefined), run: async () => { runs += 1; return { result: "done" }; } });
  const first = open();
  await first.tick();
  await turn();
  clock = at("2026-12-08T10:00:00Z");
  busy = { code: "member_busy", text: "its chat is waiting on an earlier request" };
  await first.tick();
  await turn();
  const lines = (scheduler: Scheduler) => [scheduler.observedOf(first.keyOf(routines[0]!), 50).length, scheduler.runs("work", 50).filter(run => run.outcome === "skipped").length, runs];
  assert.deepEqual(lines(first), [2, 1, 1]);

  clock = at("2026-12-08T10:10:00Z");
  await first.tick();
  assert.deepEqual(lines(first), [2, 1, 1], "ten minutes on, nothing is due in the process that saw those windows");
  const restarted = open();
  await restarted.tick();
  await turn();
  assert.deepEqual(lines(restarted), [2, 1, 1], "nor in the one that read them back");
  assert.equal((await restarted.status())[0]?.lastRun, "2026-12-08T10:00:00.000Z");
});

test("a run cut by a restart gets one ending: on the record, on the exception list and said to a person, once, and not counted as the routine failing (INV-2850)", async () => {
  const dir = tempDir("agentbox-sched-");
  const path = join(dir, "schedules.jsonl");
  try {
    const skill: Scheduled = { slug: "morning-brief", name: "Morning brief", path: "/p", schedule: scheduleOf("@every 30m") };
    let clock = at("2026-08-20T09:00:00");
    const dying = new Scheduler({ due: async () => [skill], run: () => new Promise<void>(() => {}), defaultAgent: () => "agent-ada", now: () => clock, path });
    await dying.tick();
    const lines = () => readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { event: string; run?: string; result?: string; code?: string; reason?: string });
    const startedRun = lines().find(line => line.event === "started")?.run;
    assert.ok(typeof startedRun === "string" && startedRun !== "", "a run has an id of its own, written on its start");

    const restart = () => {
      const noted: string[] = [], said: string[] = [];
      const next = new Scheduler({
        due: async () => [skill], run: async () => {}, defaultAgent: () => "agent-ada", now: () => clock, path,
        finished: (routine, _agent, result, reason) => noted.push(`${routine.slug}: ${result} — ${reason}`),
      });
      next.onLifecycle = event => { if (event.kind === "failed") said.push(event.failure.slug); };
      return { next, noted, said };
    };
    clock = at("2026-08-20T09:05:00");
    const second = restart();
    await second.next.tick();
    const ending = lines().filter(line => line.event === "finished");
    assert.deepEqual(ending.map(line => [line.result, line.code]), [["failed", "interrupted"]], "the run has an ending on the record");
    assert.match(ending[0]!.reason ?? "", /the host restarted while it was running/);
    assert.deepEqual(second.noted.length, 1, "and one on the exception list");
    assert.deepEqual(second.said, ["morning-brief"], "and a person is told today's run is not coming");
    assert.equal(lines().some(line => line.event === "held"), false, "a restart is not the routine failing: nothing is paused for it");

    // A further restart finds the run ended: nothing is written or said a second time.
    clock = at("2026-08-20T09:10:00");
    const third = restart();
    await third.next.tick();
    assert.equal(lines().filter(line => line.event === "finished").length, 1);
    assert.deepEqual([third.noted, third.said], [[], []]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rerunMissed never resumes a hold and consumes only the missed window shown (INV-2960)", async () => {
  const dir = tempDir("agentbox-schedule-rerun-");
  try {
    const path = join(dir, "routine-runs.jsonl");
    let runs = 0;
    const skill = {
      slug: "morning-brief", name: "Morning brief", description: "brief", path: "/skills/morning-brief/SKILL.md",
      schedule: scheduleOf("0 9 * * *"), runAs: "agent-ada",
    };
    const scheduler = new Scheduler({
      due: async () => [skill],
      run: async () => { runs++; },
      defaultAgent: () => "agent-ada",
      path,
    });
    scheduler.holds.hold("morning-brief", { code: "consecutive_failures", text: "3 consecutive failures" }, "2026-08-20T09:00:00.000Z", "host");
    assert.ok(scheduler.holds.holdOf("morning-brief"), "routine starts host-held");

    const stale = { since: "2026-08-20T09:00:00.000Z", count: 1 };
    assert.equal((await scheduler.rerunMissed(skill.slug, undefined, stale)).ok, false);
    assert.ok(scheduler.holds.holdOf(skill.slug), "a refused catch-up did not turn the schedule on");
    scheduler.resume(skill.slug, "Chris");
    assert.equal((await scheduler.rerunMissed(skill.slug, undefined, stale)).ok, false);
    scheduler.skip(skill, { code: "host_down", text: "the host was away" });
    const current = scheduler.stalls.of(skill.slug)!;
    assert.equal((await scheduler.rerunMissed(skill.slug, undefined, { ...current, count: 2 })).ok, false);
    assert.equal((await scheduler.rerunMissed(skill.slug, undefined, current)).ok, true);
    assert.equal((await scheduler.rerunMissed(skill.slug, undefined, current)).ok, false);
    assert.equal(runs, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listener identity follows durable admission across restart, not reads, text or bare message IDs", async () => {
  const path = join(tempDir("listener-admission-"), "runs");
  let fail = true;
  const seen: string[] = [];
  const open = () => new Scheduler({
    path, due: async () => [], defaultAgent: () => "ada",
    listeners: async () => {
      if (fail) { fail = false; throw new Error("offline"); }
      return ["a", "b"].map(slug => ({ slug, name: slug, path: "/p", match: "/observe/i" }));
    },
    run: async (_agent, _prompt, chat) => { seen.push(chat!); return { result: "done" }; },
  });
  const first = open(), message = { chatKey: "test:room", messageId: "unique-id", text: "observe" };
  assert.deepEqual(await first.heard(message), []);
  assert.deepEqual(await first.heard(message), ["a", "b"]);
  await new Promise(resolve => setImmediate(resolve));
  const next = open();
  assert.deepEqual(await next.heard({ ...message, text: "observe again" }), []);
  assert.deepEqual(await next.heard({ ...message, chatKey: "test:other" }), ["a", "b"]);
  assert.deepEqual(seen, ["test:room", "test:room", "test:other", "test:other"]);
  assert.equal(readFileSync(path, "utf8").includes(message.messageId), false);
});

test("a listener pattern cannot hold the scheduler indefinitely", async () => {
  const { listenerMatches } = await import("./routine-kinds.ts");
  let failed = false;
  assert.equal(listenerMatches("/^(a+)+$/", "a".repeat(64) + "b", () => { failed = true; }), false);
  assert.equal(failed, true);
  assert.equal(listenerMatches("/a+/i", "A"), true);
});

// INV-2098. Retry runs a routine by its name, and a webhook-only routine's failed run was started by a request the host does
// not keep: its entry must not offer a Retry that fails with "No scheduled skill", and must say who can repeat it.
test("a failed run a webhook started has no Retry on its entry, and the entry says to ask the caller to send it again", async () => {
  const { ExceptionLedger, noteRoutineEnd, retryException, RESEND } = await import("./exceptions.ts");
  const { attentionFor } = await import("./attention.ts");
  const { exceptionRoute } = await import("../web/exception-routes.ts");
  const ledger = new ExceptionLedger(join(tempDir("webhook-retry-"), "exceptions.jsonl"));
  const scheduler = new Scheduler({
    due: async () => [], hooked: async () => [{ slug: "intake", name: "Intake", path: "/p", webhook: true }], defaultAgent: () => "ada", path: null, log: () => {},
    run: async () => { throw new Error("model unavailable"); },
    finished: (skill, agent, result, reason, code, ids, run, inspect) => noteRoutineEnd(ledger, skill.slug, agent, result, reason, code, ids, run, inspect),
  });
  await scheduler.fireWebhook({ slug: "intake" }, "order 4417");
  await turn();
  const entry = ledger.list().find(e => e.kind === "routine" && e.subject === "intake");
  assert.ok(entry !== undefined, "the failed run is on the exception list");
  assert.deepEqual([entry.work?.inspect, entry.work?.event], [true, true], "marked as started by an outside event");

  let ranByName = 0;
  const retried = await retryException(ledger, entry.id, "Chris", {
    rerunTurn: async () => {}, redeliver: async () => ({ tried: 0, sent: 0 }), reconnectBox: async () => ({ connected: true, detail: "" }),
    runRoutine: async key => { ranByName += 1; return scheduler.runNow(key); },
  });
  assert.deepEqual([retried, ranByName], [{ ok: false, detail: RESEND }, 0], "no run by name that could only fail, and the answer says what to do");
  assert.match(RESEND, /ask whoever sent it to send it again/);

  const listed = await exceptionRoute("GET /api/exceptions", { ledger, mayRead: () => true, readJson: async () => ({}), titleOf: () => undefined,
    retry: { rerunTurn: async () => {}, redeliver: async () => ({ tried: 0, sent: 0 }), reconnectBox: async () => ({ connected: true, detail: "" }), runRoutine: async () => ({ ok: true }) } } as never);
  const row = JSON.stringify(listed?.body);
  assert.match(row, /"retryable":false/, "the page is told not to offer Retry");
  assert.match(row, /"event":true/, "and why, so it can say who repeats it");

  ledger.hand(entry.id, "host");
  const items = attentionFor({ principalId: "p1", identities: [], tasks: [], questions: [], nameOf: id => id, exceptionsHanded: ledger.list().filter(e => e.handedAt !== undefined) }).mine;
  assert.equal(items.find(item => item.ref === entry.id)?.resolution?.kind, "resend", "handed to a person, it is a resend, not a Retry");
});
