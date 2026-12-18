import type { BoxEntry } from "../box/boxes.ts";
import type { BoxClient } from "../box/client.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { DisplayLease } from "../box/display-lease.ts";
import type { ToolContext } from "./tools.ts";
import type { PolicyRequest } from "./policy.ts";
import type { ToolOutcome } from "./tool-outcome.ts";
import { guardShellCommand } from "./ui-automation-guard.ts";
import { runLaterOf, runLaterPath } from "./run-later-paths.ts";
import { currentTaskOf } from "./autonomy-level.ts";

type Request = Extract<PolicyRequest, { kind: "tool" }>;
export type InstanceReader = (box: BoxEntry, principal: string) => Promise<string | undefined>;
export type BoxAuthority = (principal: string, shell: boolean) => Promise<string | undefined>;

// Capture the turn's actual connection. No fallback from a stale profile to the default machine.
export function authorityFor(host: {
  registry: AgentRegistry; boxFor(id: string): BoxClient | undefined;
  isolatedInstance?: InstanceReader;
}, leases: DisplayLease, agent: string, id: string, display: number | undefined): BoxAuthority | undefined {
  const read = host.isolatedInstance, client = host.boxFor(agent), entry = host.registry.boxById(id);
  if (!read || !client || !entry || entry.kind !== "attached") return;
  const registry = host.registry, owner = registry.boxOwnerTokenFor(agent);
  return async (principal, shell) => {
    const current = () => {
      const residents = registry.agentsIn(id);
      return host.isolatedInstance === read && host.boxFor(agent) === client && registry.boxById(id) === entry &&
        residents.length === 1 && residents[0]?.id === agent && residents[0].profile.boxId === id &&
        registry.boxOwnerTokenFor(agent) === owner && !leases.lentOn(id).size &&
        (!shell || (display !== undefined && display === registry.displayIndexFor(agent)));
    };
    if (!current()) return;
    const instance = await read(entry, principal);
    if (!instance || !current()) return;
    if (shell) {
      const screens = await client.listDisplays();
      if (screens.some(screen => screen.index !== display || screen.controller === "user")) return;
    }
    return current() ? instance : undefined;
  };
}

// An in-memory binding for this dispatch only. Never a model input, remembered grant or replay token.
export const PRIVATE_WORKSPACE = Symbol("verified personal workspace");
class Changed extends Error {}
export function privateRefusal(error: unknown): ToolOutcome {
  if (!(error instanceof Changed)) throw error;
  return { text: error.message, isError: true, outcome: "refused" };
}
export async function bindPrivateAction(context: ToolContext, request: Request, scoped: boolean): Promise<ToolContext> {
  const { box, boxAuthority, policy } = context;
  const principal = context.caller?.userId;
  const shell = request.tool === "bash";
  if (!boxAuthority || !principal || !box || !policy || context.boxKind !== "attached" ||
      request.external || request.gateway || request.delegated || request.onHostBox || request.local ||
      (!shell && request.tool !== "edit_file" && request.tool !== "write_file")) return context;
  // Only ask for an exception where the ordinary guard applies. A control-plane
  // outage must not make independent commands wait on a deployment inspection.
  if (shell ? !guardShellCommand(String(request.input.command ?? "")).refusal && !runLaterOf(request.tool, request.input)
    : !runLaterPath(String(request.input.path ?? request.input.file_path ?? ""))) return context;
  const level = currentTaskOf(context)?.level;
  if ((context.taskBinding && level === undefined) || (level !== undefined && level < 3)) return context;
  const check = async () => {
    if (context.signal?.aborted || policy.isStopped(context.agent.id) ||
        currentTaskOf(context)?.level !== level || context.caller?.userId !== principal) return;
    return boxAuthority(principal, shell);
  };
  let instance: string | undefined;
  try { instance = await check(); } catch { return context; }
  if (!instance) return context;
  const verify = async () => {
    if (await check().catch(() => undefined) !== instance || context.signal?.aborted || policy.isStopped(context.agent.id) ||
        currentTaskOf(context)?.level !== level || context.caller?.userId !== principal)
      throw new Changed("Private Box access changed before dispatch. Check the owner, connection and desktop control, then retry.");
  };
  request.privateAction = PRIVATE_WORKSPACE;
  // Keep one execution lease per actual client. The routine proxy rechecks after acquiring it.
  if (scoped) return { ...context, privateAction: PRIVATE_WORKSPACE, verifyPrivate: verify };
  return { ...context, privateAction: PRIVATE_WORKSPACE, box: new Proxy(box, {
    get(target, key) {
      const method = Reflect.get(target, key, target);
      if (typeof method !== "function") return method;
      if (key !== "exec" && key !== "startJob" && key !== "writeFile") return method.bind(target);
      return async (...args: unknown[]) => {
        await verify();
        return method.apply(target, args);
      };
    },
  }) };
}
