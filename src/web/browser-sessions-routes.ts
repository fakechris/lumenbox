/**
 * Admin-only endpoints for opt-in single-site browser session import & revoke (INV-2731):
 *   - `GET  /api/browser-sessions`         lists imported site metadata (never secret values)
 *   - `POST /api/browser-sessions/import`  imports cookies/storage strictly filtered to one domain
 *   - `POST /api/browser-sessions/revoke`  clears cookies/storage for that domain in the box
 */

import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { BrowserSessionStore } from "../host/browser-session-store.ts";
import {
  filterSiteCookies,
  filterSiteStorage,
  normalizeSiteDomain,
  normalizeSiteOrigin,
} from "../protocol/browser-session.ts";
import type { BrowserRequest, BrowserResponse } from "../protocol/index.ts";
import { unrecorded } from "./admin-act.ts";

export function createSiteSessions(
  home: string,
  defaultBoxId: () => string,
  client: () => { browser(req: BrowserRequest): Promise<BrowserResponse> } | undefined
): Pick<BrowserSessionsDeps, "store" | "dispatch"> {
  const store = new BrowserSessionStore(home);
  return {
    store,
    dispatch: async (boxId, request) => {
      const box = client();
      if (!box) throw new Error("No box is currently connected.");
      return { boxId: boxId ?? defaultBoxId(), result: await box.browser(request) };
    },
  };
}

export interface BrowserSessionsDeps {
  store: BrowserSessionStore;
  record: WriteAdminAct;
  refusedAdmin: () => boolean;
  readJson: () => Promise<Record<string, unknown>>;
  dispatch: (boxId: string | undefined, request: BrowserRequest) => Promise<{ boxId: string; result: BrowserResponse }>;
  log: (line: string) => void;
  now?: () => string;
}

type Reply = { status: number; body: unknown };

export async function browserSessionsRoute(
  route: string,
  deps: BrowserSessionsDeps
): Promise<Reply | undefined> {
  if (
    route !== "GET /api/browser-sessions" &&
    route !== "POST /api/browser-sessions/import" &&
    route !== "POST /api/browser-sessions/revoke"
  ) {
    return undefined;
  }
  if (deps.refusedAdmin()) return { status: 0, body: null };

  if (route === "GET /api/browser-sessions") {
    return { status: 200, body: { sessions: deps.store.list() } };
  }

  const body = await deps.readJson();
  const domain = normalizeSiteDomain(body.domain);
  if (domain === undefined) {
    return { status: 400, body: { error: "Invalid site domain. Provide a single hostname such as app.example.com." } };
  }
  const origin = normalizeSiteOrigin(domain, body.origin);
  if (origin === undefined) {
    return { status: 400, body: { error: `Origin must be http(s) and match domain ${domain}.` } };
  }
  const boxId = typeof body.boxId === "string" && body.boxId.trim() !== "" ? body.boxId.trim() : undefined;
  const display = typeof body.display === "number" && Number.isInteger(body.display) && body.display >= 1 ? body.display : 1;

  if (route === "POST /api/browser-sessions/import") {
    const rawCookies = Array.isArray(body.cookies) ? body.cookies : [];
    const { allowed, strippedCount } = filterSiteCookies(domain, rawCookies);
    const storage = filterSiteStorage(body.storage);
    const storageKeys = Object.keys(storage).length;
    if (allowed.length === 0 && storageKeys === 0) {
      return {
        status: 400,
        body: { error: `No valid cookies or storage entries matched domain ${domain}.` },
      };
    }
    const source = typeof body.source === "string" && body.source.trim() !== "" ? body.source.trim().slice(0, 64) : "desktop-ui";

    // Audit records NEVER include cookie or storage values — only domain, counts, and source.
    const failed = unrecorded(deps.record, {
      act: "box.browser-session.import",
      after: `${domain} (box=${boxId ?? "default"}, display=${display}, cookies=${allowed.length}, stripped=${strippedCount}, storageKeys=${storageKeys}, source=${source})`,
    });
    if (failed !== undefined) return failed;

    const { boxId: resolvedBoxId, result } = await deps.dispatch(boxId, {
      op: "import_session",
      display,
      session: { domain, origin, cookies: allowed, storage },
    });
    const session = deps.store.upsert({
      boxId: resolvedBoxId,
      display,
      domain,
      origin,
      source,
      cookieCount: allowed.length,
      storageKeys,
      importedAt: (deps.now ?? (() => new Date().toISOString()))(),
    });
    deps.log(`imported ${allowed.length} cookie(s) for ${domain} into box ${resolvedBoxId} display ${display} (${strippedCount} stripped)`);
    return {
      status: 200,
      body: { session, importedCount: allowed.length, strippedCount, note: result.note },
    };
  }

  // POST /api/browser-sessions/revoke
  const failed = unrecorded(deps.record, {
    act: "box.browser-session.revoke",
    after: `${domain} (box=${boxId ?? "default"}, display=${display})`,
  });
  if (failed !== undefined) return failed;

  const { boxId: resolvedBoxId, result } = await deps.dispatch(boxId, {
    op: "revoke_session",
    display,
    session: { domain, origin },
  });
  const removed = deps.store.remove(resolvedBoxId, display, domain);
  deps.log(`revoked browser session for ${domain} on box ${resolvedBoxId} display ${display}`);
  return {
    status: 200,
    body: { revoked: true, removed, domain, boxId: resolvedBoxId, display, note: result.note },
  };
}
