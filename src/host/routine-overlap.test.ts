import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Scheduler, parseSchedule, type Scheduled } from "./schedule.ts";
import { parseSkillFile, skillFrom } from "./skills.ts";
import { routinesOf } from "./routine-kinds.ts";
useTempDirCleanup();
const turn = () => new Promise(resolve => setImmediate(resolve));

test("a recurring skill can explicitly choose sampling; an unsupported policy cannot silently skip", () => {
  for (const overlap of ["skip", "coalesce", "ignore"]) {
    const result = skillFrom("sample", parseSkillFile("---\ndescription: Example\nschedule: 0 9 * * 1\noverlap: " + overlap + "\n---\nbody"));
    if (overlap === "ignore") assert.ok("problem" in result);
    else {
      if ("problem" in result) throw Error(result.problem);
      assert.equal(routinesOf("box", [result.skill]).scheduled[0]?.overlap, overlap);
    }
  }
});

test("two overlaps yield one follow-up after restart, respecting pause, ownership and explicit skip", async () => {
  for (const sample of [true, false]) {
    const parsed = parseSchedule("@every 15m");
    if ("problem" in parsed) throw Error(parsed.problem);
    let clock = Date.parse("2026-12-01T13:30:00Z"), release = () => {}, agent = "ada";
    const skill: Scheduled = { slug: "work", name: "Work", path: "/p", schedule: parsed.schedule, ...(sample ? { overlap: "skip" } : {}) };
    const prompts: string[] = [];
    const options = {
      due: async () => [skill], defaultAgent: () => agent, path: join(tempDir("timer-"), "runs.jsonl"),
      now: () => new Date(clock), run: async (_: string, prompt: string) => {
        prompts.push(prompt);
        if (prompts.length === 1) await new Promise<void>(r => { release = r; });
      },
    };
    const first = new Scheduler(options);
    await first.tick();
    for (let i = 0; i < 2; i++) { clock += 900_000; await first.tick(); }
    assert.equal(prompts.length, 1);
    clock += 180_000;
    release(); await turn();
    const next = new Scheduler(options);
    assert.deepEqual((await next.status())[0]?.windowTiming, { completed: 1, over: 1 });
    skill.paused = true;
    await next.tick();
    skill.paused = false;
    agent = "bob";
    await next.tick();
    assert.equal(prompts.length, 1);
    agent = "ada";
    await Promise.all([next.tick(), next.tick()]);
    await turn();
    if (!sample) {
      assert.match(prompts[1]!, /Coalesced overlapping triggers: 2/);
      assert.doesNotMatch(prompts[1]!, /Nothing ran in that time|undefined/);
    }
    await new Scheduler(options).tick();
    assert.equal(prompts.length, sample ? 1 : 2);
  }
});
