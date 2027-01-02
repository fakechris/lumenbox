/**
 * Settings → Audit's routes, all Admin only. `GET /api/audit` is the timeline (INV-2315, host/audit-timeline.ts): one
 * page of the audit acts across the ledgers, newest first, filtered by `person`, `box`, `kind`, `from`, `to`, paged
 * by `before`. It only reads: no route here hides or edits a line.
 *
 * The export (INV-2314, docs/111 §5, §8 gap 5): an Admin asks for the organisation's audit for a
 * window and downloads it as one `.tar.gz` (host/org-audit-export.ts).
 *
 * Two steps, because the export is itself an audit act: `POST /api/audit/export` writes `audit.export` to the
 * administration ledger first (refused, nothing exported, when it cannot be written) and answers a link; the link
 * — `GET /api/audit/export/file?ticket=` — works once, for five minutes, for the same Admin, and streams the package
 * straight from the ledgers, so nothing is copied to the server's disk and nothing is held whole in memory. Anybody
 * who is not an Admin is refused at both steps.
 */

import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { heldValues } from "../host/audit-export.ts";
import { exportOrganisation, exportWindow, type OrganisationExportOptions } from "../host/org-audit-export.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { type AuditPage, type AuditQuery, auditTimeline, type TimelineNames } from "../host/audit-timeline.ts";
import type { Principals } from "../host/principals.ts";
import { unrecorded } from "./admin-act.ts";
import { apiError } from "./api-error.ts";

const LINK_MS = 5 * 60_000;
const tickets = new Map<string, { caller: string; from: string; to: string; until: number }>();

export interface AuditExportDeps {
  /** Answers 403 and returns true for anybody who is not an Admin. */
  refusedAdmin(): boolean;
  /** Whether an Admin is asking, and not somebody given only the duty of reading this page: why a join request was declined is told to Admins alone. */
  admin(): boolean;
  /** Who is asking: a link is theirs alone. */
  caller: string;
  /** The administration ledger as this request writes it (`adminAct`). */
  record: WriteAdminAct;
  readJson(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  /** Writes the package for the window to the response (`exportOrganisation`). */
  stream(window: { from: string; to: string }, sink: ServerResponse): Promise<unknown>;
  log?(line: string): void;
  now?(): number;
  /** One page of the timeline (`auditTimeline`), with who and which sandboxes the filters can choose, by name. */
  timeline?(query: AuditQuery): Promise<Omit<AuditPage, "former"> & { people: { id: string; name: string; former?: true }[]; boxes: { id: string; name: string }[] }>;
}

/** Settings → Audit's three routes; false for any other. */
export async function auditExportRoute(route: string, url: URL, res: ServerResponse, deps: AuditExportDeps): Promise<boolean> {
  if (route !== "GET /api/audit" && route !== "POST /api/audit/export" && route !== "GET /api/audit/export/file") return false;
  if (deps.refusedAdmin()) return true;
  if (route === "GET /api/audit") {
    const query: AuditQuery = {};
    for (const key of ["person", "box", "kind", "from", "to", "before"] as const) { const value = url.searchParams.get(key); if (value) query[key] = value; }
    const { from, to } = query;
    if (from !== undefined || to !== undefined) {
      // Searches may specify just one bound. Validate it without narrowing the query.
      try { exportWindow(from ?? to ?? "", to ?? from ?? ""); }
      catch { deps.send(400, apiError("audit-window")); return true; }
    }
    const limit = Number(url.searchParams.get("limit"));
    if (limit > 0) query.limit = limit;
    const page = await deps.timeline!(query);
    deps.send(200, deps.admin() ? page : { ...page, rows: page.rows.map(row => row.act === "activation.dismiss" ? { ...row, note: undefined } : row) });
    return true;
  }
  const now = deps.now?.() ?? Date.now();
  for (const [ticket, held] of tickets) if (held.until <= now) tickets.delete(ticket);
  if (route === "POST /api/audit/export") {
    const body = await deps.readJson();
    const from = typeof body.from === "string" ? body.from : "", to = typeof body.to === "string" ? body.to : "";
    try { exportWindow(from, to); } catch { deps.send(400, apiError("audit-window")); return true; }
    const refusal = unrecorded(deps.record, { act: "audit.export", subject: `${from}/${to}` });
    if (refusal !== undefined) { deps.send(refusal.status, refusal.body); return true; }
    const ticket = randomBytes(24).toString("base64url");
    tickets.set(ticket, { caller: deps.caller, from, to, until: now + LINK_MS });
    deps.send(200, { url: `/api/audit/export/file?ticket=${ticket}`, expiresAt: new Date(now + LINK_MS).toISOString() });
    return true;
  }
  const ticket = url.searchParams.get("ticket") ?? "";
  const held = tickets.get(ticket);
  if (held === undefined || held.caller !== deps.caller) { deps.send(410, apiError("audit-export-gone")); return true; }
  tickets.delete(ticket);
  const day = (iso: string) => iso.slice(0, 10).replace(/[^0-9-]/g, "");
  res.writeHead(200, {
    "content-type": "application/gzip",
    "content-disposition": `attachment; filename="lumenbox-audit-${day(held.from)}-${day(held.to)}.tar.gz"`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  try { await deps.stream({ from: held.from, to: held.to }, res); }
  catch (error) { deps.log?.(`audit export ${held.from}/${held.to} failed: ${error instanceof Error ? error.message : String(error)}`); }
  return true;
}

/** Every value the config and the vault hold, by name: what neither the package nor the timeline may carry. */
const heldOf = (home: string, vaultHeld: () => ReadonlyMap<string, string>) => new Map([...heldValues(home), ...[...vaultHeld()].map(([id, value]) => [`vault:${id}`, value] as const)]);

/** The package for a window, from this installation's ledgers, with every value the config and the vault hold redacted. */
export function organisationAuditStream(home: string, registry: OrganisationExportOptions["registry"], vaultHeld: () => ReadonlyMap<string, string>): AuditExportDeps["stream"] {
  return (window, sink) => exportOrganisation({ home, registry, ...window, held: heldOf(home, vaultHeld) }, sink);
}

/** The timeline over this installation's ledgers, with people, agents and sandboxes by name. */
export function organisationAuditTimeline(home: string, registry: Pick<AgentRegistry, "has" | "get" | "boxById" | "listBoxes">, people: Pick<Principals, "byId" | "list" | "signedIn">,
  vaultHeld: () => ReadonlyMap<string, string>): NonNullable<AuditExportDeps["timeline"]> {
  const names: TimelineNames = {
    person: id => people.byId(id)?.name,
    holder: signIn => { const now = people.signedIn(signIn); return now === undefined ? undefined : { id: now.id, name: now.name }; },
    agent: id => (registry.has(id) ? { name: registry.get(id).profile.name, ...(registry.get(id).profile.boxId !== undefined ? { box: registry.get(id).profile.boxId! } : {}) } : undefined),
    box: id => {
      const box = registry.boxById(id);
      return box === undefined ? undefined : { name: box.name, ...(Array.isArray(box.members) && box.members.length === 1 ? { owner: box.members[0]! } : {}) };
    },
  };
  // Every sandbox and person by name, as the filters offer them: that a sandbox exists and whose it is is administration (docs/111 §1).
  return async query => {
    const { former, ...page } = await auditTimeline(home, query, names, heldOf(home, vaultHeld));
    return {
      ...page,
      // Also whoever was turned down or removed: their request and what was decided about it are looked up by their name.
      people: [...people.list().map(person => ({ id: person.id, name: person.name })), ...former.map(person => ({ ...person, former: true as const }))],
      boxes: registry.listBoxes().map(box => ({ id: box.id, name: box.name })),
    };
  };
}
