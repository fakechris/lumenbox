/** Enforce capabilities before launch. The host cannot infer a CLI's effect or recipient. */
import type { PolicyRequest } from "./policy.ts";
import { routineStateDir } from "./box-paths.ts";
import { markRoutineParked } from "./routine-outcome.ts";
import { routineOfConversation } from "./routine-session.ts";
import type { ToolContext } from "./tools.ts";

type ToolRequest = Extract<PolicyRequest, { kind: "tool" }>;
type Launch = { request: ToolRequest; offline?: boolean; notice?: string; stateDir?: string };

export async function routineShellGate(request: ToolRequest, context: ToolContext): Promise<Launch | { refused: string }> {
  if (request.tool !== "bash" && request.tool !== "Delegate") return { request };
  const conversation = context.routineParent?.conversation ?? context.conversation ?? "";
  const slug = routineOfConversation(conversation);
  if (slug === undefined) return { request };
  const stateDir = routineStateDir({ kind: context.boxKind, workDir: context.boxWorkDir }, slug) + "/data";
  const { routineOutbound: bridge, policy, agent } = context;
  const run = context.routineRunOf?.(conversation);
  const bound = context.routineParent?.hostOutbound || run?.hostOutbound;
  const declared = await bridge?.declared(slug, agent.id);
  // No host delivery contract: the skill uses the agent's normal command policy.
  if (!bound && !declared?.length) return { request, stateDir };

  const restricted = (reason: string): Launch | { refused: string } => {
    const why = reason + " The signed-in owner can review this version under Automations → Outbound permissions.";
    const input = request.input;
    if (request.tool === "bash" && context.boxKind !== "host" && input.network !== true &&
        !input.desktop && !input.secrets && !input.secret_stdin) {
      return { request, stateDir, offline: true, notice: "Network isolated. " + why + "\n" };
    }
    markRoutineParked(context.routineRunOf, conversation, { reason: "Network launch refused. " + why });
    return { refused: "Outcome: refused — no command ran. " + why };
  };

  const resolved = await bridge?.resolve(slug, agent.id);
  const boxId = context.registry?.boxOf?.(agent.id)?.id;
  if (!policy || !declared?.length || !resolved?.contentHash || resolved.unverified || resolved.slug !== slug ||
      (boxId && resolved.boxId !== boxId) || declared.length !== resolved.declared?.length ||
      declared.some(({ action, channel, target }) => !resolved.declared?.some(d =>
        d.action === action && d.channel === channel && d.target === target))) {
    return restricted("The current routine definition or its outbound permissions could not be verified.");
  }
  // The shell is opaque. A partial grant cannot unlock it. Target-level enforcement
  // and delivery receipts are available only for structured host sends.
  const checks = declared.map(({ action, channel, target }) => ({
    slug, contentHash: resolved.contentHash, action, channel, target,
  }));
  for (const check of checks) {
    const verdict = policy.checkRoutineOutbound({ ...check, agentId: agent.id });
    if (!verdict.allowed) return restricted(verdict.message);
  }
  return { request: { ...request, routineOutbound: checks[0] }, stateDir };
}
