import { embeddedHostEnabled } from "../config.ts";
/**
 * Settings → Sandboxes → Private sites the browser may open (INV-2368): the installation's list,
 * read and changed by an Admin only, each change a line in the administration ledger before it
 * takes effect (docs/111 §7). What an entry is, and what no entry can open, is
 * src/egress/browser-sites.ts; where the list lives, host/browser-sites-store.ts.
 *
 *   - `GET  /api/browser-sites`  the list, and the backend, so the page says what works where.
 *   - `POST /api/browser-sites`  `{ sites?: string[], onlyListed?: boolean }`: the whole list, every
 *     entry checked and none kept when one is refused; and on a personal installation the switch
 *     "Only open private sites I list" (`privateRule`). An organisation lists always; it has no switch.
 */

import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { privateRule, type BrowserSitesStore } from "../host/browser-sites-store.ts";
import type { InstallationMode } from "../host/installation.ts";
import { browserSiteEntry, MAX_BROWSER_SITES } from "../egress/browser-sites.ts";
import { unrecorded } from "./admin-act.ts";
import { apiError } from "./api-error.ts";
import { browserSessionsRoute, createSiteSessions, type BrowserSessionsDeps } from "./browser-sessions-routes.ts";
export { createSiteSessions };

export interface BrowserSitesDeps {
  store: BrowserSitesStore;
  record: WriteAdminAct;
  /** True when the caller is not an Admin, and the refusal was already sent: the route then answers status 0. */
  refusedAdmin: () => boolean;
  readJson: () => Promise<Record<string, unknown>>;
  /** The edition (installation.ts `installationOf`): decides what an unlisted private address does (`privateRule`). */
  mode: () => InstallationMode;
  /** Where this installation's sandboxes run: on a cluster the list is carried into a NetworkPolicy too. */
  backend: () => "docker" | "kubernetes";
  /** After a change: carry it to the platform's network rules (PersonalBoxDriver `allowBrowserSites`). */
  changed: (sites: readonly string[]) => Promise<void>;
  log: (line: string) => void;
  sessions?: Pick<BrowserSessionsDeps, "store" | "dispatch">;
}

type Reply = { status: number; body: unknown };

function view(deps: BrowserSitesDeps): Record<string, unknown> {
  const edition = deps.mode() === "single-machine" ? "personal" : "organisation";
  return { ...(embeddedHostEnabled() ? { embeddedHost: true } : {}),
    sites: deps.store.list(), backend: deps.backend(), max: MAX_BROWSER_SITES, edition, onlyListed: deps.store.onlyListed(), rule: privateRule(deps.mode(), deps.store.onlyListed()) };
}

export async function browserSitesRoute(route: string, deps: BrowserSitesDeps): Promise<Reply | undefined> {
  if (deps.sessions !== undefined) {
    const sess = await browserSessionsRoute(route, { ...deps.sessions, record: deps.record, refusedAdmin: deps.refusedAdmin, readJson: deps.readJson, log: deps.log });
    if (sess !== undefined) return sess;
  }
  if (route !== "GET /api/browser-sites" && route !== "POST /api/browser-sites") return undefined;
  if (deps.refusedAdmin()) return { status: 0, body: null };
  if (route === "GET /api/browser-sites") return { status: 200, body: view(deps) };
  const body = await deps.readJson();
  // The personal switch alone, or the list alone: what the request does not name stays as it is.
  const onlyListed = typeof body.onlyListed === "boolean" && deps.mode() === "single-machine" ? body.onlyListed : deps.store.onlyListed();
  const raw = Array.isArray(body.sites) ? body.sites.map(String) : deps.store.list();
  if (raw.length > MAX_BROWSER_SITES) return { status: 400, body: apiError("browser-sites-too-many", { max: MAX_BROWSER_SITES }) };
  const sites: string[] = [];
  for (const entry of raw) {
    const checked = browserSiteEntry(entry);
    if (!checked.ok) return { status: 400, body: apiError(checked.reason === "never" ? "browser-site-never" : "browser-site-invalid", { entry }) };
    if (!sites.includes(checked.entry)) sites.push(checked.entry);
  }
  // The act names the sites themselves: they are where agents' browsers may go, not secrets.
  const switched = onlyListed !== deps.store.onlyListed();
  const acts = [
    ...(switched ? [{ act: "box.browser-private", before: privateRule(deps.mode(), deps.store.onlyListed()), after: privateRule(deps.mode(), onlyListed) }] : []),
    ...(sites.join(", ") !== deps.store.list().join(", ") || !switched ? [{ act: "box.browser-sites", before: deps.store.list().join(", "), after: sites.join(", ") }] : []),
  ];
  const failed = unrecorded(deps.record, ...acts);
  if (failed !== undefined) return failed;
  deps.store.set(sites, onlyListed);
  deps.log(`the sandbox browser may open ${sites.length} private site(s)`);
  await deps.changed(sites).catch((error: unknown) => deps.log(`private sites not carried to the cluster's network rules: ${error instanceof Error ? error.message : String(error)}`));
  return { status: 200, body: view(deps) };
}
