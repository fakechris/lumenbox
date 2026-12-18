/** One run of a routine read back from its own conversation, in whichever stretch holds it (INV-3256). */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TranscriptEpochs } from "../agents/transcript-bounded.ts";
import type { Scheduler } from "../host/schedule.ts";
import { sliceRun } from "./routine-run-process.ts";
import { routineRunsRoute } from "./routine-runs-routes.ts";

const OPEN = "[scheduled] This turn was started by a timer, not by a person. Check the alerts.";
const open = (at: string) => ({ role: "user", text: OPEN, at });
const said = (text: string, at: string) => ({ role: "assistant", text, at });
const called = (name: string, at: string) => ({ role: "assistant", kind: "blocks", blocks: [{ type: "tool_use", id: `call-${at}`, name, input: {} }], at });

// Two stretches: the conversation was given a new one between the second run and the third.
const epochs = (): TranscriptEpochs => [
  { epoch: 0, entries: [open("2026-12-17T10:00:02Z"), called("bash", "2026-12-17T10:00:05Z"), said("Nothing new at ten.", "2026-12-17T10:00:20Z"),
    open("2026-12-17T14:00:01Z"), said("Nothing new at two.", "2026-12-17T14:00:30Z")] },
  { epoch: 1, entries: [open("2026-12-17T18:00:03Z"), called("bash", "2026-12-17T18:00:09Z"), said("One alert sent.", "2026-12-17T18:00:40Z")] },
];

test("a run is its opening and what follows, up to the next run's opening, in whichever stretch holds it", () => {
  const first = sliceRun(epochs(), "2026-12-17T10:00:00Z", "2026-12-17T14:00:00Z");
  assert.equal(first.brief, OPEN);
  assert.deepEqual(first.entries.map(entry => (entry as { at: string }).at), ["2026-12-17T10:00:05Z", "2026-12-17T10:00:20Z"]);
  assert.equal(first.coverage, "full");
  assert.deepEqual(sliceRun(epochs(), "2026-12-17T14:00:00Z", "2026-12-17T18:00:00Z").entries.map(entry => (entry as { text: string }).text), ["Nothing new at two."], "the stretch ends where the run did");
  assert.deepEqual(sliceRun(epochs(), "2026-12-17T18:00:00Z").entries.length, 2, "a run after the conversation was renewed is read from the new stretch");
});

test("two runs started seconds apart are each read as their own", () => {
  const close: TranscriptEpochs = [{ epoch: 0, entries: [open("2026-12-17T19:11:00.300Z"), said("Result from run 1", "2026-12-17T19:11:01Z"), open("2026-12-17T19:11:02.400Z"), said("Result from run 2", "2026-12-17T19:11:03Z")] }];
  const texts = (slice: { entries: unknown[] }) => slice.entries.map(entry => (entry as { text: string }).text);
  assert.deepEqual(texts(sliceRun(close, "2026-12-17T19:11:02.100Z")), ["Result from run 2"]);
  assert.deepEqual(texts(sliceRun(close, "2026-12-17T19:11:00.100Z", "2026-12-17T19:11:02.100Z")), ["Result from run 1"]);
});

test("a run whose opening was not kept is said to be missing, never given the next run's entries; a cut read is partial", () => {
  assert.deepEqual(sliceRun(epochs(), "2026-12-17T12:00:00Z", "2026-12-17T14:00:00Z"), { entries: [], coverage: "none" });
  assert.deepEqual(sliceRun(epochs(), "2026-12-17T19:00:00Z"), { entries: [], coverage: "none" });
  const cut: TranscriptEpochs = Object.assign(epochs(), { partial: true });
  assert.equal(sliceRun(cut, "2026-12-17T18:00:00Z").coverage, "partial");
});

function world(readable: (agentId: string) => boolean = () => true) {
  const runs = [
    { run: "r3", at: "2026-12-17T18:00:00Z", outcome: "done", agent: "sec", conversation: "routine:watch" },
    { run: "r2", at: "2026-12-17T14:00:00Z", outcome: "noop", agent: "sec", conversation: "routine:watch" },
    { run: "r1", at: "2026-12-17T10:00:00Z", outcome: "noop", agent: "sec", conversation: "routine:watch" },
    { run: "r0", at: "2026-12-10T10:00:00Z", outcome: "done", agent: "sec", deliver: "dingtalk:ops" },
  ];
  const scheduler = {
    status: async () => [{ slug: "watch", boxId: "b1" }], keyOf: (entry: { slug: string; boxId?: string }) => `${entry.boxId ?? ""}/${entry.slug}`, runs: () => runs,
    holds: { holdOf: () => undefined, streakOf: () => 0, pauseAfter: 3 }, stalls: { of: () => undefined },
  } as unknown as Scheduler;
  const asked: string[] = [];
  const read = (run: string) => routineRunsRoute("GET /api/schedules/runs/process", new URL(`http://x/api/schedules/runs/process?slug=watch&boxId=b1&run=${run}`), scheduler, {
    readJson: async () => ({}), refused: () => false, agentOf: name => name === "sec" ? { id: "sec", name: "Security operations" } : undefined, conversationOf: () => "chat-1",
    mayReadAgent: readable, mayReadBox: () => true,
    stretches: (agentId, conversation) => { asked.push(`${agentId}/${conversation}`); return epochs(); },
    display: entries => entries.map(entry => (entry as { text?: string; kind?: string }).text ?? (entry as { kind?: string }).kind),
  });
  return { read, asked };
}

test("the page reads one run's brief and entries by its id, from the routine's own conversation", async () => {
  const { read, asked } = world();
  const got = (await read("r1"))!;
  assert.equal(got.status, 200);
  assert.deepEqual({ ...(got.body as Record<string, unknown>), run: undefined }, { run: undefined, brief: OPEN, entries: ["blocks", "Nothing new at ten."], coverage: "full" });
  assert.deepEqual(asked, ["sec/routine:watch"]);
  assert.deepEqual(((await read("r3"))!.body as { entries: unknown[] }).entries, ["blocks", "One alert sent."]);
});

test("a run that happened in somebody's chat is said to be elsewhere; an unknown run, or one of an agent out of reach, is not there", async () => {
  const { read, asked } = world();
  assert.deepEqual({ ...((await read("r0"))!.body as Record<string, unknown>), run: undefined }, { run: undefined, entries: [], coverage: "none", elsewhere: true });
  assert.deepEqual(asked, [], "nothing of the chat is read through this door");
  assert.equal((await read("nope"))!.status, 404);
  const hidden = world(() => false);
  assert.equal((await hidden.read("r1"))!.status, 404);
  assert.deepEqual(hidden.asked, []);
});
