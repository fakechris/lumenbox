/**
 * Tests for opt-in single-site browser session import & revoke (INV-2731).
 *
 * Covers strict single-domain cookie filtering (stripping sibling subdomains, unrelated
 * domains, suffix spoofs, and bare TLDs), zero plaintext cookie leakage across metadata
 * store/audit/logs/HTTP responses, and end-to-end CDP import + revoke lifecycle.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cookieMatchesDomain,
  filterSiteCookies,
  normalizeSiteDomain,
  normalizeSiteOrigin,
} from "../protocol/browser-session.ts";
import { importSiteSessionCdp, revokeSiteSessionCdp } from "../boxd/browser-session-handoff.ts";
import { BrowserSessionStore, BROWSER_SESSIONS_FILE } from "./browser-session-store.ts";
import { browserSessionsRoute, createSiteSessions } from "../web/browser-sessions-routes.ts";
import type { BrowserRequest } from "../protocol/index.ts";

test("single-domain cookie filter allows exact & parent domain, strips sibling/cross-domain/spoofed cookies", () => {
  assert.equal(normalizeSiteDomain("https://App.Example.com/dashboard"), "app.example.com");
  assert.equal(normalizeSiteDomain("*.example.com"), undefined);
  assert.equal(normalizeSiteOrigin("app.example.com", "https://evil.com"), undefined);
  assert.equal(normalizeSiteOrigin("app.example.com", "https://app.example.com/a"), "https://app.example.com");

  assert.equal(cookieMatchesDomain("app.example.com", "app.example.com"), true);
  assert.equal(cookieMatchesDomain(".example.com", "app.example.com"), true);
  assert.equal(cookieMatchesDomain("admin.example.com", "app.example.com"), false);
  assert.equal(cookieMatchesDomain("example.com.evil.com", "app.example.com"), false);
  assert.equal(cookieMatchesDomain(".com", "app.example.com"), false);

  const { allowed, strippedCount } = filterSiteCookies("app.example.com", [
    { name: "sid", value: "SECRET_SID_1", domain: "app.example.com", httpOnly: true, secure: true },
    { name: "sso", value: "SECRET_SSO_2", domain: ".example.com" },
    { name: "other", value: "LEAK_OTHER", domain: "admin.example.com" },
    { name: "evil", value: "LEAK_EVIL", domain: "evil.com" },
    { name: "tld", value: "LEAK_TLD", domain: ".com" },
    { name: "", value: "EMPTY_NAME", domain: "app.example.com" },
  ]);

  assert.equal(allowed.length, 2);
  assert.deepEqual(
    allowed.map((c) => c.name),
    ["sid", "sso"]
  );
  assert.equal(strippedCount, 4);
});

test("end-to-end import and revoke via web route + boxd CDP never leaks cookie values into store, audit, logs, or response", async () => {
  const home = mkdtempSync(join(tmpdir(), "lumen-site-session-"));
  try {
    const store = new BrowserSessionStore(home);
    const cdpCookies = new Map<string, { name: string; value: string; domain: string; path: string }>();
    const clearedOrigins: string[] = [];
    const auditLog: Array<Record<string, unknown>> = [];
    const serverLogs: string[] = [];

    const mockCdp = {
      async send(method: string, params?: Record<string, unknown>) {
        if (method === "Network.setCookies") {
          for (const c of (params?.cookies as Array<{ name: string; value: string; domain: string; path: string }>) ?? []) {
            cdpCookies.set(`${c.domain}:${c.name}`, c);
          }
          return {};
        }
        if (method === "Network.getAllCookies") {
          return { cookies: [...cdpCookies.values()] };
        }
        if (method === "Network.deleteCookies") {
          const name = String(params?.name ?? "");
          const domain = String(params?.domain ?? "");
          cdpCookies.delete(`${domain}:${name}`);
          return {};
        }
        if (method === "Storage.clearDataForOrigin") {
          clearedOrigins.push(String(params?.origin ?? ""));
          return {};
        }
        return {};
      },
    };

    const SECRET = "SUPER_SECRET_SESSION_COOKIE_VALUE_999";
    const dispatch = async (_boxId: string | undefined, request: BrowserRequest) => {
      if (request.op === "import_session" && request.session) {
        const result = await importSiteSessionCdp(mockCdp, {
          domain: request.session.domain,
          origin: request.session.origin,
          cookies: request.session.cookies ?? [],
          storage: request.session.storage,
        });
        return { boxId: "box-main", result };
      }
      if (request.op === "revoke_session" && request.session) {
        const result = await revokeSiteSessionCdp(mockCdp, {
          domain: request.session.domain,
          origin: request.session.origin,
        });
        return { boxId: "box-main", result };
      }
      throw new Error(`Unexpected op ${request.op}`);
    };

    const record = (entry: Record<string, unknown>) => {
      auditLog.push(entry);
      return true;
    };

    // 1. Import session for app.example.com (with one cross-domain cookie that must be stripped)
    const imported = await browserSessionsRoute("POST /api/browser-sessions/import", {
      store,
      record: record as never,
      refusedAdmin: () => false,
      readJson: async () => ({
        domain: "app.example.com",
        cookies: [
          { name: "session_id", value: SECRET, domain: "app.example.com", httpOnly: true },
          { name: "bank", value: "BANK_SECRET", domain: "bank.example.org" },
        ],
        source: "electron-import",
      }),
      dispatch,
      log: (line) => serverLogs.push(line),
      now: () => "2026-12-04T14:00:00Z",
    });

    assert.equal(imported?.status, 200);
    assert.equal(cdpCookies.size, 1);
    assert.equal(cdpCookies.get("app.example.com:session_id")?.value, SECRET);

    // Verify ZERO secret leakage across persisted store, audit ledger, server logs, and HTTP response!
    const persistedRaw = readFileSync(join(home, BROWSER_SESSIONS_FILE), "utf8");
    const serialized = JSON.stringify({ imported, auditLog, serverLogs, persistedRaw });
    assert.equal(serialized.includes(SECRET), false, "cookie value must never appear in store/audit/logs/response");
    assert.equal(serialized.includes("BANK_SECRET"), false, "stripped cookie value must never appear anywhere");

    // 2. GET /api/browser-sessions lists the imported domain metadata
    const listed = await browserSessionsRoute("GET /api/browser-sessions", {
      store,
      record: record as never,
      refusedAdmin: () => false,
      readJson: async () => ({}),
      dispatch,
      log: () => {},
    });
    assert.equal(listed?.status, 200);
    assert.equal((listed?.body as { sessions?: unknown[] } | undefined)?.sessions?.length, 1);

    // 3. One-click revoke clears box cookies + site storage and removes metadata record
    const revoked = await browserSessionsRoute("POST /api/browser-sessions/revoke", {
      store,
      record: record as never,
      refusedAdmin: () => false,
      readJson: async () => ({ domain: "app.example.com" }),
      dispatch,
      log: (line) => serverLogs.push(line),
    });
    assert.equal(revoked?.status, 200);
    assert.equal(cdpCookies.size, 0, "all cookies for app.example.com must be deleted");
    assert.deepEqual(clearedOrigins, ["https://app.example.com"]);
    assert.equal(store.list().length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("import and revoke reach only the box the request names, and are recorded under it; a named box that is not connected is refused (INV-2757)", async () => {
  const home = mkdtempSync(join(tmpdir(), "browser-session-boxes-"));
  try {
    const sent: { box: string; op: string }[] = [];
    const fake = (box: string) => ({ browser: async (req: BrowserRequest) => { sent.push({ box, op: req.op }); return { ok: true, op: req.op } as never; } });
    const clients = new Map([["box-main", fake("box-main")], ["box-ann", fake("box-ann")]]);
    const { store, dispatch } = createSiteSessions(home, () => "box-main", { boxClientById: id => clients.get(id) });
    const call = (route: string, body: Record<string, unknown>) =>
      browserSessionsRoute(route, { store, dispatch, record: () => true as never, refusedAdmin: () => false, readJson: async () => body, log: () => {} });
    const cookies = [{ name: "sid", value: "v", domain: "app.example.com" }];

    assert.equal((await call("POST /api/browser-sessions/import", { boxId: "box-ann", domain: "app.example.com", cookies }))?.status, 200);
    assert.deepEqual(sent, [{ box: "box-ann", op: "import_session" }], "the cookies went to the named box, not the default one");
    assert.deepEqual(store.list().map(s => s.boxId), ["box-ann"], "and the record names the box that holds them");

    assert.equal((await call("POST /api/browser-sessions/import", { domain: "app.example.com", cookies }))?.status, 200);
    assert.deepEqual(sent.at(-1), { box: "box-main", op: "import_session" }, "no box named: the installation's own");

    assert.equal((await call("POST /api/browser-sessions/revoke", { boxId: "box-ann", domain: "app.example.com" }))?.status, 200);
    assert.deepEqual(sent.at(-1), { box: "box-ann", op: "revoke_session" });
    assert.deepEqual(store.list().map(s => s.boxId), ["box-main"], "only the named box's record goes");

    clients.delete("box-ann");
    const before = sent.length;
    const refused = await call("POST /api/browser-sessions/import", { boxId: "box-ann", domain: "app.example.com", cookies });
    assert.equal(refused?.status, 503);
    assert.equal((refused?.body as { code?: string } | undefined)?.code, "box-not-running");
    assert.equal(sent.length, before, "nothing is sent to the default box in its place");
    assert.deepEqual(store.list().map(s => s.boxId), ["box-main"], "and nothing is recorded for the box that is not there");
    assert.equal((await call("POST /api/browser-sessions/revoke", { boxId: "box-ann", domain: "app.example.com" }))?.status, 503);
    assert.equal(sent.length, before);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
