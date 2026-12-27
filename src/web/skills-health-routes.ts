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

import { starterSkillsWithEvals } from "../host/starter-skills.ts";
import { parseSkillFile, type Skill } from "../host/skills.ts";
import { dutyViews, type DutyView } from "../host/duty-view.ts";
import type { UnreadSkill } from "../host/skills-unread.ts";
import {
  allRevisionsOf,
  evaluateOrgUpstream,
  type InstallSkillBox,
  type LocalSkillRevisionMeta,
  type OrgSkillUpstreamEval,
  type OrgSkillUpstreamStatus,
  readLocalSkillFiles,
  revisionMetaOf,
} from "../host/org-skill-install.ts";
import type { SkillFiles } from "../host/org-skills.ts";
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

export type SkillHealthState = "ready" | "missing_connector" | "pending_consent" | "declined" | "env_not_ready";
export type SkillSourceKind = "org_required" | "org_shared" | "personal";

export interface SkillConsentInfo {
  slug: string;
  agreed?: boolean;
  /** Its setup was declined in this box: said as declined, and may still be agreed to (INV-2817). */
  declined?: boolean;
  summary?: string;
}

export interface OrgSkillMeta {
  slug: string;
  version: number;
  digest?: string;
  at: string;
  note?: string;
  required: boolean;
}

// Localize only the shipped descriptions. A personal rewrite must remain visible.
const taskCopies = new Map(starterSkillsWithEvals()
  .filter(s => ["ops-duty", "research-brief", "data-brief"].includes(s.slug))
  .map(s => [s.slug, parseSkillFile(s.content).meta.description]));

export interface SkillHealthItem {
  defaultDescription?: boolean;
  slug: string;
  name: string;
  description: string;
  scope: string;
  path: string;
  source: SkillSourceKind;
  health: SkillHealthState;
  missingConnector?: string;
  consentBoxId?: string;
  scriptSummary?: string;
  canConsent?: boolean;
  envReason?: string;
  /** Live organisation library metadata & actual sandbox shadowing state (INV-3395). */
  orgVersion?: number;
  orgUpdatedAt?: string;
  orgNote?: string;
  shadowState?: "local_shadows_org" | "org_shadows_local";
  shadowsPath?: string;
  /** Local writable copy installed from an organisation shared skill (INV-3410). */
  upstreamVersion?: number;
  upstreamStatus?: OrgSkillUpstreamStatus;
  localModified?: boolean;
  /** Most recent restorable local backup revision for one-click undo (INV-3410). */
  lastRevision?: LocalSkillRevisionMeta;
}

interface LoadedSkills { skills: readonly Skill[]; problems: readonly string[]; unread?: readonly UnreadSkill[] }

export interface SkillsHealthDeps {
  duties?(id: string, skills: readonly Skill[]): Promise<DutyView[]>;
  loadSkills(boxId?: string): Promise<LoadedSkills>;
  connectedConnectors(): readonly string[];
  availableSecrets(): readonly string[];
  pendingConsents(boxId: string): readonly SkillConsentInfo[];
  mayConsent(boxId: string): boolean;
  orgSkills?: () => readonly OrgSkillMeta[];
  readLocalSkill?: (
    boxId: string,
    slug: string,
  ) => Promise<{ files: SkillFiles; hasSpecialEntries?: boolean; upstream?: { slug: string; version: number; digest: string; installedAt: string }; revisions?: LocalSkillRevisionMeta[] } | undefined>;
}

export interface SkillsHealthContext {
  route: string;
  role: "admin" | "driver" | "viewer" | "none";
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
    orgSkill?: OrgSkillMeta;
    upstream?: OrgSkillUpstreamEval;
    lastRevision?: LocalSkillRevisionMeta;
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
    health = opts.pendingConsent.declined === true ? "declined" : "pending_consent";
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

  // Report shadowing only when the organisation skill is still standing AND `loadSkills` observed an actual overlap in this sandbox.
  const shadowState: SkillHealthItem["shadowState"] =
    opts.orgSkill === undefined || skill.shadows === undefined
      ? undefined
      : skill.origin === "organisation"
        ? "org_shadows_local"
        : "local_shadows_org";

  return {
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    ...(source === "personal" && skill.scope === "global" && skill.name === skill.slug && taskCopies.get(skill.slug) === skill.description ? { defaultDescription: true } : {}),
    scope: skill.scope,
    path: skill.path,
    source,
    health,
    ...(missingConnector !== undefined ? { missingConnector } : {}),
    ...(consentBoxId !== undefined ? { consentBoxId } : {}),
    ...(scriptSummary !== undefined ? { scriptSummary } : {}),
    ...(canConsent !== undefined ? { canConsent } : {}),
    ...(envReason !== undefined ? { envReason } : {}),
    ...(opts.orgSkill !== undefined ? { orgVersion: opts.orgSkill.version, orgUpdatedAt: opts.orgSkill.at } : {}),
    ...(opts.orgSkill?.note !== undefined ? { orgNote: opts.orgSkill.note } : {}),
    ...(shadowState !== undefined ? { shadowState } : {}),
    ...(shadowState !== undefined && skill.shadows !== undefined ? { shadowsPath: skill.shadows } : {}),
    ...(opts.upstream !== undefined
      ? {
          upstreamVersion: opts.upstream.installedVersion,
          upstreamStatus: opts.upstream.status,
          localModified: opts.upstream.localModified,
        }
      : {}),
    ...(opts.lastRevision !== undefined ? { lastRevision: opts.lastRevision } : {}),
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
      unread: loaded.unread ?? [],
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
    const duties = new Map((await deps.duties?.(ctx.boxId, loaded.skills) ?? []).map(d => [d.slug, d]));
    const connectedSet = new Set(deps.connectedConnectors().map(c => c.toLowerCase()));
    const secretsSet = new Set(deps.availableSecrets());
    const consents = new Map(deps.pendingConsents(ctx.boxId).map(c => [c.slug, c]));
    const problemsBySlug = new Map<string, string>();
    for (const p of loaded.problems) {
      const match = /\/([^/\s]+)\/SKILL\.md/i.exec(p);
      if (match) problemsBySlug.set(match[1]!, p);
    }
    const canConsent = deps.mayConsent(ctx.boxId);
    const orgBySlug = new Map((deps.orgSkills?.() ?? []).map(item => [item.slug, item]));
    const items = await Promise.all(loaded.skills.map(async skill => {
      let upstream: OrgSkillUpstreamEval | undefined;
      let lastRevision: LocalSkillRevisionMeta | undefined;
      let orgSkill = orgBySlug.get(skill.slug);
      if (skill.origin !== "organisation" && skill.hasOrgUpstream && deps.readLocalSkill !== undefined) {
        const local = await deps.readLocalSkill(ctx.boxId, skill.slug).catch(() => undefined);
        if (local?.revisions && local.revisions.length > 0) lastRevision = local.revisions[local.revisions.length - 1];
        if (local?.upstream !== undefined) {
          const targetOrg = orgBySlug.get(local.upstream.slug);
          orgSkill = targetOrg;
          upstream = evaluateOrgUpstream(
            local.files,
            local.upstream,
            targetOrg !== undefined ? { slug: targetOrg.slug, version: targetOrg.version, digest: targetOrg.digest ?? "", required: targetOrg.required } : undefined,
            local.hasSpecialEntries === true,
          );
        }
      }
      return computeSkillHealth(skill, {
        boxId: ctx.boxId,
        connectedConnectors: connectedSet,
        availableSecrets: secretsSet,
        pendingConsent: consents.get(skill.slug),
        canConsent,
        envProblem: problemsBySlug.get(skill.slug),
        orgSkill,
        upstream,
        lastRevision,
      });
    }));
    ctx.send(200, {
      boxId: ctx.boxId,
      skills: items.map(item => duties.has(item.slug) ? { ...item, duty: duties.get(item.slug) } : item),
      problems: loaded.problems,
      unread: loaded.unread ?? [],
    });
    return true;
  }

  // POST /api/skills/toggle: pausing a skill is withdrawn (INV-2817). Nothing that loads skills ever read the pause, so a
  // paused skill went on being offered and used; it is refused rather than recorded as though it stopped anything.
  ctx.send(400, apiError("skills-pause-withdrawn"));
  return true;
}

export function buildServerSkillsDeps(
  orchestrator: {
    registry?: { boxById(id: string): import("../host/box-paths.ts").BoxPlace };
    boxClientById?(id: string): import("../box/client.ts").BoxClient | undefined; skills: { refresh(): Promise<LoadedSkills> }; skillsFor(b: string): { refresh(): Promise<LoadedSkills> } },
  oauth: { connected(): readonly { provider: string }[] },
  customConnectors: { listVisible(o: { admin: boolean; principalId?: string; visibleBoxIds: readonly string[] }): readonly { enabled: boolean; name: string }[] },
  vault: { list(): readonly { id: string }[] },
  orgSkills: {
    library?: {
      listSafe?(): readonly OrgSkillMeta[];
      list(): readonly OrgSkillMeta[];
      redactLines?(lines: readonly string[]): string[];
    };
    setup: { forBox(b: string): readonly { slug: string; state: string; lines: readonly string[] }[] };
    mayConsent(b: string, by: string): boolean;
  },
  /** `principalId` is the roster id (`personOf`); a connector is visible by it alone (INV-3391). */
  scope: { admin: boolean; principalId?: string; visibleBoxIds: readonly string[]; byId: string },
  localBox?: { client: (b: string) => InstallSkillBox | undefined; skillsDir: (b: string) => string | undefined },
): SkillsHealthDeps {
  return {
    duties: async (id, skills) => {
      if (!scope.visibleBoxIds.includes(id) || !skills.some(s => s.residence?.daemon)) return [];
      const place = orchestrator.registry?.boxById(id);
      if (!place || place.kind === "host") return [];
      return dutyViews(skills, orchestrator.boxClientById?.(id), place, true);
    },
    loadSkills: b => (b ? orchestrator.skillsFor(b) : orchestrator.skills).refresh(),
    connectedConnectors: () => [...oauth.connected().map(c => c.provider), ...customConnectors.listVisible(scope).filter(c => c.enabled).map(c => c.name)],
    availableSecrets: () => vault.list().map(s => s.id),
    pendingConsents: b =>
      orgSkills.setup.forBox(b).map(s => ({
        slug: s.slug,
        agreed: s.state === "agreed",
        declined: s.state === "declined",
        summary: (orgSkills.library?.redactLines?.(s.lines) ?? s.lines).join("\n"),
      })),
    mayConsent: b => orgSkills.mayConsent(b, scope.byId),
    orgSkills: () => orgSkills.library?.listSafe?.() ?? orgSkills.library?.list() ?? [],
    ...(localBox !== undefined
      ? {
          readLocalSkill: async (boxId, slug) => {
            const client = localBox.client(boxId);
            const dir = localBox.skillsDir(boxId);
            if (client === undefined || dir === undefined) return undefined;
            const local = await readLocalSkillFiles(client, `${dir}/${slug}`);
            return "error" in local || !local.exists
              ? undefined
              : {
                  files: local.files,
                  ...(local.specialEntries.length > 0 ? { hasSpecialEntries: true } : {}),
                  ...(local.upstream !== undefined ? { upstream: local.upstream } : {}),
                  revisions: allRevisionsOf(local).map(revisionMetaOf),
                };
          },
        }
      : {}),
  };
}

/**
 * Whose skills the page shows (INV-2817): the member's own box, found by the roster id boxes are recorded under, never by
 * the login id; else the default box, but only where they may read it (it is among `readable`). Undefined when neither.
 */
export function skillsBoxOf(readable: readonly BoxEntry[], person: string | undefined, mode: string | undefined, installationBox: string, defaultBox: string): string | undefined {
  return [...yoursOf(readable, person, mode, installationBox)][0] ?? (readable.some(box => box.id === defaultBox) ? defaultBox : undefined);
}
