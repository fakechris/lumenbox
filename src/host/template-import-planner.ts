import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { BoxError, type BoxClient } from "../box/client.ts";
import type { BoxEntry } from "../box/boxes.ts";
import { AgentRegistry, type AgentRecord } from "../agents/registry.ts";
import { AGENT_NAME_MAX_LENGTH, normalizeAgentName } from "../agents/name.ts";
import type { BotTemplate, BundleResolution, ReconcileResult, TemplatePending } from "./template.ts";
import { modelConfigured } from "./model-readiness.ts";
import { effectiveProviderFor, type ProviderProfile } from "./provider.ts";
import { profileOnly } from "./template-needs.ts";
import { recipeDirFor, templateId } from "./template.ts";
import { templatesDir } from "./box-paths.ts";
import { TemplateRecipePathConflict, TemplateRecipePathStore } from "./template-recipe-paths.ts";

export interface TemplateImportPlanningOptions {
  name?: string;
  shareId?: string;
  boxId?: string;
  update?: boolean;
  freeName?: boolean;
}

export interface TemplateImportOptions extends TemplateImportPlanningOptions {
  caller?: { userId?: string; personId?: string };
  authorizeCommit?: (boxId: string) => boolean;
  connected?: readonly string[];
  bundleResolutions?: readonly BundleResolution[];
  learningsDir?: string;
  creatorAgentId?: string;
  creatorTools?: readonly string[];
  tags?: readonly string[];
  log?: (line: string) => void;
}

export interface TemplateImportResult {
  agent: AgentRecord;
  id: string;
  pending: TemplatePending;
  settled: Promise<ReconcileResult | undefined>;
  existing?: "same-version" | "updated";
}

export interface TemplateImportRequest<T extends TemplateImportPlanningOptions = TemplateImportPlanningOptions> {
  template: BotTemplate;
  options: T;
}

export interface TemplateImportPlan<T extends TemplateImportPlanningOptions = TemplateImportPlanningOptions> {
  template: BotTemplate;
  options: T;
  id: string;
  name: string;
  targetBoxId: string;
  boxEntry: BoxEntry;
  recipeDir: string;
  existing?: AgentRecord;
  noWrite: boolean;
  versionConflict?: string;
}

export function requireTemplateAccess(plans: readonly TemplateImportPlan<TemplateImportOptions>[]): void {
  if (plans.some(p => p.options.authorizeCommit && !p.options.authorizeCommit(p.targetBoxId))) {
    throw new TemplateImportAccessDenied("Template import write access is no longer available; nothing was changed.");
  }
}

export class TemplateModelMissing extends Error {
  readonly status = 409;
  constructor() { super("This template needs a model to install. Configure the model and retry. Nothing was changed."); }
}

/** Check the whole batch before any writes. New personas use the installation default.
 * Only a greeting is optional. Never stamp a recipe installed if its setup cannot run. */
export async function templateSetupReady(plans: readonly TemplateImportPlan[], provider: ProviderProfile): Promise<boolean> {
  const fresh = plans.filter(p => !p.noWrite && !p.existing);
  const ready = fresh.length === 0 || await modelConfigured(provider);
  if (!ready && fresh.some(p => !profileOnly(p.template) || p.template.gettingStarted)) throw new TemplateModelMissing();
  for (const plan of plans) {
    if (plan.existing && !plan.noWrite && !await modelConfigured(effectiveProviderFor(plan.existing.profile, provider))) throw new TemplateModelMissing();
  }
  return ready;
}

export class TemplateImportConflict extends Error {
  readonly status = 409;
}

export class TemplateImportAccessDenied extends Error {
  readonly status = 403;
}

export class TemplateImportBoxUnavailable extends Error {
  readonly status = 503;
}

export class TemplateImportBoxQueryError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function templateImportHttpStatus(error: unknown): number {
  return typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : 500;
}

export class TemplateImportPlanner {
  private readonly activeNames = new Map<string, string>();
  private readonly activePaths = new Map<string, string>();

  constructor(
    private readonly registry: AgentRegistry,
    private readonly paths: TemplateRecipePathStore,
    private readonly boxClientById: (boxId: string) => BoxClient | undefined
  ) {}

  async plan<T extends TemplateImportPlanningOptions>(requests: readonly TemplateImportRequest<T>[]): Promise<TemplateImportPlan<T>[]> {
    const plans = requests.map(request => this.makePlan(request));
    const boxes = new Set<string>();
    for (const plan of plans) {
      if (plan.noWrite) continue;
      boxes.add(plan.targetBoxId);
    }
    const inventory = new Map<string, Set<string>>();
    for (const boxId of boxes) {
      const box = this.boxClientById(boxId);
      if (box === undefined) throw new TemplateImportBoxUnavailable("Box is not connected. Start Box, then retry. Nothing was created or changed.");
      const entry = this.registry.boxById(boxId);
      if (entry === undefined) throw new TemplateImportConflict("No such template target box. Nothing was created or changed.");
      let paths: Set<string>;
      try {
        paths = new Set((await box.listDir(templatesDir(entry))).entries.map(row => row.name));
      } catch (error) {
        if (isMissingDirectory(error)) paths = new Set();
        else if (error instanceof BoxError && (error.kind === "unreachable" || error.kind === "timeout")) {
          throw new TemplateImportBoxUnavailable(`Box is ${error.kind}. Start Box, then retry. Nothing was created or changed.`);
        } else {
          const status = error instanceof BoxError && error.status !== undefined ? error.status : 502;
          throw new TemplateImportBoxQueryError(`Could not check recipe directories in Box (HTTP ${status}): ${messageOf(error)}. Nothing was created or changed.`, status);
        }
      }
      inventory.set(boxId, paths);
    }
    const ledger = plans.some(plan => !plan.noWrite) ? this.paths.entries() : [];
    const names = new Set<string>();
    const dirs = new Set<string>();
    for (const plan of plans) {
      if (plan.noWrite) continue;
      if (plan.options.freeName && plan.existing === undefined) this.chooseFreeName(plan, inventory.get(plan.targetBoxId) ?? new Set(), ledger, names, dirs);
      const nameKey = `${plan.targetBoxId}\0${plan.name}`;
      const dirKey = `${plan.targetBoxId}\0${plan.recipeDir}`;
      if (names.has(nameKey) || dirs.has(dirKey)) throw pathConflict(plan.recipeDir, plan.name);
      names.add(nameKey);
      dirs.add(dirKey);
      const owner = ledger.find(entry => entry.boxId === plan.targetBoxId && entry.recipeDir === plan.recipeDir)?.agentId;
      if (owner !== undefined && owner !== plan.existing?.id) throw pathConflict(plan.recipeDir, plan.name);
      const occupied = inventory.get(plan.targetBoxId)?.has(basename(plan.recipeDir)) === true;
      if (occupied && (owner === undefined || owner !== plan.existing?.id)) throw unownedPathConflict(plan.recipeDir);
      const pathAgent = this.registry.agentsIn(plan.targetBoxId).find(agent =>
        agent.id !== plan.existing?.id && recipeDirFor(agent.profile.name, plan.boxEntry) === plan.recipeDir
      );
      if (pathAgent !== undefined) throw pathConflict(plan.recipeDir, plan.name);
      const nameAgent = this.registry.agentsIn(plan.targetBoxId).find(agent =>
        agent.id !== plan.existing?.id && agent.profile.name === plan.name
      );
      if (nameAgent !== undefined) throw nameConflict(plan.name);
    }
    return plans;
  }

  reserve<T extends TemplateImportPlanningOptions>(plans: readonly TemplateImportPlan<T>[]): { token: string; release: () => void } {
    const token = randomUUID();
    for (const plan of plans) {
      if (plan.noWrite) continue;
      if (this.boxClientById(plan.targetBoxId) === undefined) throw new TemplateImportBoxUnavailable("Box is not connected. Start Box, then retry. Nothing was created or changed.");
      if (plan.existing !== undefined && !this.registry.has(plan.existing.id)) throw new TemplateImportConflict("The agent changed while the import was being checked. Nothing was created or changed; retry.");
      const nameKey = `${plan.targetBoxId}\0${plan.name}`;
      const dirKey = `${plan.targetBoxId}\0${plan.recipeDir}`;
      if (this.activeNames.has(nameKey) || this.activePaths.has(dirKey)) throw pathConflict(plan.recipeDir, plan.name);
      const owner = this.paths.ownerOf(plan.targetBoxId, plan.recipeDir);
      if (owner !== undefined && owner !== plan.existing?.id) throw pathConflict(plan.recipeDir, plan.name);
      const nameAgent = this.registry.agentsIn(plan.targetBoxId).find(agent => agent.id !== plan.existing?.id && agent.profile.name === plan.name);
      if (nameAgent !== undefined) throw nameConflict(plan.name);
      const pathAgent = this.registry.agentsIn(plan.targetBoxId).find(agent => agent.id !== plan.existing?.id && recipeDirFor(agent.profile.name, plan.boxEntry) === plan.recipeDir);
      if (pathAgent !== undefined) throw pathConflict(plan.recipeDir, plan.name);
    }
    for (const plan of plans) {
      if (plan.noWrite) continue;
      this.activeNames.set(`${plan.targetBoxId}\0${plan.name}`, token);
      this.activePaths.set(`${plan.targetBoxId}\0${plan.recipeDir}`, token);
    }
    return { token, release: () => {
      for (const [key, value] of this.activeNames) if (value === token) this.activeNames.delete(key);
      for (const [key, value] of this.activePaths) if (value === token) this.activePaths.delete(key);
    } };
  }

  persistPaths(entries: readonly { plan: TemplateImportPlan; agentId: string }[]): void {
    if (entries.length === 0) return;
    try {
      this.paths.reserve(entries.map(({ plan, agentId }) => ({ boxId: plan.targetBoxId, recipeDir: plan.recipeDir, agentId })));
    } catch (error) {
      if (error instanceof TemplateRecipePathConflict) throw new TemplateImportConflict(error.message);
      throw error;
    }
  }

  private makePlan<T extends TemplateImportPlanningOptions>(request: TemplateImportRequest<T>): TemplateImportPlan<T> {
    const { template, options } = request;
    const targetBoxId = options.boxId ?? this.registry.box.id;
    const boxEntry = this.registry.boxById(targetBoxId);
    if (boxEntry === undefined) throw new TemplateImportConflict("No such template target box. Nothing was created or changed.");
    const existing = options.shareId === undefined ? undefined : this.registry.agentsIn(targetBoxId).find(agent => agent.profile.importedFrom?.id === options.shareId);
    const have = existing?.profile.importedFrom?.version;
    const incoming = template.meta?.version;
    const versionConflict = existing !== undefined && have !== incoming && incoming !== undefined && options.update !== true
      ? `${existing.profile.name} was imported from this template at v${have ?? "?"}; this is v${incoming}. Import again with update to have ${existing.profile.name} take up the new version — nothing is overwritten without that.`
      : undefined;
    const noWrite = existing !== undefined && (have === incoming || incoming === undefined || versionConflict !== undefined);
    const name = normalizeAgentName(existing?.profile.name ?? (options.name?.trim() || template.profile.name));
    const recipeDir = noWrite
      ? ""
      : existing === undefined
      ? recipeDirFor(name, boxEntry)
      : this.paths.pathForAgent(targetBoxId, existing.id) ?? recipeDirFor(name, boxEntry);
    if (!options.freeName && existing === undefined && this.registry.agentsIn(targetBoxId).some(agent => agent.profile.name === name)) throw nameConflict(name);
    return { template, options, id: options.shareId ?? templateId(), name, targetBoxId, boxEntry, recipeDir, ...(existing ? { existing } : {}), noWrite, ...(versionConflict ? { versionConflict } : {}) };
  }

  private chooseFreeName<T extends TemplateImportPlanningOptions>(plan: TemplateImportPlan<T>, occupied: Set<string>, ledger: readonly { boxId: string; recipeDir: string; agentId: string }[], names: Set<string>, dirs: Set<string>): void {
    const base = plan.name;
    const candidates = [base, ...Array.from({ length: 98 }, (_, index) => withNameSuffix(base, String(index + 2), plan.boxEntry)), withNameSuffix(base, String(Date.now()), plan.boxEntry)];
    for (const candidate of candidates) {
      const name = normalizeAgentName(candidate);
      const recipeDir = recipeDirFor(name, plan.boxEntry);
      const nameKey = `${plan.targetBoxId}\0${name}`;
      const dirKey = `${plan.targetBoxId}\0${recipeDir}`;
      const takenName = this.registry.agentsIn(plan.targetBoxId).some(agent => agent.profile.name === name);
      const takenPath = this.registry.agentsIn(plan.targetBoxId).some(agent => recipeDirFor(agent.profile.name, plan.boxEntry) === recipeDir);
      const reserved = ledger.some(entry => entry.boxId === plan.targetBoxId && entry.recipeDir === recipeDir);
      if (name === "" || takenName || takenPath || reserved || occupied.has(basename(recipeDir)) || names.has(nameKey) || dirs.has(dirKey) || this.activeNames.has(nameKey) || this.activePaths.has(dirKey)) continue;
      plan.name = name;
      plan.recipeDir = recipeDir;
      return;
    }
    throw new TemplateImportConflict(`No free recipe name is available for ${base}. Nothing was created or changed.`);
  }
}

function withNameSuffix(base: string, suffix: string, box: BoxEntry): string {
  const basePath = recipeDirFor(base, box);
  let prefix = base.slice(0, AGENT_NAME_MAX_LENGTH - suffix.length - 1).trimEnd();
  let name = normalizeAgentName(`${prefix} ${suffix}`);
  while (prefix.length > 0 && recipeDirFor(name, box) === basePath) {
    prefix = prefix.slice(0, -1).trimEnd();
    name = normalizeAgentName(`${prefix} ${suffix}`);
  }
  return name;
}

function pathConflict(path: string, name: string): TemplateImportConflict {
  return new TemplateImportConflict(`The recipe directory for "${name}" is already in use (${path}). Nothing was changed. Import the available template under a different name to create a copy; it will not update the original agent.`);
}

function nameConflict(name: string): TemplateImportConflict {
  return new TemplateImportConflict(`An agent named ${name} already exists here. Nothing was changed. Import the available template under a different name to create a copy; it will not update the original agent.`);
}

function unownedPathConflict(path: string): TemplateImportConflict {
  return new TemplateImportConflict(`The existing recipe directory ${path} has no verifiable owner. Nothing was changed. Import the available template under a different name to create a copy; it will not update the original agent.`);
}

function isMissingDirectory(error: unknown): boolean {
  return error instanceof Error && /ENOENT|no such file or directory|does not exist/i.test(error.message);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
