/** Tests for what settles a one-time routine's instant (INV-2832). */

import assert from "node:assert/strict";
import { test } from "node:test";
import { ONCE_RETRY_MS, RoutineOnce } from "./routine-once.ts";
import type { RunRecord } from "./routine-runs.ts";
import { parseSchedule, type Schedule } from "./schedule-time.ts";

const scheduleOf = (text: string): Schedule => {
  const parsed = parseSchedule(text);
  assert.ok("schedule" in parsed);
  return parsed.schedule;
};
const line = (event: RunRecord["event"], at: string, extra: Partial<RunRecord> = {}): RunRecord => ({ slug: "remind", at, event, ...extra });
const once = scheduleOf("@at 2026-12-08T09:00:00Z"), at = (iso: string) => new Date(iso);

test("only a line that settles the instant ends a one-time routine", () => {
  const settles = (record: RunRecord) => { const state = new RoutineOnce(); state.note(record); return state.last("remind", once, undefined) !== undefined; };
  assert.equal(settles(line("started", "2026-12-08T09:00:10Z")), true, "its timed run");
  assert.equal(settles(line("unchanged", "2026-12-08T09:00:10Z")), true, "its check found nothing new: the window was answered");
  assert.equal(settles(line("observed", "2026-12-08T09:00:10Z")), true, "observe mode recorded it");
  assert.equal(settles(line("skipped", "2026-12-08T09:00:10Z", { code: "member_paused" })), false, "a skip leaves it owed");
  assert.equal(settles(line("started", "2026-12-08T09:00:10Z", { manual: true })), false, "a run by hand is a rehearsal");
  assert.equal(settles(line("started", "2026-12-08T09:01:10Z", { retry: 1 })), false, "the host's retry of a run by hand is that rehearsal still");
  assert.equal(settles(line("started", "2026-12-08T08:00:00Z")), false, "a run before the instant was for an earlier one");
});

test("a routine made again under the name is owed its run", () => {
  const state = new RoutineOnce();
  state.note(line("started", "2026-12-08T09:00:10Z"));
  assert.equal(state.due("remind", once, at("2026-12-08T09:05:00Z"), at("2026-12-08T09:00:10Z")), false);
  state.note(line("created", "2026-12-08T09:04:00Z"));
  assert.equal(state.due("remind", once, at("2026-12-08T09:05:00Z"), at("2026-12-08T09:00:10Z")), true);
});

test("a one-time routine that could not run is tried again a minute later; a recurring one keeps its own rule", () => {
  const state = new RoutineOnce(), skipped = at("2026-12-08T09:00:10Z");
  assert.equal(state.due("remind", once, at("2026-12-08T09:00:40Z"), skipped), false);
  assert.equal(state.due("remind", once, new Date(skipped.getTime() + ONCE_RETRY_MS), skipped), true);
  assert.equal(state.due("remind", once, at("2026-12-08T09:00:10Z"), at("2026-12-07T12:00:00Z")), true, "what was accounted before the instant does not delay it");
  const hourly = scheduleOf("@every 1h");
  assert.equal(state.last("remind", hourly, skipped), skipped);
  assert.equal(state.due("remind", hourly, at("2026-12-08T09:30:00Z"), skipped), false);
  assert.equal(state.due("remind", hourly, at("2026-12-08T10:00:10Z"), skipped), true);
});
