/** Host-owned delegation boundary. Never parse these fields out of a model's brief. */
import { createHash } from "node:crypto";
import type { ToolContext } from "./tools.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { canAnswer, type FallbackRuntimes, type Runtime } from "./provider-fallback.ts";
import { workerSlots } from "../config-custom-models.ts";
import { createClient, providerForCustomSlot, type ProviderProfile } from "./provider.ts";
import type { TaskBinding } from "./execution-binding.ts";
import type { MemberStamp } from "./org-reads.ts";

export interface ChildScope {
  lineage?: import("./derived-execution.ts").Lineage;
  principalId?: string;
  /** The roster's id for `principalId` as the parent turn carries it; absent when it is nobody's there (INV-3378). */
  personId?: string;
  orgReader?: MemberStamp;
  workId?: string;
  boxId?: string;
  tools?: readonly string[];
  routineParent?: { routineSlug?: string; runId?: string; agentId: string; conversation: string; hostOutbound?: boolean };
  binding?: TaskBinding;
  runtime?: string;
  worker?: WorkerRoute;
  summaryWorker?: WorkerRoute;
}

export function runtimeId(p: ProviderProfile): string {
  return createHash("sha256").update(JSON.stringify([p.label, p.customModelSlot, p.baseUrl, p.keyEnv, p.wire, p.auth, p.model])).digest("hex");
}

export interface WorkerRoute { name: string; runtime: string }

export function workerFields(summary = false) {
  const names = workerSlots().map(s => s.name);
  if (!names.length) return {};
  const field = { type: "string", enum: names };
  return { workerModel: { ...field, description: "Approved worker profile. Omit to inherit." },
    ...(summary ? { summaryModel: { ...field, description: "Reducer profile. Omit to inherit the parent." } } : {}) };
}

export function workerProfile(name: unknown) {
  const slot = workerSlots().find(s => s.name === name);
  if (!slot) throw new Error("Worker model unavailable or not authorized. Choose an offered profile or handle the work yourself.");
  return providerForCustomSlot(slot);
}

export function checkWorker(route: WorkerRoute) {
  const profile = workerProfile(route.name);
  if (runtimeId(profile) !== route.runtime) throw new Error("Worker destination changed. Return this work to its owner.");
  return profile;
}

export function selectWorker(name: unknown) {
  const profile = workerProfile(name);
  return { name: profile.customModelSlot!, runtime: runtimeId(profile) };
}

export function delegateRoute(context: ToolContext, name: unknown) {
  try {
    const route = name === undefined ? context.workerGrant : selectWorker(name);
    if (!route) return {};
    if (context.workerGrant && route.runtime !== context.workerGrant.runtime)
      throw new Error("Only the parent can change the worker destination.");
    const provider = checkWorker(route);
    const authorized = () => {
      try { checkWorker(route); return true; } catch { return false; }
    };
    return { route, provider, authorized };
  } catch (error) {
    return { text: String(error), isError: true };
  }
}

export function routedScope(context: ToolContext, input: Record<string, unknown>, summary = false) {
  try {
    const scope = childScope(context);
    if (input.workerModel !== undefined) scope.worker = selectWorker(input.workerModel);
    if (summary && input.summaryModel !== undefined) scope.summaryWorker = selectWorker(input.summaryModel);
    if ((scope.worker || scope.summaryWorker) && !scope.runtime) throw new Error("Parent model unavailable.");
    return { scope };
  } catch (error) {
    return { text: String(error), isError: true };
  }
}

export function itemScope(scope: ChildScope | undefined, index: number) {
  if (!scope?.summaryWorker && !scope?.worker) return scope;
  const { worker, summaryWorker, ...base } = scope;
  const choice = index < 0 ? summaryWorker : worker;
  return choice ? { ...base, worker: choice } : base;
}

/** A peer retains its own identity, runtime and policy. Carry its sender's execution constraints. */
export function routinePeerScope(context: ToolContext): ChildScope | undefined {
  const run = context.conversation && context.routineRunId ? context.routineRunOf?.(context.conversation) : undefined;
  const parent = context.routineParent ?? (context.conversation && context.routineRunId
    ? { runId: context.routineRunId, agentId: context.agent.id, conversation: context.conversation, routineSlug: run?.routineSlug, hostOutbound: run?.hostOutbound }
    : undefined);
  const inherited = context.executionCheck ? { lineage: context.executionCheck.lineage, tools: context.childTools } : undefined;
  if (!parent) return inherited;
  if (!parent.runId) throw new Error("Missing delegated routine identity.");
  return { ...inherited, routineParent: parent, tools: context.childTools, boxId: context.registry?.boxOf?.(context.agent.id)?.id };
}

export function childScope(context: ToolContext): ChildScope {
  const boxId = context.registry?.boxOf?.(context.agent.id)?.id;
  return {
    ...(boxId ? { boxId } : {}),
    ...routinePeerScope(context),
    ...(context.workId ? { workId: context.workId } : {}),
    ...(context.caller?.userId ? { principalId: context.caller.userId, ...(context.caller.personId !== undefined ? { personId: context.caller.personId } : {}) } : {}),
    ...(context.caller?.orgReader ? { orgReader: context.caller.orgReader } : {}),
    ...(context.childTools ? { tools: context.childTools } : {}),
    ...(context.delegateProvider ? { runtime: runtimeId(context.delegateProvider) } : {}),
    ...(context.taskBinding && context.turnId && context.workId ? {
      binding: {
        taskId: context.taskBinding.taskId, role: "child",
        ...(context.taskBinding.progressAdmission ? { progressAdmission: { ...context.taskBinding.progressAdmission, kind: "child" } } : {}),
        parent: { conversation: context.conversation ?? "main", turnId: context.turnId, workId: context.workId, forkId: "" },
      },
    } : {}),
  };
}

export function childAdmission(scope: ChildScope | undefined, id: string) {
  if (!scope) return {};
  const { principalId, personId, orgReader, binding } = scope;
  return {
    childScope: scope,
    ...(principalId ? { principalId, ...(personId !== undefined ? { personId } : {}) } : {}),
    ...(orgReader ? { orgReader } : {}),
    ...(binding?.parent ? { taskBinding: { ...binding, parent: { ...binding.parent, forkId: id } } } : {}),
  };
}

// Re-resolve against the current authorized runtimes. Never substitute the new default on recovery.
export function childRuntime(scope: ChildScope | undefined, boxId: string, primary: Runtime, fallbacks: readonly Runtime[]) {
  if (scope?.boxId && scope.boxId !== boxId) throw new Error("The delegated box changed. Return this work to its owner.");
  if (!scope?.runtime) return { runtime: primary, fallbacks };
  const runtime = [primary, ...fallbacks].find(r => runtimeId(r.provider) === scope.runtime);
  if (!runtime) throw new Error("The delegated model configuration is no longer authorized. Return this work to its owner.");
  if (scope.worker) {
    const route = scope.worker;
    const provider = checkWorker(route);
    return { runtime: { provider, client: createClient(provider, () => checkWorker(route)) }, fallbacks: [] };
  }
  return { runtime, fallbacks: [] };
}

/** Whether the models a turn of this agent would run on can answer now (INV-3403). */
export async function turnCanBegin(host: {
  runtimeOf(agentId: string): Runtime;
  fallbackRuntimes: Pick<FallbackRuntimes, "of">;
  registry: Pick<AgentRegistry, "get" | "boxOf">;
}, agentId: string, scope?: ChildScope): Promise<boolean> {
  const primary = host.runtimeOf(agentId), fallbacks = host.fallbackRuntimes.of(host.registry.get(agentId).profile, primary.provider);
  const turn = childRuntime(scope, host.registry.boxOf(agentId).id, primary, fallbacks);
  return canAnswer([turn.runtime, ...turn.fallbacks].map(row => row.provider));
}

// Fork children retain their admitted work while keeping separate histories.
export function planChild(bus: ToolContext["bus"], registry: ToolContext["registry"]): import("./orchestrate.ts").OrchestrationDeps["runChild"] {
  return async (agentId, conversation, brief, workId, parent, scope, itemId) => {
    const work = workId ? bus.workAttention?.forId(agentId, parent ?? "main", workId, scope?.lineage?.work?.id === workId ? scope.lineage.work.delegation : undefined) : undefined;
    if (workId && !work) throw new Error("Plan work is cancelled or no longer admitted");
    bus.sendFromUser(agentId, brief, { execution: {kind:"derived",source:"child",id:itemId ?? conversation},
      conversation, ...childAdmission(scope, itemId ?? conversation), ...(work ? {work} : {}), steerable: false, origin: "host:orchestrate", maxTextLength: brief.length });
    await bus.runExclusive(agentId, { conversation });
    return (registry.readTranscript(agentId, conversation) as { role?: string; kind?: string; text?: string }[])
      .filter(entry => entry.role === "assistant" && entry.kind === undefined && typeof entry.text === "string")
      .map(entry => entry.text as string)
      .join("\n\n");
  };
}
