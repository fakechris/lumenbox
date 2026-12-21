import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A routine with a check of its own, on the real stack with a scripted model (docs/43): the scheduler, the run ledger
 * on disk, `runRoutine`, the bus and the registry are the real ones; the box is the episode's, with a shell that plays
 * the routine's script over the box's own files.
 *
 * It simulates the week the item describes — 1,008 ten-minute windows — which costs under two seconds, because the
 * point of the item is that nearly all of them start nothing.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentBus } from "../agents/bus.ts";
import { conversationIdle } from "../agents/conversation-idle.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { runEpisode, type Script } from "./scenario.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

// ── 2026-12-03, a routine with nothing to do, every ten minutes (INV-2653, docs/117) ─────────
//
// A routine ran a whole turn at every window whether or not there was anything for it: one with nothing to do cost
// 286,000 tokens, and to avoid it the agent kept a cursor file from inside its own turns and missed a page. The
// question "is there anything new" now belongs to a script the routine names, which the host runs in the box first.

const DAYS = 7;
const STATE = "/home/box/work/.lumenbox/routine-state/order-watch", QUEUE = "/home/box/work/orders.txt";

/** The routine's script, played over the box's files: how many lines the queue has against how many it saw last time, kept in its own directory. */
function orderCheck(files: Map<string, string>, shell: { calls: string[]; broken: boolean }) {
  return async (command: string) => {
    shell.calls.push(command);
    const state = / sh \.\/check\.sh (\S+);/.exec(command)?.[1];
    assert.ok(state !== undefined && command.includes("cd /home/box/work/skills/order-watch "), `the box was asked for the routine's script from its own folder: ${command}`);
    if (command.startsWith(`rm -rf ${state} `)) for (const path of [...files.keys()]) if (path.startsWith(`${state}/`)) files.delete(path);
    if (shell.broken) return { stdout: "", stderr: "curl: (6) could not resolve host: orders.example", exit_code: 6, timed_out: false };
    const seen = Number(files.get(`${state}/seen`) ?? 0), now = (files.get(QUEUE) ?? "").split("\n").filter(line => line !== "").length;
    files.set(`${state}/seen`, String(now));
    return { stdout: now > seen ? `run: ${now - seen} new order${now - seen === 1 ? "" : "s"}, the latest ${(files.get(QUEUE) ?? "").trim().split("\n").at(-1)}\n` : "skip\n", stderr: "", exit_code: 0, timed_out: false };
  };
}

test("a routine whose check finds nothing new starts no turn: every idle window is one 'unchanged' line, a change is one run, a failing check runs the turn and says so, and a restart keeps what the script saw (INV-2653)", { timeout: 120_000 }, async () => {
  const { mock } = await import("node:test");
  const { parseSchedule, Scheduler } = await import("./schedule.ts");
  const { runRoutine } = await import("./scenario-routine.ts");
  const { boxCheck } = await import("./routine-check.ts");
  const { PolicyGate } = await import("./policy.ts");
  const dir = tempDir("agentbox-routine-check-");
  const MINUTE = 60_000, start = Date.parse("2026-12-07T00:00:00Z");
  mock.timers.enable({ apis: ["Date"], now: start });
  const parsed = parseSchedule("@every 10m");
  assert.ok("schedule" in parsed);
  const routine = { slug: "order-watch", name: "Order watch", path: "/home/box/work/skills/order-watch/SKILL.md", schedule: parsed.schedule, whenIdle: "run", check: "check.sh", end: { maxRuns: 6 } };
  // Every model call of the episode, by the turn's opening: the whole of what the routine cost.
  const openings: string[] = [];
  const script: Script = ({ messages }) => {
    if (JSON.stringify(messages.at(-1)?.content ?? "").includes("Routine outcome recorded")) return { say: "Handled the new orders." };
    openings.push(JSON.stringify(messages.findLast(message => message.role === "user" && JSON.stringify(message.content).includes("[scheduled]"))?.content ?? "<not a routine's turn>"));
    return { call: "ReportRoutineOutcome", input: { outcome: "done", summary: "Handled the new orders." } };
  };
  const shell = { calls: [] as string[], broken: false };
  let result: Awaited<ReturnType<typeof runEpisode>> | undefined;
  try {
    result = await runEpisode({
      team: [{ name: "Nova" }], says: [], script, maxRounds: 10_000, files: { [QUEUE]: "4415\n" },
      drive: async ({ bus, registry, frontId, files }: { bus: AgentBus; registry: AgentRegistry; frontId: string; files: Map<string, string> }) => {
        const pending: Promise<unknown>[] = [];
        const policy = new PolicyGate({ path: join(dir, "policy.jsonl") });
        // The box the agent lives in, as the registry has it, with the script's shell; the gate is a real one over its own ledger.
        const check = boxCheck({ registry, boxFor: () => ({ exec: orderCheck(files, shell) }), boxEntryOf: agentId => registry.boxOf(agentId), policy });
        /** A host process: the scheduler reads the run list back from disk, and nothing in memory is carried over. */
        const host = () => new Scheduler({
          due: async () => [routine] as never,
          check,
          run: (agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, _urgency, token) => {
            const run = runRoutine({
              registry, bus, usage: { spentByTurns: () => 0 },
              prompt: (who, text, options) => registry.withContext(who, options.conversation ?? "main", async () => {
                bus.sendFromUser(who, text, fixtureAdmission(options));
                await bus.runExclusive(who, { userDriven: true, conversation: options.conversation ?? "main" });
              }),
              settleIn: (agentId, conversation) => conversationIdle(bus, agentId, conversation),
            }, { agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, run: token });
            pending.push(run.catch(() => {}));
            return run;
          },
          defaultAgent: () => frontId,
          path: join(dir, "schedules.jsonl"),
        });
        let scheduler = host(), minute = 0;
        const windows = async (count: number) => {
          for (let n = 0; n < count; n++) {
            minute += 10;
            mock.timers.setTime(start + minute * MINUTE);
            await scheduler.tick();
            while (pending.length > 0) await Promise.all(pending.splice(0));
            await new Promise(resolve => setImmediate(resolve));
          }
        };
        const list = () => scheduler.runs("order-watch", 100_000).reverse();
        const count = (outcome: string) => list().filter(run => run.outcome === outcome).length;

        // Not relied on until it has been tried (INV-2874): the window runs as it did before the check, the script is not run
        // against the routine's own directory, and the turn is told the check is waiting to be tried.
        await windows(1);
        assert.deepEqual([openings.length, shell.calls.length, list().map(run => run.outcome)], [1, 0, ["done"]]);
        assert.match(openings[0]!, /\[host\] This routine's check \(`check\.sh`\) is not relied on yet \(it has not been tried\), so it was not run and this window ran as it did before\./);
        openings.splice(0);
        const tried = await scheduler.checks.try("order-watch");
        assert.ok(tried.ok);
        assert.deepEqual(tried.tried, [{ verdict: "changed", said: "1 new order, the latest 4415" }, { verdict: "unchanged" }], "tried: with nothing seen it says run, and again straight after it says skip");
        assert.ok(tried.check.ready && !files.has(`${STATE}/seen`), "which is both answers, and the routine's own directory is still empty");

        // Its first window: the order already in the queue is new to it.
        await windows(1);
        assert.equal(openings.length, 1);
        assert.match(openings[0]!, /\[host\] This routine's check \(`check\.sh`\) ran before this turn and found something new\. It said: 1 new order, the latest 4415\./, "the turn is told what the script found, as the host's note");
        assert.equal(files.get(`${STATE}/seen`), "1", "and the script's cursor is in its own directory under the work directory");

        // Nothing arrives for most of the simulated time, across a restart of the host.
        const idle = DAYS * 144 - 20, restartAt = Math.floor(idle / 2);
        await windows(restartAt);
        scheduler = host();
        await windows(idle - restartAt);
        assert.equal(openings.length, 1, `${idle} windows with nothing new made no model call at all`);
        assert.equal(count("unchanged"), idle, "and each is one line on the run list saying so");
        assert.deepEqual([count("skipped"), count("failed"), scheduler.stalls.of("order-watch"), scheduler.holds.streakOf("order-watch")], [0, 0, undefined, 0], "none of them a skip, a stall or a failure");
        assert.ok((await scheduler.status())[0]?.check?.ready, "after the restart the check is still relied on, and the script still knows what it saw");

        // Two orders arrive between windows: one run, told what is new.
        files.set(QUEUE, "4415\n4416\n4417\n");
        await windows(3);
        assert.equal(openings.length, 2, "a change is one run, and the windows after it are quiet again");
        assert.match(openings[1]!, /found something new\. It said: 2 new orders, the latest 4417\./);
        assert.deepEqual(list().slice(-3).map(run => [run.outcome, run.check]), [["done", "changed"], ["unchanged", undefined], ["unchanged", undefined]]);

        // The script breaks. The routine does not go quiet: the turn runs, and both it and the run list say the check failed.
        shell.broken = true;
        await windows(1);
        assert.equal(openings.length, 3);
        assert.match(openings[2]!, /\[host\] This routine's check \(`check\.sh`\) failed, so the host does not know whether anything changed and started this run anyway: it exited 6: curl: \(6\) could not resolve host: orders\.example\./);
        assert.deepEqual([list().at(-1)?.outcome, list().at(-1)?.check], ["done", "failed"]);
        shell.broken = false;
        await windows(1);
        assert.equal(list().at(-1)?.outcome, "unchanged", "mended, it is asked again and believed");

        const status = (await scheduler.status())[0]!;
        assert.deepEqual([status.runsCounted, status.ended], [4, undefined], `its max_runs of 6 counts the 4 runs that happened (the untried window's among them), not the ${idle + 4} windows that found nothing`);
        assert.ok(openings.every(opening => opening.includes("[scheduled]")), "every model call since the trial was one of those three turns");
        assert.equal(registry.readTranscript(frontId).length, 0, "and none of it touched the main conversation");
      },
    });
    assert.deepEqual(result.score.refusals, []);
  } finally {
    mock.timers.reset();
    result?.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
