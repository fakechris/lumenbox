/**
 * Box-side CDP handlers for single-site browser session import and revoke (INV-2731).
 *
 * Re-validates the single-domain filter as defense-in-depth inside the box, injects only
 * scoped cookies/storage through CDP, and never echoes secret values in responses or logs.
 */

import {
  cookieMatchesDomain,
  filterSiteCookies,
  filterSiteStorage,
  normalizeSiteDomain,
  normalizeSiteOrigin,
} from "../protocol/browser-session.ts";
import { CdpError } from "./cdp.ts";

export interface SessionCdp {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

import type { SiteSessionPayload } from "../protocol/browser-session.ts";

export interface SiteSessionResult {
  url: string;
  title: string;
  snapshot: string;
  outcome: "ok";
  note: string;
}

export async function importSiteSessionCdp(
  cdp: SessionCdp,
  opts: {
    domain: string;
    origin?: string;
    cookies: readonly unknown[];
    storage?: Record<string, string>;
  }
): Promise<SiteSessionResult> {
  const domain = normalizeSiteDomain(opts.domain);
  if (domain === undefined) throw new CdpError("Invalid site domain for session import.");
  const origin = normalizeSiteOrigin(domain, opts.origin);
  if (origin === undefined) throw new CdpError("Invalid origin for session import.");

  const { allowed, strippedCount } = filterSiteCookies(domain, opts.cookies);
  if (allowed.length > 0) {
    await cdp.send("Network.enable").catch(() => {});
    await cdp.send("Network.setCookies", {
      cookies: allowed.map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain ?? domain,
        path: c.path ?? "/",
        url: origin,
        ...(c.expires !== undefined ? { expires: c.expires } : {}),
        ...(c.httpOnly !== undefined ? { httpOnly: c.httpOnly } : {}),
        ...(c.secure !== undefined ? { secure: c.secure } : {}),
        ...(c.sameSite !== undefined ? { sameSite: c.sameSite } : {}),
      })),
    });
  }

  const storage = filterSiteStorage(opts.storage);
  const storageKeys = Object.keys(storage);
  if (storageKeys.length > 0) {
    // Only write localStorage when the active document matches the authorized origin.
    await cdp
      .send("Runtime.evaluate", {
        expression: `(() => { if (location.origin !== ${JSON.stringify(origin)}) return 0; const d = ${JSON.stringify(storage)}; for (const [k, v] of Object.entries(d)) localStorage.setItem(k, v); return Object.keys(d).length; })()`,
        returnByValue: true,
      })
      .catch(() => {});
  }

  const strippedNote = strippedCount > 0 ? ` (${strippedCount} cross-domain/invalid cookie(s) stripped)` : "";
  return {
    url: origin,
    title: "",
    snapshot: "",
    outcome: "ok",
    note: `Imported ${allowed.length} cookie(s) for ${domain}${strippedNote}.`,
  };
}

export async function revokeSiteSessionCdp(
  cdp: SessionCdp,
  opts: { domain: string; origin?: string }
): Promise<SiteSessionResult> {
  const domain = normalizeSiteDomain(opts.domain);
  if (domain === undefined) throw new CdpError("Invalid site domain for session revoke.");
  const origin = normalizeSiteOrigin(domain, opts.origin);
  if (origin === undefined) throw new CdpError("Invalid origin for session revoke.");

  await cdp.send("Network.enable").catch(() => {});
  const all = (await cdp.send("Network.getAllCookies").catch(() => ({ cookies: [] }))) as {
    cookies?: Array<{ name: string; domain?: string; path?: string }>;
  };

  let removed = 0;
  for (const cookie of all.cookies ?? []) {
    if (!cookieMatchesDomain(cookie.domain, domain)) continue;
    await cdp
      .send("Network.deleteCookies", {
        name: cookie.name,
        ...(cookie.domain !== undefined ? { domain: cookie.domain } : { url: origin }),
        ...(cookie.path !== undefined ? { path: cookie.path } : {}),
      })
      .catch(() => {});
    removed += 1;
  }

  await cdp
    .send("Storage.clearDataForOrigin", {
      origin,
      storageTypes: "cookies,local_storage,session_storage,indexeddb,cache_storage",
    })
    .catch(() => {});

  return {
    url: origin,
    title: "",
    snapshot: "",
    outcome: "ok",
    note: `Revoked ${removed} cookie(s) and cleared site storage for ${domain}.`,
  };
}

export async function handleSiteSessionOp(
  op: "import_session" | "revoke_session",
  cdp: SessionCdp,
  payload?: SiteSessionPayload
): Promise<SiteSessionResult> {
  if (op === "import_session") {
    return importSiteSessionCdp(cdp, {
      domain: String(payload?.domain ?? ""),
      ...(payload?.origin !== undefined ? { origin: payload.origin } : {}),
      cookies: payload?.cookies ?? [],
      ...(payload?.storage !== undefined ? { storage: payload.storage } : {}),
    });
  }
  return revokeSiteSessionCdp(cdp, {
    domain: String(payload?.domain ?? ""),
    ...(payload?.origin !== undefined ? { origin: payload.origin } : {}),
  });
}
