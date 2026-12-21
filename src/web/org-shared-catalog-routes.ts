/**
 * Web routes for Organisation Dual-Track Shared MCP & Skills Catalog (INV-2783):
 *   - GET  /api/org-catalog          (admin & driver: published catalog + pending queue for admin / own pending for driver)
 *   - POST /api/org-catalog/preview  (admin & driver: dry-run secret sanitization + docs/122 persistence check)
 *   - POST /api/org-catalog/submit   (admin & driver: sanitized share to org)
 *   - POST /api/org-catalog/review   (admin only, ledger-recorded: approve_shared / reject)
 *   - POST /api/org-catalog/policy   (admin only, ledger-recorded: toggle allowDirectMemberShare)
 *   - POST /api/org-catalog/toggle   (admin & driver: opt in/out of a shared catalog item)
 *   - POST /api/org-catalog/remove   (admin only, ledger-recorded: remove item)
 */

import {
  checkPersistencePaths,
  isItemActiveForMember,
  sanitizeSharedSubmission,
  type OrgSharedCatalogStore,
  type SharedCatalogItem,
  type SharedCatalogKind,
  type SharedCatalogSubmission,
  type SharedCatalogTrack,
} from "../host/org-shared-catalog.ts";
import { apiError } from "./api-error.ts";

export interface OrgSharedCatalogDeps {
  store: OrgSharedCatalogStore;
}

export interface OrgSharedCatalogContext {
  route: string;
  role: "admin" | "driver" | "viewer" | "none";
  /** The roster's id of who asks: what an author and a member's opt-in are kept under, never the sign-in identity (INV-2819). */
  principalId?: string;
  principalName?: string;
  personalBoxId?: string;
  body(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  refusedAdmin(): boolean;
  adminActRefused(act: { act: string; subject: string; to?: string }): boolean;
  log(line: string): void;
}

function toStringRecord(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function parseSubmission(body: Record<string, unknown>): SharedCatalogSubmission | null {
  const kind: SharedCatalogKind = body.kind === "mcp" ? "mcp" : "skill";
  const name = String(body.name ?? "").trim();
  if (!name) return null;
  return {
    kind,
    name,
    description: typeof body.description === "string" ? body.description : undefined,
    version: typeof body.version === "string" ? body.version : undefined,
    endpointUrl: typeof body.endpointUrl === "string" ? body.endpointUrl : undefined,
    command: typeof body.command === "string" ? body.command : undefined,
    args: Array.isArray(body.args) ? body.args.filter((a): a is string => typeof a === "string") : undefined,
    headers: toStringRecord(body.headers),
    env: toStringRecord(body.env),
    body: typeof body.body === "string" ? body.body : undefined,
    hasSetupScript: body.hasSetupScript === true,
  };
}

function viewItem(item: SharedCatalogItem, principalId: string) {
  return {
    id: item.id,
    kind: item.kind,
    track: item.track,
    status: item.status,
    name: item.name,
    description: item.description,
    version: item.version,
    authorName: item.authorName,
    endpointUrl: item.endpointUrl ?? "",
    command: item.command ?? "",
    args: item.args ?? [],
    // As cleaned on the way in: the skill's own text, so whoever approves it reads what members will run (INV-2811).
    body: item.body ?? "",
    secretSlots: item.secretSlots,
    hasSetupScript: item.hasSetupScript,
    enabledCount: Object.keys(item.enabledBy).length,
    enabledForMe: isItemActiveForMember(item, principalId),
    reviewNote: item.reviewNote ?? "",
    updatedAt: item.updatedAt,
  };
}

export async function orgSharedCatalogRoute(deps: OrgSharedCatalogDeps, ctx: OrgSharedCatalogContext): Promise<boolean> {
  if (!ctx.route.includes("/api/org-catalog")) return false;
  if (ctx.role === "none" || ctx.role === "viewer") {
    ctx.send(403, apiError("org-catalog-denied"));
    return true;
  }
  const admin = ctx.role === "admin";
  const principalKey = ctx.principalId ?? "default";

  if (ctx.route === "GET /api/org-catalog") {
    // An item that could not be cleaned is no one's to read as it is: an admin is told it is there, and why, without it.
    const stored = deps.store.listAll(), all = stored.filter(i => deps.store.cleanFailure(i.id) === undefined);
    const needsAttention = admin ? stored.filter(i => deps.store.cleanFailure(i.id) !== undefined).map(i => ({ id: i.id, name: i.name, reason: deps.store.cleanFailure(i.id)! })) : [];
    const published = all.filter(i => i.status === "published").map(i => viewItem(i, principalKey));
    const pending = all
      .filter(i => i.status === "pending_review" && (admin || i.authorId === principalKey))
      .map(i => viewItem(i, principalKey));
    ctx.send(200, {
      items: published,
      pending,
      policy: deps.store.policy(),
      isAdmin: admin,
      ...(needsAttention.length > 0 ? { needsAttention } : {}),
    });
    return true;
  }

  if (ctx.route === "POST /api/org-catalog/preview") {
    const body = await ctx.body();
    const sub = parseSubmission(body);
    if (!sub) {
      ctx.send(400, apiError("org-catalog-name-required"));
      return true;
    }
    const sanitized = sanitizeSharedSubmission(sub);
    const persistence = checkPersistencePaths(sub);
    ctx.send(200, { ...sanitized, persistence });
    return true;
  }

  if (ctx.route === "POST /api/org-catalog/submit") {
    const body = await ctx.body();
    const sub = parseSubmission(body);
    if (!sub) {
      ctx.send(400, apiError("org-catalog-name-required"));
      return true;
    }
    const requestedTrack: SharedCatalogTrack | undefined = body.track === "required" ? "required" : "shared";
    const result = deps.store.submit(sub, {
      principalId: principalKey,
      name: ctx.principalName || principalKey,
      admin,
      requestedTrack,
    });
    if (!result.ok) {
      ctx.send(400, { ...apiError("org-catalog-volatile-path"), issues: result.issues });
      return true;
    }
    ctx.log(`org-catalog: submitted ${result.item.kind} ${result.item.name} (${result.item.status}, redacted=${result.redactedCount})`);
    ctx.send(200, {
      ok: true,
      item: viewItem(result.item, principalKey),
      strippedSlots: result.strippedSlots,
      redactedCount: result.redactedCount,
    });
    return true;
  }

  if (ctx.route === "POST /api/org-catalog/review") {
    if (ctx.refusedAdmin()) return true;
    const body = await ctx.body();
    const id = String(body.id ?? "").trim();
    const action = body.action;
    // Promoting to "required" is no longer offered (INV-2811): it promised an installation nothing performs.
    if (action !== "approve_shared" && action !== "reject") {
      ctx.send(400, apiError("org-catalog-review-invalid"));
      return true;
    }
    const existing = deps.store.byId(id);
    if (!existing) {
      ctx.send(404, apiError("org-catalog-not-found"));
      return true;
    }
    if (action === "approve_shared" && deps.store.cleanFailure(id) !== undefined) {
      ctx.send(409, apiError("org-catalog-not-cleaned", { why: deps.store.cleanFailure(id)! }));
      return true;
    }
    if (ctx.adminActRefused({ act: "org-catalog.review", subject: existing.name, to: action })) return true;
    const updated = deps.store.review(id, {
      action,
      note: typeof body.note === "string" ? body.note : undefined,
    });
    ctx.log(`org-catalog: reviewed ${existing.name} -> ${action}`);
    // An item that could not be cleaned is answered for by its id alone: its contents were never checked (INV-2811).
    const unchecked = deps.store.cleanFailure(id) !== undefined;
    ctx.send(200, { ok: true, ...(unchecked ? { id } : { item: updated ? viewItem(updated, principalKey) : null }) });
    return true;
  }

  if (ctx.route === "POST /api/org-catalog/policy") {
    if (ctx.refusedAdmin()) return true;
    const body = await ctx.body();
    const allow = body.allowDirectMemberShare === true;
    if (ctx.adminActRefused({ act: "org-catalog.policy", subject: "allowDirectMemberShare", to: String(allow) })) return true;
    const policy = deps.store.setAllowDirectMemberShare(allow);
    ctx.log(`org-catalog: allowDirectMemberShare=${allow}`);
    ctx.send(200, { ok: true, policy });
    return true;
  }

  if (ctx.route === "POST /api/org-catalog/toggle") {
    const body = await ctx.body();
    const id = String(body.id ?? "").trim();
    const enabled = body.enabled !== false;
    if (deps.store.cleanFailure(id) !== undefined) { ctx.send(404, apiError("org-catalog-not-found")); return true; }
    const updated = deps.store.toggleForMember(id, principalKey, ctx.personalBoxId ?? "default", enabled);
    if (!updated) {
      ctx.send(404, apiError("org-catalog-not-found"));
      return true;
    }
    ctx.send(200, { ok: true, item: viewItem(updated, principalKey) });
    return true;
  }

  if (ctx.route === "POST /api/org-catalog/remove") {
    if (ctx.refusedAdmin()) return true;
    const body = await ctx.body();
    const id = String(body.id ?? "").trim();
    const existing = deps.store.byId(id);
    if (!existing) {
      ctx.send(404, apiError("org-catalog-not-found"));
      return true;
    }
    if (ctx.adminActRefused({ act: "org-catalog.remove", subject: existing.name })) return true;
    deps.store.remove(id);
    ctx.log(`org-catalog: removed ${existing.name}`);
    ctx.send(200, { ok: true, removed: id });
    return true;
  }

  return false;
}
