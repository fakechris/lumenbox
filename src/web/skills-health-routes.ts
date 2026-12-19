/**
 * Web routes for Skills Health Cards & In-Place Remediation (INV-2780).
 * Also hosts `GET /api/skills` moved out of server.ts to preserve file ceilings.
 *
 * Health states computed per skill:
 *   - `pending_consent`: organisation skill has a setup script awaiting consent for this sandbox (INV-2222)
 *   - `missing_connector`: skill declares `needs.connectors` or `needs.secrets` not yet satisfied
 *   - `env_not_ready`: skill has load/check problems (docs/122)
 *   - `ready`: all declared prerequisites satisfied
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentboxHome } from "../config.ts";
import type { Skill } from "../host/skills.ts";
import { CATALOG_CONNECTORS, CATALOG_CREWS, CATALOG_EXPERTS, expertNamed, summaryIn } from "../host/catalog.ts";
import { apiError } from "./api-error.ts";
import type { BoxEntry } from "../box/boxes.ts";
import { yoursOf } from "./first-screen-route.ts";

export function catalogPayload(locale: "zh" | "en") {
  return {
    experts: CATALOG_EXPERTS.map(e => ({
      slug: e.slug, domain: e.domain, name: e.name, title: e.title,
      summary: summaryIn(e, locale), description: e.description, tools: e.tools, skills: e.skills,
    })),
    crews: CATALOG_CREWS.map(c => ({
      slug: c.slug, domain: c.domain, name: c.name, summary: summaryIn(c, locale),
      members: c.members.map(slug => { const r = expertNamed(slug); return { slug, name: r?.name, title: r?.title }; }),
    })),
    connectors: CATALOG_CONNECTORS,
  };
}

export type SkillHealthState = "ready" | "missing_connector" | "pending_consent" | "env_not_ready";
export type SkillSourceKind = "org_required" | "org_shared" | "personal";

export interface SkillConsentInfo {
  slug: string;
  agreed?: boolean;
  summary?: string;
}

export interface SkillHealthItem {
  slug: string;
  name: string;
  description: string;
  scope: string;
  path: string;
  source: SkillSourceKind;
  enabled: boolean;
  health: SkillHealthState;
  missingConnector?: string;
  consentBoxId?: string;
  scriptSummary?: string;
  canConsent?: boolean;
  envReason?: string;
}

export class SkillsPrefsStore {
  private disabled: Record<string, string[]> = {};
  private readonly filePath: string;

  constructor(home: string = agentboxHome()) {
    this.filePath = join(home, "skills-prefs.json");
    this.reload();
  }

  reload(): void {
    this.disabled = {};
    if (!existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as { disabled?: Record<string, string[]> };
      if (raw && typeof raw.disabled === "object" && raw.disabled !== null) {
        for (const [k, list] of Object.entries(raw.disabled)) {
          if (Array.isArray(list)) this.disabled[k] = list.filter((s): s is string => typeof s === "string");
        }
      }
    } catch {
      this.disabled = {};
    }
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify({ disabled: this.disabled }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.filePath);
  }

  private keyOf(principalId?: string): string {
    return principalId && principalId.trim() !== "" ? principalId.trim() : "default";
  }

  isDisabled(principalId: string | undefined, slug: string): boolean {
    return (this.disabled[this.keyOf(principalId)] ?? []).includes(slug);
  }

  setEnabled(principalId: string | undefined, slug: string, enabled: boolean): boolean {
    const key = this.keyOf(principalId);
    const list = new Set(this.disabled[key] ?? []);
    if (enabled) list.delete(slug);
    else list.add(slug);
    this.disabled[key] = [...list];
    this.save();
    return enabled;
  }
}

export interface SkillsHealthDeps {
  prefs: SkillsPrefsStore;
  loadSkills(boxId?: string): Promise<{ skills: readonly Skill[]; problems: readonly string[] }>;
  connectedConnectors(): readonly string[];
  availableSecrets(): readonly string[];
  pendingConsents(boxId: string): readonly SkillConsentInfo[];
  mayConsent(boxId: string): boolean;
}

export interface SkillsHealthContext {
  route: string;
  role: "admin" | "driver" | "viewer" | "none";
  principalId?: string;
  boxId: string;
  body(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  adminActRefused(act: { act: string; subject: string; to?: string }): boolean;
  log(line: string): void;
}

export function computeSkillHealth(
  skill: Skill,
  opts: {
    boxId: string;
    connectedConnectors: ReadonlySet<string>;
    availableSecrets: ReadonlySet<string>;
    pendingConsent?: SkillConsentInfo;
    canConsent: boolean;
    envProblem?: string;
    enabled: boolean;
  },
): SkillHealthItem {
  const source: SkillSourceKind =
    skill.origin === "organisation"
      ? (skill.required ? "org_required" : "org_shared")
      : "personal";

  let health: SkillHealthState = "ready";
  let missingConnector: string | undefined;
  let consentBoxId: string | undefined;
  let scriptSummary: string | undefined;
  let canConsent: boolean | undefined;
  let envReason: string | undefined;

  if (opts.pendingConsent && opts.pendingConsent.agreed !== true) {
    health = "pending_consent";
    consentBoxId = opts.boxId;
    scriptSummary = opts.pendingConsent.summary ?? "";
    canConsent = opts.canConsent;
  } else {
    const needConnectors = skill.needs?.connectors ?? [];
    const needSecrets = skill.needs?.secrets ?? [];
    const missingConn = needConnectors.find(c => !opts.connectedConnectors.has(c.toLowerCase()));
    const missingSec = needSecrets.find(s => !opts.availableSecrets.has(s));
    if (missingConn || missingSec) {
      health = "missing_connector";
      missingConnector = missingConn ?? missingSec;
    } else if (opts.envProblem) {
      health = "env_not_ready";
      envReason = opts.envProblem;
    }
  }

  return {
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    scope: skill.scope,
    path: skill.path,
    source,
    enabled: opts.enabled,
    health,
    ...(missingConnector !== undefined ? { missingConnector } : {}),
    ...(consentBoxId !== undefined ? { consentBoxId } : {}),
    ...(scriptSummary !== undefined ? { scriptSummary } : {}),
    ...(canConsent !== undefined ? { canConsent } : {}),
    ...(envReason !== undefined ? { envReason } : {}),
  };
}

export async function skillsHealthRoute(deps: SkillsHealthDeps, ctx: Omit<SkillsHealthContext, "boxId"> & { boxId: string | undefined }): Promise<boolean> {
  // No box of theirs and none they may read: nothing to show, rather than somebody else's (INV-2817).
  const boxId = ctx.boxId;
  if (boxId === undefined) { ctx.send(404, apiError("skills-no-readable-box")); return true; }
  return skillsHealthFor(deps, { ...ctx, boxId });
}

async function skillsHealthFor(deps: SkillsHealthDeps, ctx: SkillsHealthContext): Promise<boolean> {
  if (ctx.route === "GET /api/skills") {
    const loaded = await deps.loadSkills(ctx.boxId);
    ctx.send(200, {
      skills: loaded.skills.map(skill => ({
        slug: skill.slug,
        name: skill.name,
        description: skill.description,
        scope: skill.scope,
        path: skill.path,
      })),
      problems: loaded.problems,
    });
    return true;
  }

  if (ctx.route !== "GET /api/skills/health" && ctx.route !== "POST /api/skills/toggle") return false;
  if (ctx.role === "none" || ctx.role === "viewer") {
    ctx.send(403, apiError("skills-denied"));
    return true;
  }

  if (ctx.route === "GET /api/skills/health") {
    const loaded = await deps.loadSkills(ctx.boxId);
    const connectedSet = new Set(deps.connectedConnectors().map(c => c.toLowerCase()));
    const secretsSet = new Set(deps.availableSecrets());
    const consents = new Map(deps.pendingConsents(ctx.boxId).map(c => [c.slug, c]));
    const problemsBySlug = new Map<string, string>();
    for (const p of loaded.problems) {
      const match = /\/([^/\s]+)\/SKILL\.md/i.exec(p);
      if (match) problemsBySlug.set(match[1]!, p);
    }
    const canConsent = deps.mayConsent(ctx.boxId);
    const items = loaded.skills.map(skill => computeSkillHealth(skill, {
      boxId: ctx.boxId,
      connectedConnectors: connectedSet,
      availableSecrets: secretsSet,
      pendingConsent: consents.get(skill.slug),
      canConsent,
      envProblem: problemsBySlug.get(skill.slug),
      enabled: !deps.prefs.isDisabled(ctx.principalId, skill.slug),
    }));
    ctx.send(200, {
      boxId: ctx.boxId,
      skills: items,
      problems: loaded.problems,
    });
    return true;
  }

  // POST /api/skills/toggle
  const body = await ctx.body();
  const slug = String(body.slug ?? "").trim();
  if (!slug) {
    ctx.send(400, apiError("skills-slug-required"));
    return true;
  }
  const enabled = body.enabled !== false;
  if (ctx.role === "admin" && ctx.adminActRefused({ act: "skills.toggle", subject: slug, to: String(enabled) })) return true;
  deps.prefs.setEnabled(ctx.principalId, slug, enabled);
  ctx.log(`skills: ${slug} ${enabled ? "enabled" : "paused"}`);
  ctx.send(200, { ok: true, slug, enabled });
  return true;
}

export function buildServerSkillsDeps(
  prefs: SkillsPrefsStore,
  orchestrator: { skills: { refresh(): Promise<{ skills: readonly Skill[]; problems: readonly string[] }> }; skillsFor(b: string): { refresh(): Promise<{ skills: readonly Skill[]; problems: readonly string[] }> } },
  oauth: { connected(): readonly { provider: string }[] },
  customConnectors: { listVisible(o: { admin: boolean; principalId?: string; visibleBoxIds: readonly string[] }): readonly { enabled: boolean; name: string }[] },
  vault: { list(): readonly { id: string }[] },
  orgSkills: { setup: { forBox(b: string): readonly { slug: string; state: string; lines: readonly string[] }[] }; mayConsent(b: string, by: string): boolean },
  scope: { admin: boolean; principalId?: string; visibleBoxIds: readonly string[]; byId: string },
): SkillsHealthDeps {
  return {
    prefs,
    loadSkills: b => (b ? orchestrator.skillsFor(b) : orchestrator.skills).refresh(),
    connectedConnectors: () => [...oauth.connected().map(c => c.provider), ...customConnectors.listVisible(scope).filter(c => c.enabled).map(c => c.name)],
    availableSecrets: () => vault.list().map(s => s.id),
    pendingConsents: b => orgSkills.setup.forBox(b).map(s => ({ slug: s.slug, agreed: s.state === "agreed", summary: s.lines.join("\n") })),
    mayConsent: b => orgSkills.mayConsent(b, scope.byId),
  };
}

/**
 * Whose skills the page shows (INV-2817): the member's own box, found by the roster id boxes are recorded under, never by
 * the login id; else the default box, but only where they may read it (it is among `readable`). Undefined when neither.
 */
export function skillsBoxOf(readable: readonly BoxEntry[], person: string | undefined, mode: string | undefined, installationBox: string, defaultBox: string): string | undefined {
  return [...yoursOf(readable, person, mode, installationBox)][0] ?? (readable.some(box => box.id === defaultBox) ? defaultBox : undefined);
}
