/**
 * Single-site browser session handoff types & domain scoping (INV-2731).
 *
 * Enforces the INV-2087 security boundary: never mount or drive a user's personal Chrome
 * profile. Only cookies explicitly scoped to one operator-selected domain may travel, and
 * cookie values are never stored in metadata, logs, audit records, or transcripts.
 */

import { isLoopbackHost } from "../egress/loopback.ts";

export const MAX_SESSION_COOKIES = 200;
export const MAX_SESSION_STORAGE_KEYS = 100;

export interface SiteSessionCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
}

export interface SiteSessionPayload {
  domain: string;
  origin?: string;
  cookies?: SiteSessionCookie[];
  storage?: Record<string, string>;
}

export interface SiteSessionRecord {
  id: string;
  boxId: string;
  display: number;
  domain: string;
  origin: string;
  source: string;
  cookieCount: number;
  storageKeys: number;
  importedAt: string;
}

const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Normalizes a user-supplied domain or URL to a lowercase FQDN; returns undefined if invalid. */
export function normalizeSiteDomain(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let candidate = raw.trim().toLowerCase();
  if (candidate === "") return undefined;
  if (candidate.includes("://")) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
      candidate = parsed.hostname.toLowerCase();
    } catch {
      return undefined;
    }
  } else {
    candidate = candidate.replace(/^\.+/, "").split("/")[0]!.split(":")[0]!;
  }
  if (isLoopbackHost(candidate)) return candidate;
  if (!HOSTNAME_RE.test(candidate)) return undefined;
  return candidate;
}

/** Validates an optional origin against the normalized target domain. */
export function normalizeSiteOrigin(domain: string, rawOrigin?: unknown): string | undefined {
  if (rawOrigin === undefined || rawOrigin === null || rawOrigin === "") {
    return isLoopbackHost(domain) ? `http://${domain}` : `https://${domain}`;
  }
  if (typeof rawOrigin !== "string") return undefined;
  try {
    const parsed = new URL(rawOrigin.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.hostname.toLowerCase() !== domain) return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

/**
 * Strict single-domain cookie scope check:
 * - Missing cookie domain binds to `targetDomain`.
 * - Exact host match is allowed.
 * - Parent domain cookie (e.g. `.example.com` for `app.example.com`) is allowed only when
 *   the parent is a multi-label domain (never a bare TLD like `.com`).
 * - Sibling subdomains (`admin.example.com`), suffix spoofs (`example.com.evil.com`), and
 *   unrelated domains are strictly rejected.
 */
export function cookieMatchesDomain(cookieDomain: string | undefined, targetDomain: string): boolean {
  if (cookieDomain === undefined || cookieDomain.trim() === "") return true;
  const clean = cookieDomain.trim().toLowerCase().replace(/^\.+/, "");
  if (clean === "") return false;
  if (clean === targetDomain) return true;
  if (isLoopbackHost(targetDomain)) return false;
  if (!clean.includes(".")) return false;
  return targetDomain.endsWith(`.${clean}`);
}

export function filterSiteCookies(
  targetDomain: string,
  rawCookies: readonly unknown[]
): { allowed: SiteSessionCookie[]; strippedCount: number } {
  const allowed: SiteSessionCookie[] = [];
  let strippedCount = 0;

  for (const item of rawCookies) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      strippedCount += 1;
      continue;
    }
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    const value = typeof obj.value === "string" ? obj.value : "";
    const rawDomain = typeof obj.domain === "string" ? obj.domain.trim() : undefined;
    if (name === "" || !cookieMatchesDomain(rawDomain, targetDomain)) {
      strippedCount += 1;
      continue;
    }
    if (allowed.length >= MAX_SESSION_COOKIES) {
      strippedCount += 1;
      continue;
    }
    const sameSite =
      obj.sameSite === "Strict" || obj.sameSite === "Lax" || obj.sameSite === "None"
        ? obj.sameSite
        : undefined;
    allowed.push({
      name,
      value,
      domain: rawDomain && rawDomain !== "" ? rawDomain.toLowerCase() : targetDomain,
      path: typeof obj.path === "string" && obj.path.startsWith("/") ? obj.path : "/",
      ...(typeof obj.expires === "number" && Number.isFinite(obj.expires) ? { expires: obj.expires } : {}),
      ...(typeof obj.httpOnly === "boolean" ? { httpOnly: obj.httpOnly } : {}),
      ...(typeof obj.secure === "boolean" ? { secure: obj.secure } : {}),
      ...(sameSite !== undefined ? { sameSite } : {}),
    });
  }

  return { allowed, strippedCount };
}

export function filterSiteStorage(raw: unknown): Record<string, string> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_SESSION_STORAGE_KEYS) break;
    if (typeof v === "string" && k.length > 0 && k.length <= 256) {
      out[k] = v;
      count += 1;
    }
  }
  return out;
}
