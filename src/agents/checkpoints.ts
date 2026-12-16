import { existsSync, readFileSync } from "node:fs";
import type { Checkpoint } from "../host/durable.ts";

export function checkpointsAt(path: string): Checkpoint[] {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as Checkpoint[]).filter(entry => typeof entry?.name === "string" && typeof entry?.value === "string" && typeof entry?.at === "string") : [];
  } catch {
    return []; // a torn file is no checkpoints, as it is for the prompt
  }
}

// Same conversation, different audiences. Only a bound run can request its handoff.
// Retain ordinary names on disk even if a progress note shadows one at projection.
export function checkpointsFor(path: string, scope?: string) {
  const notes = checkpointsAt(path);
  const progress = scope && notes.find(c => c.progressScope === scope);
  const ordinary = notes.filter(c => !c.progressScope && (!progress || c.name !== progress.name));
  if (progress) return [progress, ...ordinary];
  return ordinary.length ? ordinary : undefined;
}

// An ordinary checkpoint update cannot replace or evict scoped handoffs.
export function mergeCheckpoints(path: string, notes: readonly Checkpoint[]) {
  const keep = checkpointsAt(path).filter(c => c.progressScope && !notes.some(next => next.progressScope === c.progressScope));
  return [...keep, ...notes];
}
