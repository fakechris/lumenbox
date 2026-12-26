import { currentExecution } from "./derived-execution.ts";
import { dutyViews } from "./duty-view.ts";
import type { BoxClient } from "../box/client.ts";
import { MAIN_CONVERSATION } from "../agents/registry.ts";
import { engineNamed, parseEngineReport, readLogEnd, settleDelegate } from "./engine-report.ts";
import { interruptedWait, unlessStopped } from "./stop.ts";
import type { ToolOutcome } from "./tool-outcome.ts";
import type { ToolContext } from "./tools.ts";

export interface DutyScope {
  skills: readonly import("./skill-residence.ts").ResidenceSkill[];
  hooks: Pick<import("./hooks.ts").HookRunner, "has" | "run"> | undefined;
}

// A progress sample crosses a second resource boundary. The Jobs client already checks
// Jobs at the resource call. Also check read_file after any async hook and before use.
function dutyReader(box: BoxClient, context: ToolContext): Pick<BoxClient, "jobs" | "readFile"> {
  const allowed = () => currentExecution(context.executionCheck, "read_file");
  return {
    jobs: () => box.jobs(),
    async readFile(path, range) {
      if (!allowed()) throw new Error("File read unavailable");
      const hooks = context.duty?.hooks;
      if (hooks?.has("PreToolUse", "read_file")) {
        const verdict = await hooks.run("PreToolUse", {
          session_id: context.turnId,
          agent_name: context.agent.profile.name,
          tool_name: "read_file",
          tool_input: { path, start_line: range?.startLine, end_line: range?.endLine },
        });
        if (verdict.blocked) throw new Error("File read blocked");
      }
      if (!allowed()) throw new Error("File read unavailable");
      const result = await box.readFile(path, range);
      if (!allowed()) throw new Error("File read unavailable");
      return result;
    },
  };
}

export async function jobsTool(input: Record<string, unknown>, context: ToolContext, box: BoxClient, isStopped: () => boolean): Promise<ToolOutcome> {
  const action = String(input.action ?? "list");
  // Wherever the host sees a delegated job end, the ledger is settled (docs/32 slice two), from
  // the engine's own report rather than the exit code (INV-908).
  const observe = async (job: { job_id: string; running: boolean; exit_code?: number; interrupted?: boolean; log_path?: string }, killed = false) => {
    if (job.running) return undefined;
    return settleDelegate(
      {
        pendingWork: context.pendingWork,
        box,
        dropSession: (id, reason) => context.delegateSessions?.drop(id, reason),
        ...(context.mcpFace !== undefined ? { report: id => context.mcpFace!.takeReport(id) } : {}),
      },
      job,
      { killed }
    );
  };
  if (action === "duty") {
    const read = context.offeredTools?.some(t => t.name === "read_file") === true;
    const services = await dutyViews(context.duty?.skills ?? [], dutyReader(box, context), { kind: context.boxKind, workDir: context.boxWorkDir }, read);
    const scope = [
      "Visible Box daemon skills only. At observedAt (ms) the service reports sequence positions, not counts.",
      "source is the upstream tip, processed the contiguous completed position, nextReceived the first buffered position.",
      "missingAtSample is the inclusive gap to check at the source.",
      "sample_overdue means the promised check is late. Verify current input and progress before deciding whether to restart.",
      "Delivery is unknown here. Check the destination or receipt before any resend. A missing receipt alone never proves failure.",
    ].join(" ");
    return { text: JSON.stringify({ services, scope }) };
  }
  if (action === "list") {
    const { jobs } = await box.jobs();
    for (const job of jobs) await observe(job);
    if (jobs.length === 0) return { text: "No background jobs." };
    return {
      text: jobs
        .map(
          job =>
            `${job.job_id} ${job.running ? "running" : job.interrupted === true ? "interrupted (the box daemon restarted under it; exit unknown)" : `exited ${job.exit_code}`} — ` +
            `${job.command.slice(0, 80)} (${job.log_bytes} bytes at ${job.log_path})`
        )
        .join("\n"),
    };
  }
  const jobId = String(input.job_id ?? "");
  if (jobId === "") return { text: "Which job? Pass job_id.", isError: true };
  if (action === "kill") {
    const killed = await box.killJob(jobId);
    // A stop request can return before the process exits. Keep the watch until exit is confirmed.
    const ended = killed.running
      ? await box.waitForJob({ job_id: jobId, timeout_ms: 3_000 }).catch(() => undefined)
      : undefined;
    const status = ended ?? killed;
    if (status.running || status.interrupted || status.exit_code === undefined) {
      return { text: `Stop requested for ${jobId}; process exit is unconfirmed. Output: ${killed.log_path}.` };
    }
    await observe(status, true);
    return { text: `${killed.job_id} stopped. Its output is at ${killed.log_path}.` };
  }
  if (action !== "wait") {
    return { text: `Unknown Jobs action: ${action}. Use list, wait or kill.`, isError: true };
  }
  const waited = await unlessStopped(box.waitForJob({
    job_id: jobId,
    ...(input.until !== undefined ? { until: String(input.until) } : {}),
    ...(input.timeout_ms !== undefined ? { timeout_ms: Number(input.timeout_ms) } : {}),
  }), context.signal, isStopped);
  // Only the wait ends with a Stop; the job, like any background work, keeps running (INV-2421).
  if (waited === undefined) return { text: interruptedWait(jobId, context.signal), isError: true };
  const settled = await observe(waited);
  // A delegated engine's log is its event stream; what a reader wants from it is the outcome
  // and the answer, so those come first and the raw tail only when there is no answer.
  const engine = settled?.report?.engine ?? engineNamed(context.pendingWork?.engineOf(waited.job_id));
  let report = settled?.report;
  if (report === undefined && engine !== undefined && waited.reason === "exited") {
    const read = await readLogEnd(box, waited.log_path);
    if ("text" in read) report = parseEngineReport(engine, read.text);
  }
  // The reason is said first and plainly: "still running" and "finished" call for
  // different next moves, and a tail alone does not distinguish them.
  const headline =
    waited.reason === "exited"
      ? `${waited.job_id} finished with exit code ${waited.exit_code}.` +
        (settled !== undefined
          ? ` Outcome: ${settled.outcome} — ${settled.why}.`
          : report !== undefined
            ? ` ${report.engine} reported it ${report.status}${report.detail !== undefined ? `: ${report.detail}` : ""}.`
            : engine !== undefined
              ? ` ${engine} gave no completion report, so whether it did the work is unknown.`
              : "")
      : waited.reason === "matched"
        ? `${waited.job_id} printed what you were waiting for. It is still running.`
        : `${waited.job_id} is still running; the wait timed out.`;
  const confirmed = !waited.running && waited.reason === "exited" && !waited.interrupted && waited.exit_code !== undefined;
  const watch = context.jobWatch;
  return {
    ...(confirmed && watch ? { afterPersist: () => watch.received(context.agent.id, context.conversation ?? MAIN_CONVERSATION, context.work, jobId, waited) } : {}),
    text:
      `${headline}\nFull output: ${waited.log_path} (${waited.log_bytes} bytes)\n\n` +
      (report?.finalText !== undefined
        ? `--- its answer ---\n${report.finalText}`
        : `--- the last of it ---\n${waited.tail}`),
  };
}
