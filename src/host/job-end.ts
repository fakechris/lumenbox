/**
 * What a job's end is worth to the agent that started it (INV-1613).
 *
 * Measured 2026-11-03/04: of 1,575 wakes across five agents, 1,377 were "the command you
 * started earlier ended", and 1,209 of those ended with exit 0 — a `sleep 20; curl …` poll
 * that found nothing new, woken into a turn carrying 80–100k tokens of context. A finished
 * build and a finished sleep cost the same. So a command declares, when it starts, what its
 * end should do: wake the agent, wake only on failure (or when the output says something the
 * agent named), or just go on the record for the next turn to read.
 *
 * Defaults follow where the job came from. A foreground command that outlived its window was
 * wakes its active work, or wakes on failure without work; a job started with `background: true`
 * was never watched before this and still is not unless the agent asks.
 */

/** `on_end`, as the bash tool takes it. */
export type OnEnd = "wake" | "wake_on_failure" | "record";

export const ON_END_VALUES: readonly OnEnd[] = ["wake", "wake_on_failure", "record"];

/** The schema fragment the bash tool spreads into its properties. */
export function onEndSchema(): Record<string, unknown> {
  return {
    service: { type: "string", description: "With background:true on a personal Box, start or reuse a named service beyond this run. Omit on_end and wake_when. No exit note or wake. Check readiness and stop with Jobs." },
    on_end: {
      type: "string",
      enum: [...ON_END_VALUES],
      description:
        "For foreground overruns, active work defaults to `wake`, otherwise `wake_on_failure`. " +
        "The latter wakes you only on a non-zero exit, or when the output matches " +
        "`wake_when`; `wake` wakes you whatever the exit; `record` never wakes you — the end is noted in your next " +
        "turn. Background jobs default to record. To wait for a result you need now, " +
        "use `Jobs wait` instead of a sleep: it costs nothing while it waits.",
    },
    wake_when: {
      type: "string",
      description: "For `wake_on_failure`: also wake when the job's last output contains this text.",
    },
  };
}

/** The declared policy for a command, or undefined when the value is not one of ours. */
export function parseOnEnd(raw: unknown): OnEnd | undefined {
  return typeof raw === "string" && (ON_END_VALUES as readonly string[]).includes(raw) ? (raw as OnEnd) : undefined;
}

/** A command is opaque. Only the job contract and its owner determine notification. */
export function foregroundOnEnd(raw: unknown, hasWork: boolean): OnEnd {
  return parseOnEnd(raw) ?? (hasWork ? "wake" : "wake_on_failure");
}

export interface JobEnd {
  exit_code?: number;
  interrupted?: boolean;
  killed?: boolean;
  tail: string;
}

/** Whether this end, under this policy, is worth a turn. */
export function wakesFor(policy: OnEnd, wakeWhen: string | undefined, ended: JobEnd): boolean {
  if (policy === "record") return false;
  if (policy === "wake") return true;
  const failed = ended.killed === true || ended.interrupted === true || (ended.exit_code !== undefined && ended.exit_code !== 0);
  if (failed) return true;
  return wakeWhen !== undefined && wakeWhen !== "" && ended.tail.includes(wakeWhen);
}

/** One line per job for the note the next turn opens with, when ends were recorded rather than woken for. */
export function recordedEndsNote(ends: readonly { jobId: string; command: string; exit_code?: number; interrupted?: boolean; killed?: boolean; log_path: string }[]): string | undefined {
  if (ends.length === 0) return undefined;
  const lines = ends.map(end => {
    const how = end.killed === true ? "stopped at the cap" : end.interrupted === true ? "exit unknown" : `exit ${end.exit_code ?? "?"}`;
    return `- ${end.jobId} (${how}): ${end.command.replace(/\s+/g, " ").slice(0, 120)} — log ${end.log_path}`;
  });
  return `[host] Since your last turn, ${ends.length === 1 ? "a command you started ended" : `${ends.length} commands you started ended`}; nothing woke you for ${ends.length === 1 ? "it" : "them"}:\n${lines.join("\n")}`;
}

export const routineJobWait = "This routine waits for the job to exit. Use Jobs to inspect it. Check Jobs duty before replacing a supervised daemon. For ongoing work use a Skill daemon or an authorized named service.";

export function jobStarted(job: import("../protocol/index.ts").JobStartedResult, routine: boolean): string {
  const use = routine
    ? routineJobWait
    : "Use Jobs to wait for it, watch for a line, or stop it. It keeps running whether or not you wait.";
  return `Started as ${job.job_id} (pid ${job.pid}).\nIts output is going to ${job.log_path} — read_file it any time.\n${use}`;
}
