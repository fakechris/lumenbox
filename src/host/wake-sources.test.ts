/** What counts as a wake source, and which of them holds a promise of a later turn (INV-2652). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { crossTurnPromise } from "./guards.ts";
import { backing, routineWrittenBy, wakeKey, wakeSources, type WakeWorld } from "./wake-sources.ts";

const NOW = Date.parse("2026-12-03T09:00:00Z");
const world = (more: Partial<WakeWorld> = {}): WakeWorld => ({ agentId: "a1", agentName: "Nova", conversation: "main", now: NOW, ...more });
const promise = (text: string) => crossTurnPromise(text)!;
const row = (kind: string, more: Record<string, unknown> = {}) => ({ id: `pw-${kind}`, kind, agentId: "a1", parent: "main", child: "c", brief: "the nightly build", ...more }) as never;

test("the host's own records are the wake sources: a reminder, a dated task, a waiting dependency, a routine, running work that reports back, a question asked, the goal loop — and nothing of another agent's or another conversation's work", () => {
  const sources = wakeSources(world({
    ledger: [
      row("reminder", { id: "pw-r", data: { text: "Look at PR 412 again", at: "2026-12-05T09:00:00Z" } }),
      row("reminder", { id: "pw-other", agentId: "a2", data: { text: "someone else's", at: "2026-12-05T09:00:00Z" } }),
      row("fork", { id: "pw-f" }),
      row("delegate", { id: "pw-elsewhere", parent: "feishu-oc_1" }),
      row("job-wake", { id: "pw-j", data: { jobId: "job-1", onEnd: "wake" } }),
      row("job-wake", { id: "pw-jf", data: { jobId: "job-2", onEnd: "wake_on_failure" } }),
      row("command", { id: "pw-c" }),
    ],
    tasks: [
      { id: "t1", title: "Renew the supplier contract", status: "doing", assigneeId: "a1", due: "2026-12-05T00:00:00Z" },
      { id: "t2", title: "Past its date", status: "doing", assigneeId: "a1", due: "2026-12-01T00:00:00Z" },
      { id: "t3", title: "Done already", status: "done", assigneeId: "a1", due: "2026-12-09T00:00:00Z" },
      { id: "t4", title: "Publish the report", status: "blocked", assigneeId: "a1", blockedBy: ["t1"] },
      { id: "t5", title: "Not mine", status: "doing", assigneeId: "a2", due: "2026-12-09T00:00:00Z" },
    ],
    routines: [{ name: "weekly-digest", description: "Monday digest", schedule: { source: "0 9 * * 1" } }, { name: "plain-skill" }, { name: "mias-monitor", runAs: "Mia", schedule: { source: "@every 30m" } }],
    jobs: [{ jobId: "job-1", command: "npm run build", onEnd: "wake" }, { jobId: "job-3", command: "sleep 5" }],
    asked: "question",
    goal: "ship it",
  }));
  assert.deepEqual(sources.map(wakeKey).sort(), ["fork:pw-f", "goal:goal:main", "job:job-1", "question:asked:main", "reminder:pw-r", "routine:weekly-digest", "task-dependency:t4:deps", "task-due:t1"]);
  assert.equal(sources.find(source => source.kind === "reminder")!.at, Date.parse("2026-12-05T09:00:00Z"));
});

test("what holds a promise: anything this turn registered; running work for a promise about something finishing, never for a date; an older record only when it is about the same thing", () => {
  const reminder = { kind: "reminder" as const, id: "pw-r", about: "Check whether the supplier answered about the March invoice" };
  const fork = { kind: "fork" as const, id: "pw-f", about: "run the migration dry-run" };
  const none = new Set<string>();
  const stood = new Set([wakeKey(reminder), wakeKey(fork)]);

  assert.equal(backing(promise("I'll look again on Friday."), [], none), undefined);
  assert.equal(backing(promise("周五我再看一下这个 PR。"), [reminder], none), reminder, "set in this turn: whatever it says");
  assert.equal(backing(promise("I'll look at PR 412 again on Friday."), [reminder], stood), undefined, "an old reminder about the supplier does not hold a new promise about a PR");
  assert.equal(backing(promise("I'll check on the supplier and the March invoice again tomorrow."), [reminder], stood), reminder);
  assert.equal(backing(promise("I'll tell you when the migration finishes."), [fork], stood), fork, "a fork reports back by itself");
  assert.equal(backing(promise("I'll look again on Friday."), [fork], stood), undefined, "but it will not come back on Friday");
});

test("a skill file written with a schedule is a routine registered by this turn; any other write is not", () => {
  assert.equal(routineWrittenBy("write_file", { path: "/home/box/skills/pr-watch/SKILL.md", content: "---\nname: pr-watch\nschedule: \"@at 2026-12-05T09:00\"\n---\nLook at PR 412." }), "/home/box/skills/pr-watch/SKILL.md");
  assert.equal(routineWrittenBy("edit_file", { path: "/home/box/skills/pr-watch/SKILL.md", old: "x", new: "schedule: \"0 9 * * 1\"" }), "/home/box/skills/pr-watch/SKILL.md");
  assert.equal(routineWrittenBy("write_file", { path: "/home/box/skills/pr-watch/SKILL.md", content: "---\nname: pr-watch\n---\nHow to look at a PR." }), undefined);
  assert.equal(routineWrittenBy("write_file", { path: "/home/box/work/notes.md", content: "schedule: later" }), undefined);
  assert.equal(routineWrittenBy("bash", { command: "echo schedule: x > SKILL.md" }), undefined);
});
