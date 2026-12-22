import { parentScope } from "./testing/recovery-owner.ts";
/** The watch on a command a turn let go of (INV-1461): its end wakes the agent under the job's policy (INV-1613), ends close together share one wake, the cap kills it, a chosen job is never touched. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { JOB_WATCH_CAP_MS, JobWatch, jobEndedNote, mergedEndsNote, stopAndConfirmJob, type JobWatchBox } from "./job-watch.ts";

import { BoxGenerations } from "./box-generation.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function fakeBox(script: { running: boolean; exit_code?: number; exitUnknown?: true; tail?: string }[]): JobWatchBox & { killed: string[]; waits: number } {
  const box = {
    killed: [] as string[],
    waits: 0,
    async waitForJob(request: { job_id: string }) {
      box.waits += 1;
      const step = script.shift() ?? { running: false, exit_code: 0 };
      return { ...step, log_path: `/jobs/${request.job_id}.log`, tail: step.tail ?? "", reason: step.running ? "timeout" : "exited" };
    },
    async killJob(jobId: string) { box.killed.push(jobId); },
  };
  return box;
}

/**
 * Waits for what the test expects, then a little longer. A fixed 40 ms was enough on an idle machine
 * and not under a loaded suite (INV-1829): what should happen is waited for, up to two seconds; the
 * pause after it is what shows something happening that should not.
 */
async function settle(reached?: () => boolean, ms = 40): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (reached !== undefined && !reached() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  await new Promise(resolve => setTimeout(resolve, ms));
}

test("a lost job watch uses its owning Box and leaves exit unconfirmed", async () => {
  const owners: (string | undefined)[] = [];
  const box: JobWatchBox = {
    async waitForJob() { throw new Error("No job job-attached"); },
    async killJob() {},
  };
  const watch = new JobWatch({
    box: agentId => { owners.push(agentId); return agentId === "attached-agent" ? box : undefined; },
    wake: async () => {},
    log: () => {},
    lostAfterMs: 0, // given up at once: a box that fails is otherwise asked again for ten minutes first (INV-2851)
  });
  watch.watch({ agentId: "attached-agent", conversation: "fork/attached", jobId: "job-attached", command: "sleep 60" });
  await settle(() => watch.openJobs("attached-agent", "fork/attached").length === 0);
  assert.deepEqual(owners, ["attached-agent"]);
  assert.match(watch.takeUnconfirmedStops("attached-agent", "fork/attached")[0] ?? "", /job-attached.*could not verify exit/);
});

test("a daemon-restart interrupted status does not confirm process termination", async () => {
  let killed = 0;
  const result = await stopAndConfirmJob({
    killJob: async () => { killed += 1; },
    waitForJob: async () => ({ running: false, interrupted: true, reason: "exited", log_path: "", tail: "" }),
  }, "job-interrupted");
  assert.equal(killed, 1);
  assert.equal(result.confirmed, false);
  assert.match(result.reason ?? "", /exit unknown/);
});

test("a failed job wakes the agent once in its conversation with the exit and the tail; the watch is then closed", async () => {
  const box = fakeBox([{ running: true }, { running: false, exit_code: 2, tail: "3 tests failed" }]);
  const woken: { agentId: string; conversation: string; text: string }[] = [];
  const watch = new JobWatch({ box: () => box, wake: async (agentId, conversation, text) => { woken.push({ agentId, conversation, text }); }, log: () => {}, pollMs: 5, mergeMs: 5 });
  watch.watch({ agentId: "a1", conversation: "feishu-oc_1", jobId: "job-aaaaaaaa", command: "npm test" });
  assert.equal(watch.openJobs("a1", "feishu-oc_1").length, 1);
  await settle(() => woken.length >= 1);
  assert.equal(woken.length, 1);
  assert.deepEqual([woken[0]!.agentId, woken[0]!.conversation], ["a1", "feishu-oc_1"]);
  assert.match(woken[0]!.text, /finished with exit code 2: job-aaaaaaaa[\s\S]*3 tests failed/);
  assert.equal(box.waits, 2);
  assert.deepEqual(box.killed, []);
  assert.equal(watch.openJobs("a1", "feishu-oc_1").length, 0);
});

test("by default an exit 0 does not wake: it is recorded for the next turn, and taking the record clears it", async () => {
  const box = fakeBox([{ running: false, exit_code: 0, tail: "all green" }]);
  const woken: string[] = [];
  const logged: string[] = [];
  const watch = new JobWatch({ box: () => box, wake: async (_a, _c, text) => { woken.push(text); }, log: line => logged.push(line), pollMs: 5, mergeMs: 5 });
  watch.watch({ agentId: "a1", conversation: "main", jobId: "job-ok", command: "sleep 20; curl -s http://host/api" });
  await settle(() => watch.openJobs("a1", "main").length === 0);
  assert.deepEqual(woken, []);
  const recorded = watch.takeRecorded("a1", "main");
  assert.equal(recorded.length, 1);
  assert.deepEqual([recorded[0]!.jobId, recorded[0]!.exit_code, recorded[0]!.log_path], ["job-ok", 0, "/jobs/job-ok.log"]);
  assert.deepEqual(watch.takeRecorded("a1", "main"), []);
  assert.deepEqual(watch.takeRecorded("a1", "other"), []);
  assert.ok(logged.some(line => /job-ok: ended \(exit 0\); recorded for a1's next turn \(on_end wake_on_failure\)/.test(line)));
});

test("on_end wake wakes on exit 0; record never wakes, even on failure; wake_when wakes on a matching line", async () => {
  const woken: string[] = [];
  const watch = new JobWatch({ box: () => fakeBox([{ running: false, exit_code: 0, tail: "ok" }]), wake: async (_a, _c, text) => { woken.push(text); }, log: () => {}, pollMs: 5, mergeMs: 5 });
  watch.watch({ agentId: "a1", conversation: "c1", jobId: "job-w", command: "make", onEnd: "wake" });
  await settle(() => woken.length >= 1);
  assert.equal(woken.length, 1);
  assert.match(woken[0]!, /exit code 0: job-w/);

  const failing = fakeBox([{ running: false, exit_code: 1, tail: "boom" }]);
  const quiet = new JobWatch({ box: () => failing, wake: async (_a, _c, text) => { woken.push(text); }, log: () => {}, pollMs: 5, mergeMs: 5 });
  quiet.watch({ agentId: "a1", conversation: "c2", jobId: "job-r", command: "make", onEnd: "record" });
  await settle(() => quiet.openJobs("a1", "c2").length === 0);
  assert.equal(woken.length, 1);
  assert.equal(quiet.takeRecorded("a1", "c2").length, 1);

  const ready = fakeBox([{ running: false, exit_code: 0, tail: "listening on 8080" }]);
  const named = new JobWatch({ box: () => ready, wake: async (_a, _c, text) => { woken.push(text); }, log: () => {}, pollMs: 5, mergeMs: 5 });
  named.watch({ agentId: "a1", conversation: "c3", jobId: "job-l", command: "serve", onEnd: "wake_on_failure", wakeWhen: "listening" });
  await settle(() => woken.length >= 2);
  assert.equal(woken.length, 2);
  assert.match(woken[1]!, /job-l/);
});

test("ends that wake within one window are merged into a single wake; a different conversation gets its own", async () => {
  const woken: { conversation: string; text: string }[] = [];
  const watch = new JobWatch({ box: () => fakeBox([{ running: false, exit_code: 1, tail: "x" }]), wake: async (_a, conversation, text) => { woken.push({ conversation, text }); }, log: () => {}, pollMs: 5, mergeMs: 30 });
  for (let i = 0; i < 5; i++) watch.watch({ agentId: "a1", conversation: "main", jobId: `job-${i}`, command: `step ${i}` });
  watch.watch({ agentId: "a1", conversation: "fork-1", jobId: "job-f", command: "other" });
  await settle(() => woken.length >= 2, 80);
  assert.equal(woken.length, 2);
  const main = woken.find(w => w.conversation === "main")!;
  assert.match(main.text, /^\[5 commands you started earlier ended within a few seconds of each other; all of them follow.\]/);
  for (let i = 0; i < 5; i++) assert.match(main.text, new RegExp(`exit code 1: job-${i}`));
  assert.match(woken.find(w => w.conversation === "fork-1")!.text, /^\[A command you started earlier/);
  assert.equal(mergedEndsNote(["one"]), "one");
});

test("past the cap the job is killed and the agent told so; watching the same job twice watches it once; an uncapped job is left alone", async () => {
  let clock = 0;
  const box = fakeBox([{ running: true }, { running: true }, { running: false, exit_code: 137, exitUnknown: true }]);
  const woken: string[] = [];
  const watch = new JobWatch({ box: () => box, wake: async (_a, _c, text) => { woken.push(text); }, log: () => {}, pollMs: 5, capMs: 100, mergeMs: 5, now: () => clock });
  watch.watch({ agentId: "a1", conversation: "c", jobId: "job-bbbbbbbb", command: "sleep 999" });
  watch.watch({ agentId: "a1", conversation: "c", jobId: "job-bbbbbbbb", command: "sleep 999" });
  assert.equal(watch.openJobs("a1", "c").length, 1);
  clock = 1_000;
  await settle(() => woken.length >= 1);
  assert.deepEqual(box.killed, ["job-bbbbbbbb"]);
  assert.equal(woken.length, 1);
  assert.match(woken[0]!, /was stopped after 30 minutes/);
  assert.match(jobEndedNote({ agentId: "a", conversation: "c", jobId: "job-x", command: "x", startedAt: 0 }, { log_path: "/l", tail: "" }, true), new RegExp(`${Math.round(JOB_WATCH_CAP_MS / 60_000)} minutes`));

  // A background job the agent asked to hear about: past the cap it is still running and still not killed.
  const server = fakeBox([{ running: true }, { running: true }, { running: true }, { running: false, exit_code: 0 }]);
  const uncapped = new JobWatch({ box: () => server, wake: async (_a, _c, text) => { woken.push(text); }, log: () => {}, pollMs: 5, capMs: 100, mergeMs: 5, now: () => clock });
  uncapped.watch({ agentId: "a1", conversation: "c", jobId: "job-srv", command: "node server.js", onEnd: "wake", capped: false });
  clock = 5_000;
  await settle(() => woken.length >= 2, 60);
  assert.deepEqual(server.killed, []);
  assert.equal(woken.length, 2);
  assert.match(woken[1]!, /exit code 0: job-srv/);
});

test("the wake a job's end owes is written down as the watch begins and outlives the host: a new process over the same ledger watches the job again and wakes the agent once; a record-only job owes nothing; a job the box no longer knows is said to be unknown (INV-2652)", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { PendingWork } = await import("./pending-work.ts");
  const dir = tempDir("agentbox-job-wake-");
  try {
    const path = join(dir, "pending-work.jsonl");
    const owed = () => new PendingWork(path).open().filter(row => row.kind === "job-wake").map(row => String(row.data?.jobId));
    const woken: string[] = [];
    /** One host process: its own watch and its own handle on the ledger file. */
    const host = (box: JobWatchBox | undefined, lostAfterMs = 0) => { // 0: a box that cannot answer is given up at once; by default it is asked again for ten minutes (INV-2851)
      const ledger = new PendingWork(path);
      return new JobWatch({ box: () => box, ledger: () => ledger, wake: async (_a, conversation, text) => { woken.push(`${conversation}: ${text}`); }, log: () => {}, pollMs: 5, mergeMs: 5, lostAfterMs });
    };

    // The first process starts watching a build and dies before it ends.
    const stillRunning: JobWatchBox = { waitForJob: () => new Promise(() => {}), killJob: async () => {} };
    const first = host(stillRunning);
    first.watch({ scope: parentScope("a1", "feishu-oc_1"), agentId: "a1", conversation: "feishu-oc_1", jobId: "job-build", command: "npm run build", onEnd: "wake" });
    first.watch({ agentId: "a1", conversation: "feishu-oc_1", jobId: "job-poll", command: "sleep 20; curl -s http://host/api", onEnd: "record" });
    first.watch({ scope: parentScope("a1", "main"), agentId: "a1", conversation: "main", jobId: "job-gone", command: "make deploy" });
    assert.deepEqual(owed(), ["job-build", "job-gone"], "durable before the turn moves on; an end that only goes on the record owes no wake");

    // The box returned an exit to Jobs, but the host died before persisting the tool result.
    const { jobsTool } = await import("./jobs-tool.ts");
    const result = await jobsTool({ action: "wait", job_id: "job-build" },
      { agent: { id: "a1" }, conversation: "feishu-oc_1", jobWatch: first } as Parameters<typeof jobsTool>[1],
      { waitForJob: async () => ({ job_id: "job-build", reason: "exited", running: false, exit_code: 0, tail: "build ready", log_path: "/tmp/build.log" }) } as unknown as Parameters<typeof jobsTool>[2],
      () => false);
    assert.ok(result.afterPersist);
    first.watch({ agentId: "a1", conversation: "routine/old", jobId: "legacy", command: "task", onEnd: "wake" });
    first.watch({ scope: parentScope("a1", "child"), agentId: "a1", conversation: "child", jobId: "inherited", command: "task", onEnd: "wake",
      execution: { root: "run", boot: "old", id: "inherited", parent: "turn" } });
    first.stop();
    assert.deepEqual(owed(), ["job-build", "job-gone", "legacy", "inherited"]);

    // A new process: nothing in memory, the ledger on disk, the build finished meanwhile and one job the box has forgotten.
    const after: JobWatchBox = {
      async waitForJob(request) {
        if (request.job_id === "job-gone") throw new Error("No job job-gone");
        return { running: false, exit_code: 0, log_path: `/jobs/${request.job_id}.log`, tail: "built in 41s", reason: "exited" };
      },
      async killJob() {},
    };
    const second = host(after);
    assert.equal(second.recover(), 2);
    await settle(() => woken.length >= 2);
    assert.equal(woken.length, 2);
    assert.match(woken.find(text => text.startsWith("feishu-oc_1"))!, /finished with exit code 0: job-build[\s\S]*built in 41s/, "woken in the conversation it was started from, though the exit was 0: the policy it was started with");
    assert.match(woken.find(text => text.startsWith("main"))!, /was being watched when the host restarted, and its end could not be read: job-gone[\s\S]*Whether it finished is not known/);
    assert.deepEqual(owed(), [], "settled once the agent has been told");
    assert.equal(host(after).recover(), 0, "a third start has nothing left to wake for");

    // A box that is not connected yet: the wake stays owed for the next start.
    const third = host(stillRunning);
    third.watch({ scope: parentScope("a1", "main"), agentId: "a1", conversation: "main", jobId: "job-later", command: "npm test", onEnd: "wake" });
    const waiting = host(undefined, 60_000);
    assert.equal(waiting.recover(), 1);
    await settle();
    assert.deepEqual(owed(), ["job-later"]);
    waiting.stop(); third.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a job past the cap is asked about before it is stopped: one that ended meanwhile reports its own exit and gets no kill, one still running is stopped (INV-3403)", async () => {
  for (const [script, kills, says] of [
    [[{ running: false, exit_code: 0 }], [], /finished with exit code 0/],
    [[{ running: false, exit_code: 1 }], [], /finished with exit code 1/],
    [[{ running: true }, { running: false, exit_code: 143, exitUnknown: true }], ["job-long"], /was stopped after 30 minutes/],
    // It ended by itself as the stop was on its way: whatever the code, it is the command's own.
    [[{ running: true }, { running: false, exit_code: 0 }], ["job-long"], /finished with exit code 0/],
    [[{ running: true }, { running: false, exit_code: 1 }], ["job-long"], /finished with exit code 1/],
  ] as const) {
    const box = fakeBox([...script]), woken: string[] = [];
    const watch = new JobWatch({ box: () => box, wake: async (_a, _c, text) => { woken.push(text); }, log: () => {}, mergeMs: 5 });
    watch.watch({ agentId: "a1", conversation: "main", jobId: "job-long", command: "npm run build", onEnd: "wake", startedAt: Date.now() - 45 * 60_000 }, true);
    await settle(() => woken.length > 0);
    assert.deepEqual(box.killed, kills);
    assert.match(woken[0]!, says);
  }
});

test("told to stop is not stopped: a job still running after it is asked about again, and its real end or the plain unknown is what is said (INV-3403)", async () => {
  const running = { running: true };
  const start = (script: Parameters<typeof fakeBox>[0], lostAfterMs?: number) => {
    const box = fakeBox(script), woken: string[] = [], ended: { killed?: boolean }[] = [];
    // The stop itself cannot be sent; the box still answers about the job.
    box.killJob = async jobId => { box.killed.push(jobId); throw new Error("connection reset"); };
    const watch = new JobWatch({ box: () => box, wake: async (_a, _c, text) => { woken.push(text); }, log: () => {}, mergeMs: 5, retryMs: 5, lostAfterMs, ended: (_job, end) => { ended.push(end); } });
    watch.watch({ agentId: "a1", conversation: "main", jobId: "job-long", command: "npm run build", onEnd: "wake", startedAt: Date.now() - 45 * 60_000 }, true);
    return { box, watch, woken, ended };
  };
  const held = start(Array.from({ length: 5_000 }, () => running));
  await settle(() => held.box.killed.length >= 3);
  assert.deepEqual([held.woken, held.ended], [[], []], "nothing is said or settled while the box says it runs");
  assert.equal(held.watch.openJobs("a1", "main").length, 1);
  held.watch.stop();

  const own = start([running, running, running, running, { running: false, exit_code: 2 }]);
  await settle(() => own.woken.length > 0);
  assert.match(own.woken[0]!, /finished with exit code 2/);
  const late = start([running, running, { running: false, exit_code: 1, exitUnknown: true }]);
  await settle(() => late.woken.length > 0);
  assert.match(late.woken[0]!, /was stopped after 30 minutes/);

  const never = start(Array.from({ length: 5_000 }, () => running), 30);
  await settle(() => never.woken.length > 0);
  assert.equal(never.woken.length, 1);
  assert.match(never.woken[0]!, /has not been seen to end/);
  assert.doesNotMatch(never.woken[0]!, /was stopped/);
  assert.deepEqual(never.ended, [], "no end is recorded for it");
});

test("the merge window keeps an unread failure after a completed wait", async () => {
  const outcomes: string[] = [], released: string[] = [], woken: string[] = [];
  const box = fakeBox([{ running: false, exit_code: 1 }, { running: false, exit_code: 2 }]);
  const work = { id: "export-work", owner: "tester", conversation: "fixture", generation: 1, epoch: 0 };
  const watch = new JobWatch({
    box: () => box, log: () => {}, mergeMs: 20,
    ended: job => { outcomes.push(job.jobId); }, released: job => { released.push(job.jobId); },
    wake: async (_agent, _conversation, _text, _work, receipts) => { woken.push(...receipts!.map(row => row.jobId)); },
  });
  try {
    for (const jobId of ["first-export", "second-export"]) {
      watch.watch({ agentId: "tester", conversation: "fixture", work, jobId, command: "export", onEnd: "wake" });
    }
    // Both box waits have settled, and both receipts are in the same merge window.
    await Promise.resolve();
    assert.deepEqual(outcomes, ["first-export", "second-export"]);
    const end = { exit_code: 1, log_path: "/tmp/output", tail: "failed" };
    await watch.received("tester", "fixture", { ...work, generation: 2 }, "second-export", end);
    await watch.received("tester", "fixture", work, "first-export", end);
    assert.deepEqual(watch.openJobs("tester", "fixture").map(job => job.jobId), ["second-export"]);
    await settle(() => woken.length > 0);
    assert.deepEqual(woken, ["second-export"]);
    assert.deepEqual(outcomes, ["first-export", "second-export"]);
    assert.deepEqual(released.sort(), ["first-export", "second-export"]);
  } finally { watch.stop(); }
});

test("a recovered watch reports an observation that could not be recorded", async () => {
  const messages: string[] = [];
  const watch = new JobWatch({
    box: () => fakeBox([{ running: false, exit_code: 2 }]), log: () => {}, mergeMs: 5,
    observed: () => { throw Error("fixture ledger unavailable"); },
    wake: async (_agent, _conversation, text) => { messages.push(text); },
  });
  try {
    watch.watch({ agentId: "tester", conversation: "main", jobId: "export", command: "export-fixture" }, true);
    await settle(() => messages.length > 0);
    assert.match(messages[0]!, /fixture ledger unavailable/);
  } finally { watch.stop(); }
});

test("parallel job endings share a wake without consuming the last job’s notification", async () => {
  const { MERGE_WINDOW_MS } = await import("./job-watch.ts");
  assert.equal(MERGE_WINDOW_MS, 30_000);
  const woken: string[] = [];
  const work = { id: "work-poll", owner: "a1", conversation: "main", generation: 1, epoch: 1 };
  const results = new Map<string, { running: boolean; exit_code: number; tail: string }>([
    ["j1", { running: false, exit_code: 0, tail: "still downloading" }],
    ["j2", { running: false, exit_code: 0, tail: "still downloading" }],
    ["j3", { running: false, exit_code: 0, tail: "still downloading" }],
    ["j4", { running: false, exit_code: 0, tail: "still downloading" }],
    ["j5", { running: false, exit_code: 1, tail: "download failed" }],
  ]);
  const watch = new JobWatch({
    box: () => ({
      waitForJob: async ({ job_id }) => ({ log_path: `/jobs/${job_id}.log`, reason: "exited", ...results.get(job_id)! }),
      killJob: async () => ({}),
    }),
    mergeMs: 1,
    log: () => {},
    wake: async (_agent, _conv, text) => { woken.push(text); },
  });
  try {
    for (const id of ["j1", "j2", "j3"]) {
      watch.watch({ agentId: "a1", conversation: "main", work, jobId: id, command: "build", onEnd: "wake" });
    }
    await settle(() => woken.length === 1);
    for (const id of ["j1", "j2", "j3"]) assert.ok(woken[0]!.includes(id));
    for (const id of ["j4", "j5"]) {
      watch.watch({ agentId: "a1", conversation: "main", work, jobId: id, command: "deploy", onEnd: "wake" });
      await settle(() => woken.at(-1)?.includes(id) === true);
    }
    assert.deepEqual(watch.takeRecorded("a1", "main", "work-poll"), []);
    assert.match(woken.at(-1)!, /download failed/);
  } finally { watch.stop(); }
});

test("a job that ends after the host reconnected to the same boxd still wakes its work; one whose boxd was replaced does not (INV-2838)", async () => {
  for (const [after, wakes] of [["boot-a", 1], ["boot-b", 0]] as const) {
    const generations = new BoxGenerations();
    generations.observe("box", { bootId: "boot-a" });
    let end: (() => void) | undefined;
    const ended = new Promise<void>(resolve => { end = resolve; });
    const box: JobWatchBox = {
      async waitForJob(request) { await ended; return { running: false, exit_code: 2, log_path: `/jobs/${request.job_id}.log`, tail: "failed", reason: "exited" }; },
      async killJob() {},
    };
    const woken: string[] = [], logs: string[] = [];
    const watch = new JobWatch({ box: () => box, wake: async (_agent, _conversation, text) => { woken.push(text); }, log: line => logs.push(line), pollMs: 5, mergeMs: 5, generation: () => generations.current("box") });
    watch.watch({ agentId: "a1", conversation: "main", jobId: "job-slow", command: "npm test" });
    // One health check timed out while the job ran: the host dropped its client and dialled the box again.
    generations.observe("box", "lost");
    generations.observe("box", { bootId: after });
    end!();
    await settle(() => woken.length >= 1 || logs.some(line => line.startsWith("stale-generation")));
    assert.equal(woken.length, wakes, `the boxd that answered the redial was ${after}`);
    assert.equal(logs.filter(line => line.startsWith("stale-generation")).length, 1 - wakes);
  }
});

test("a fourth notification remains owed after restart (INV-2814)", async () => {
  const { join } = await import("node:path");
  const { PendingWork } = await import("./pending-work.ts");
  const dir = tempDir("agentbox-job-wake-cap-");
  try {
    const path = join(dir, "pending-work.jsonl");
    const work = { id: "work-poll", owner: "a1", conversation: "main", generation: 1, epoch: 1 };
    const woken: string[] = [];
    const host = (ended: (jobId: string) => boolean) => {
      const ledger = new PendingWork(path);
      return new JobWatch({
        ledger: () => ledger, log: () => {}, pollMs: 5, mergeMs: 1, wake: async (_agent, _conversation, text) => { woken.push(text); },
        box: () => ({
          // A job that has not ended is waited on for as long as its host lives.
          waitForJob: ({ job_id }: { job_id: string }, signal?: AbortSignal) => ended(job_id) ? Promise.resolve({ log_path: `/jobs/${job_id}.log`, reason: "exited", running: false, exit_code: 0, tail: "still downloading" })
            : new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))),
          killJob: async () => ({}),
        }) as never,
      });
    };
    // The first host: three polls end and wake the agent, which starts a fourth; the host stops while that one runs.
    const first = host(id => id !== "j4");
    for (const id of ["j1", "j2", "j3"]) {
      first.watch({ scope: parentScope("a1", "main"), agentId: "a1", conversation: "main", work, jobId: id, command: "timeout 45 curl -s x", onEnd: "wake" });
      await settle(() => woken.length === Number(id.slice(1)));
    }
    first.watch({ scope: parentScope("a1", "main"), agentId: "a1", conversation: "main", work, jobId: "j4", command: "timeout 45 curl -s x", onEnd: "wake" });
    first.stop();
    assert.equal(woken.length, 3);

    // The next host finds the fourth owed, and the job has ended meanwhile: the notification is still due.
    const second = host(() => true);
    try {
      assert.equal(second.recover(), 1);
      await settle(() => woken.length === 4);
      assert.match(woken[3]!, /j4/);
    } finally { second.stop(); }
  } finally { (await import("node:fs")).rmSync(dir, { recursive: true, force: true }); }
});

test("a routine owes its background job time to exit, including a silent job, without giving it an independent grant", async () => {
  const { PendingWork } = await import("./pending-work.ts");
  const { settleWork, workOfRun } = await import("./work-owed.ts");
  for (const onEnd of ["record", "wake", "wake_on_failure"] as const) {
    const ledger = new PendingWork(tempDir("held-job-") + "/pending.jsonl");
    let finish!: () => void;
    const ready = new Promise<void>(done => { finish = done; });
    const box = fakeBox([]);
    const wait = box.waitForJob.bind(box);
    box.waitForJob = async (...args) => { await ready; return wait(...args); };
    const events: string[] = [];
    const watch = new JobWatch({ ledger: () => ledger, box: () => box, mergeMs: 1, log() {},
      wake: async () => { events.push("wake"); }, ended: () => { events.push("exit"); } });
    try {
      watch.watch({ agentId:"a", jobId:"j", conversation:"c", command:"build", onEnd,
        execution:{root:"r", boot:"boot", parent:"turn", id:"j"} });
      assert.equal(ledger.open()[0]?.workId, "r");
      const settling = settleWork({approvals:()=>[], queued:()=>0, ledger:()=>ledger.open()}, workOfRun("r","a","c"),
        async () => {}, { onSettled: listener => ledger.onSettled(listener) }).then(() => events.push("closed"));
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(events, []);
      finish();
      const timer = setTimeout(() => {}, 3000); // Wake coalescing intentionally uses an unref timer.
      try { await settling; } finally { clearTimeout(timer); }
      assert.deepEqual(events, onEnd === "wake" ? ["exit","wake","closed"] : ["exit","closed"]);
      assert.equal(ledger.open().length, 0);
    } finally { watch.stop(); }
  }
});
