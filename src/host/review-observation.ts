import { dirname } from "node:path";
import type { RoutineRun } from "./routine-runs.ts";

/** The producer owns the units. These numbers describe a read, never a completion,
 * permission, delivery acknowledgement or instruction. No producer text is carried. */
export type Observation = { object: string; version: number; remaining: number; carried?: number };
export type Followup = {
  progress?: Observation;
  main: "report" | "status" | "unconfirmed";
  attachment?: "saved" | "unavailable";
};
export function observedProgress(content: string): Observation | undefined {
  try {
    const p = JSON.parse(content)?.reviewProgress;
    if (typeof p?.object === "string" && /^[a-f0-9]{64}$/.test(p.object) &&
      Number.isSafeInteger(p.version) && p.version >= 0 && Number.isSafeInteger(p.remaining) && p.remaining >= 0)
      return { object: p.object, version: p.version, remaining: p.remaining,
        ...(Number.isSafeInteger(p.carried) && p.carried >= 0 && p.carried <= p.remaining ? { carried: p.carried } : {}) };
  } catch { /* An unrelated or incomplete read adds no context. */ }
  return undefined;
}

export function progressFor(read: { path: string; progress: Observation } | undefined, path: string) {
  return read && dirname(read.path) === dirname(path) ? read.progress : undefined;
}

/** Review once in the next normal window, never by starting a run or replaying a write. */
export function reviewNotice(recent: RoutineRun[], conversation: string, eligible: (r: RoutineRun) => boolean) {
  const windows = recent.filter(r => r.trigger === "window" && r.run);
  const last = windows[0], prior = windows[1];
  const within = (r: RoutineRun) => r.conversation === conversation && !r.source?.resumedFrom &&
    r.retry === undefined && !r.alertIds?.length && eligible(r);
  if (!last?.followup || !within(last)) return "";
  const { progress, main, attachment } = last.followup;
  if (main === "report" && attachment !== "unavailable" && !progress?.remaining) return "";
  if (prior?.followup && within(prior) && progress && progress.object === prior.followup.progress?.object &&
    progress.version === prior.followup.progress.version && progress.remaining === prior.followup.progress.remaining &&
    progress.carried === prior.followup.progress.carried && main === prior.followup.main && attachment === prior.followup.attachment) return "";
  const split = progress?.carried === undefined ? "" : ` (${progress.remaining - progress.carried} current, ${progress.carried} carried)`;
  const observed = progress ? ` Last observed work version ${progress.version}, remaining ${progress.remaining}${split} (may have changed).` : "";
  const samples: number[] = [];
  for (const run of windows.slice(0, 3)) {
    if (!within(run) || !run.followup?.progress?.remaining) break;
    samples.push(run.followup.progress.remaining);
  }
  const trial = samples.length < 2 ? "" :
    `Recent windows reported unfinished work (newest first: ${samples.join(", ")}). Verify scope and overlap before comparing. ` +
    "Identify the bottleneck from tool results, test one reversible change against the previous method, and record evidence, counterevidence and what to check next. ";
  return `\n\n[Prior window] Main delivery: ${main}. Attachment: ${attachment ?? "not recorded"}.${observed} ` +
    trial + "Check current evidence for unresolved work or delivery gaps. Test an alternative explanation and adjust the method if useful. " +
    "Do not replay writes or change approvals. Continue the current task even if prior evidence is unavailable.";
}
