/** Enforce capabilities before launch. The host cannot infer a CLI's effect or recipient. */
import { createHash } from "node:crypto";
import { routineExternal } from "./side-effects.ts";
import { requestedSecrets } from "./sandbox-secrets.ts";
import type { PolicyGate, PolicyRequest } from "./policy.ts";
import { routineStateDir } from "./box-paths.ts";
import { markRoutineParked } from "./routine-outcome.ts";
import { sameRoutes } from "./routine-authority.ts";
import type { ToolContext } from "./tools.ts";

type ToolRequest = Extract<PolicyRequest, { kind: "tool" }>;
/**
 * Why the routine's outbound permissions withheld the network from this launch (it runs offline instead of being refused).
 * `approval`: the definition was verified and only a person's grant for this version is missing — a review can fix it.
 * `unverified` (the definition or the grant records could not be checked) and `ended` (the run is no longer live) cannot be approved away.
 */
export type Restriction = { code: "approval" | "unverified" | "ended"; reason: string };
type Launch = { request: ToolRequest; offline?: boolean; notice?: string; restricted?: Restriction; stateDir?: string; cwdFile?: string; restore?: boolean };

type LaunchContext = Pick<ToolContext, "routineRunId" | "routineParent" | "routineOriginOf" | "conversation" | "routineRunOf" |
  "tasks" | "taskBinding" | "routineOutbound" | "boxKind" | "boxWorkDir" | "defaultCwd" | "mcp"> & {
  agent: { id: string };
  registry?: ToolContext["registry"];
  policy?: Partial<Pick<PolicyGate, "checkRoutineOutbound">>;
  check?: { slug: string; hostOutbound?: boolean; boxId?: string };
};

export async function routineShellGate(request: ToolRequest, context: LaunchContext): Promise<Launch | { refused: string }> {
  const launch = await resolveLaunch(request, context);
  if ("refused" in launch || request.tool !== "bash" || request.gateway || context.mcp?.owns(request.tool)) return launch;
  const input = request.input;
  const offlineTask = context.taskBinding && context.tasks?.get(context.taskBinding.taskId)?.offline;
  const explicitLevel = !request.defaultTaskLevel && (request.taskLevel === 3 || request.taskLevel === 4);
  const isolated = context.boxKind !== "host" && !input.network && !input.desktop &&
    !requestedSecrets(input.secrets, input.secret_stdin).names.length;
  // The same launch object drives both foreground and background taskCommand. Never
  // derive the policy exemption from a request flag without enforcing it at launch.
  if (!launch.offline && !(isolated && (offlineTask || explicitLevel || input.network === false))) return launch;
  return { ...launch, offline: true, request: { ...launch.request, shellOffline: true },
    notice: launch.notice ?? "Network isolated for this command. Request network: true if needed.\n" };
}

async function resolveLaunch(request: ToolRequest, context: LaunchContext): Promise<Launch | { refused: string }> {
  const mcp = !!request.gateway || context.mcp?.owns(request.tool);
  // Structured sends have a separate exact-route check and approval queue.
  if (!mcp && (request.tool === "SendRoutineMessage" || !routineExternal(request.tool))) return { request };
  const input = request.input;
  if (!mcp && request.tool === "Delegate" && typeof input.session_id === "string" && input.session_id &&
      (input.close === true || input.cancel === true)) return { request };
  const conversation = context.routineParent?.conversation ?? context.conversation ?? "";
  const runOf = context.routineParent ? context.routineOriginOf : context.routineRunOf;
  const run = runOf?.(conversation);
  if (!context.check && !context.routineParent && !context.routineRunId && !run) return { request };
  const slug = context.check?.slug ?? run?.routineSlug ?? context.routineParent?.routineSlug;
  const expected = context.routineParent?.runId ?? context.routineRunId;
  if (!slug || (expected && (run?.id !== expected || run.state !== "taken")) ||
      (run && context.routineParent?.routineSlug && context.routineParent.routineSlug !== run.routineSlug))
    return { refused: "Outcome: refused — no matching live routine definition for this launch." };
  const stateDir = routineStateDir({ kind: context.boxKind, workDir: context.boxWorkDir }, slug) + "/data";
  const { routineOutbound: bridge, policy, agent } = context;
  const bound = context.check?.hostOutbound || context.routineParent?.hostOutbound || run?.hostOutbound;
  const origin = context.routineParent?.agentId ?? agent.id;
  const restricted = (reason: string, code: Restriction["code"] = "unverified"): Launch | { refused: string } => {
    const why = reason + " The signed-in owner can review this version under Automations → Outbound permissions.";
    if (!mcp && request.tool === "bash" && context.boxKind !== "host" && input.network !== true &&
        !input.desktop && !requestedSecrets(input.secrets, input.secret_stdin).names.length) {
      const session = createHash("sha256").update(JSON.stringify([agent.id, context.conversation])).digest("hex");
      const cwdFile = context.check || input.background === true ? undefined : stateDir + "/.cwd-" + session;
      return { request, stateDir, cwdFile, restore: !input.cwd && !context.defaultCwd, offline: true, restricted: { code, reason }, notice: "Network isolated for this shell command only. " + why + "\n" };
    }
    if (!run?.parked?.draftId) markRoutineParked(runOf, conversation, { reason: "Network launch refused. " + why });
    return { refused: "Outcome: refused — " + (request.tool === "bash" ? "no command ran. " : "tool did not run. ") + why };
  };

  const unreadable = "The current routine definition or its outbound permissions could not be verified.";
  let declared: readonly import("./routine-grants.ts").RoutineOutboundDeclaration[] | undefined;
  let resolved: import("./routine-outbound.ts").RoutineOutboundResolution | undefined;
  try {
    declared = bridge ? await bridge.declared(slug, origin) : undefined;
    const required = bridge?.required?.(slug, origin, !!declared?.length);
    if (bridge?.unavailable?.()) {
      const reason = "Cannot verify outbound permissions. Restore the host routine ledger before running commands.";
      if (!run?.parked?.draftId) markRoutineParked(runOf, conversation, { reason });
      return { refused: "Outcome: refused — " + reason };
    }
    if (!bound && !required && !declared?.length) return { request, stateDir };
    resolved = await bridge?.resolve(slug, agent.id);
  } catch { return restricted(unreadable); }
  if (context.routineParent?.runId && run?.state !== "taken")
    return restricted("The originating routine run is no longer active.", "ended");
  const boxId = context.check?.boxId ?? context.registry?.boxOf?.(agent.id)?.id;
  if (!policy?.checkRoutineOutbound || !declared?.length || !resolved?.contentHash || resolved.unverified || resolved.slug !== slug ||
      (boxId && resolved.boxId !== boxId) || !resolved.declared || !sameRoutes(declared, resolved.declared)) {
    return restricted(unreadable);
  }
  // The shell is opaque. A partial grant cannot unlock it. Target-level enforcement
  // and delivery receipts are available only for structured host sends.
  const checks = declared.map(({ action, channel, target }) => ({
    slug, contentHash: resolved.contentHash, action, channel, target,
  }));
  // A teammate needs its own approval as well. It cannot lend its grant to the originator.
  for (const agentId of new Set([origin, agent.id])) for (const check of checks) {
    const verdict = policy.checkRoutineOutbound({ ...check, agentId });
    // Grant records that cannot be read are unverifiable, not a grant a person has yet to give.
    if (!verdict.allowed) return restricted(verdict.message, verdict.reason === "unreadable" ? "unverified" : "approval");
  }
  return { request: { ...request, routineOutbound: checks[0] }, stateDir };
}
