/** A service is an explicit request to keep a Box job, not a guess about the command.
 * Boxd already serializes a caller-minted job id and stops jobs by agent. The
 * operation ends at the launch receipt. Health and external delivery are separate. */
import { createHash } from "node:crypto";
import { BoxError, type BoxClient } from "../box/client.ts";
import type { ToolContext } from "./tools.ts";
import type { ToolOutcome } from "./tool-outcome.ts";
import { currentExecution } from "./derived-execution.ts";

const hash = (parts: unknown) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const starting = new Set<string>();
export class ServiceNotStarted extends Error {}
const launches = new WeakMap<object, () => Promise<boolean>>();
export const serviceLaunch = (options: object) => launches.get(options);
const refuse = (text: string): ToolOutcome => ({ outcome: "refused", isError: true, text });

/** Some clients fill every optional field. Only a foreground command can
 * ignore a blank name: a malformed service must never start an ordinary job. */
export function needsServiceValidation(input: Record<string, unknown>): boolean {
  if (input.service === undefined) return false;
  const foreground = input.background === undefined || input.background === false;
  return !(foreground && typeof input.service === "string" && !input.service.trim());
}

export async function ensureService(context: ToolContext, box: BoxClient, input: Record<string, unknown>,
    command: string, env?: Record<string, string>): Promise<ToolOutcome> {
  const name = input.service;
  if (typeof name !== "string" || !name.trim() || input.background !== true || input.wake_when !== undefined ||
      (input.on_end !== undefined && input.on_end !== "record"))
    return refuse("No command ran. For a foreground command, omit service. For a named service, give it a name, set background: true and omit on_end and wake_when.");
  const { agent, boxAuthority, policy } = context;
  const entry = context.registry.boxOf(agent.id);
  // A scheduled run has no human speaker. The deployment authority must
  // independently verify the bound owner; never make that owner the caller.
  const owner = context.caller?.userId ?? (context.routineRunId && Array.isArray(entry.members) &&
    entry.members.length === 1 ? entry.members[0] : undefined);
  if (!owner || !policy || !boxAuthority || context.boxKind !== "attached" || context.routineParent)
    return refuse("A named service requires a verified personal Box. For an installed listener use the Skill daemon supervisor.");
  const active = () => !context.signal?.aborted && !policy.isStopped(agent.id) && currentExecution(context.executionCheck, "bash");
  const instance = await boxAuthority(owner, true).catch(() => undefined);
  if (!instance || !active()) return refuse("Personal Box control unavailable. No service started.");
  const verify = async () => active() && await boxAuthority(owner, true).catch(() => undefined) === instance && active();
  const actor = "agent:" + agent.id;
  const cwd = input.cwd ? String(input.cwd) : context.defaultCwd;
  const slot = "job-" + hash([entry.id, instance, owner, actor, name.trim()]).slice(0, 16);
  const recipe = hash([command, cwd, context.displayIndex, input.secrets, Object.keys(env ?? {}).sort()]).slice(0, 10);
  if (starting.has(slot)) return refuse("A launch is in progress for this name. Inspect Jobs before retrying.");
  starting.add(slot);
  try {
    const list = await box.jobs().catch(() => undefined);
    if (!list) return refuse("Cannot inspect existing services. Reconnect the Box before starting one.");
    const matches = list.jobs.filter(row => row.job_id.startsWith(slot) && row.job_id.length === 36);
    const last = matches.sort((a,b) => b.job_id.localeCompare(a.job_id))[0];
    const running = matches.find(row => row.running);
    if (!await verify()) return refuse("Personal Box control changed. No service started.");
    if (running) {
      if (running.owner !== actor || !running.job_id.endsWith(recipe))
        return refuse("Service name already in use. Check Jobs before replacing " + running.job_id + ".");
      return { outcome: "ok", text: "Already running as " + running.job_id + ". Use Jobs to inspect or stop it." };
    }
    if (last?.interrupted) return refuse("Previous service exit unconfirmed. Inspect " + last.job_id + " before starting a replacement.");
    const generation = last ? parseInt(last.job_id.slice(slot.length, slot.length + 6), 16) + 1 : 1;
    if (generation > 0xffffff) return refuse("Select a new service name.");
    const jobId = slot + generation.toString(16).padStart(6, "0") + recipe;
    const options = { jobId, actor, cwd, env, display: context.displayIndex, owner: context.boxOwner };
    launches.set(options, verify);
    try {
      const receipt = await box.startJob(command, options);
      if (receipt.job_id === jobId && Number.isSafeInteger(receipt.pid) && receipt.pid > 0 && receipt.log_path) {
        return { outcome: "ok", text: `Box accepted service ${jobId} (pid ${receipt.pid}). It outlives this run. Check readiness separately. Use Jobs to inspect or stop it. Log: ${receipt.log_path}` };
      }
    } catch (error) {
      if (error instanceof ServiceNotStarted || (error instanceof BoxError && error.kind === "refused")) return refuse(error.message);
      // Transport loss after dispatch does not prove non-execution.
    }
    finally { launches.delete(options); }
    return { outcome: "unknown", isError: true, text: "Service start unconfirmed. Inspect Jobs for " + jobId + " before retrying." };
  } finally { starting.delete(slot); }
}
