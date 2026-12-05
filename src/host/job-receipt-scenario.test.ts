import assert from "node:assert/strict";
import { test } from "node:test";
import { JobWatch } from "./job-watch.ts";
import { runEpisode } from "./scenario.ts";
import { useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("waiting for an export consumes the receipt and still records its failure", async () => {
  const id = "fixture-export";
  const end = { job_id: id, running: false, exit_code: 2, reason: "exited" as const, tail: "fixture export failed",
    command: "export-fixture", log_path: "/tmp/fixture-export.log", started_at: "", log_bytes: 21 };
  const events: string[] = [];
  let watch!: JobWatch;
  let step = 0;
  const episode = await runEpisode({
    team: [{ name: "Tester" }], says: [],
    shell: async () => ({ stdout: "", stderr: "", timed_out: false, exit_code: -1, still_running: { job_id: id, pid: 42, log_path: end.log_path } }),
    box: { waitForJob: async () => end },
    jobWatch: () => {
      watch = new JobWatch({
        box: () => ({
          waitForJob: (_request, signal) => new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("wait finished")), { once: true });
          }),
          killJob: async () => {},
        }),
        log: () => {}, mergeMs: 1,
        observed: (_job, status) => events.push(`exit ${status.exit_code}`),
        ended: () => events.push("exception checked"), released: () => events.push("released"),
        wake: async () => { events.push("extra wake"); },
      });
      return watch;
    },
    script: () => {
      switch (step++) {
        case 0: return { call: "bash", input: { command: "export-fixture", on_end: "wake" } };
        case 1: return { call: "Jobs", input: { action: "wait", job_id: id } };
        default: return { say: "The fixture export failed." };
      }
    },
    drive: async ({ say, bus }) => {
      await say("Run the fixture export and wait for its result.");
      await bus.idle();
      assert.deepEqual(events, ["exit 2", "exception checked", "released"]);
      assert.deepEqual(watch.snapshot(), []);
    },
  });
  try { assert.equal(step, 3); } finally { watch.stop(); episode.cleanup(); }
});

test("a failed receipt write retries independently of other durable tool results", async () => {
  const { commitToolResults } = await import("./tool-outcome.ts");
  const attempts: string[] = [];
  await commitToolResults([
    { afterPersist: async () => { attempts.push("unavailable"); throw Error("fixture write failure"); } },
    { afterPersist: async () => {
      const retry = attempts.includes("transient");
      attempts.push("transient");
      if (!retry) throw Error("fixture temporary failure");
    } },
    { afterPersist: async () => { attempts.push("next"); } },
  ]);
  assert.deepEqual(attempts, ["unavailable", "unavailable", "transient", "transient", "next"]);
});
