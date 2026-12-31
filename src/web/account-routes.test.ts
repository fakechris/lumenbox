import { enableTestInvites } from "../testing/invite-fixture.ts";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { accountView, type AccountSessionDeps } from "./account-routes.ts";
import { parseCookies } from "./auth.ts";
import {
  clearSessionCookie,
  clearUiCookie,
  makeAccountsCookie,
  makeSession,
  readAccountSessions,
  SESSION_ACCOUNTS_COOKIE,
  SESSION_COOKIE,
} from "./session.ts";
import { startWebServer } from "./server.ts";

useTempDirCleanup();

class CookieJar {
  readonly map = new Map<string, string>();

  absorb(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const parts = line.split(";").map(p => p.trim());
      const [pair, ...attrs] = parts;
      if (!pair) continue;
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const expired = attrs.some(a => /^max-age=0$/i.test(a));
      if (expired || value === "") this.map.delete(name);
      else this.map.set(name, value);
    }
  }

  header(): string {
    return [...this.map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

test("multi-account cookie helpers round-trip signed sessions and drop tampered entries", () => {
  const key = "test-signing-key";
  const a = makeSession("web:alice", key, 0, 1_700_000_000);
  const b = makeSession("feishu:ou_bob", key, 2, 1_700_000_100);
  const header = makeAccountsCookie([a, b], true);
  assert.match(header, new RegExp(`^${SESSION_ACCOUNTS_COOKIE}=`));
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Lax/);
  assert.match(header, /Secure;/);

  const rawValue = parseCookies(header.split(";")[0]!).get(SESSION_ACCOUNTS_COOKIE);
  const parsed = readAccountSessions(`${rawValue}\ntampered.bad`, key);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.session.identity, "web:alice");
  assert.equal(parsed[1]!.session.identity, "feishu:ou_bob");
  assert.equal(parsed[1]!.session.epoch, 2);

  assert.match(makeAccountsCookie([]), /Max-Age=0/);
  assert.match(clearSessionCookie(), new RegExp(`^${SESSION_COOKIE}=;.*Max-Age=0`));
  assert.match(clearUiCookie(), /^agentbox_ui=;.*Max-Age=0/);
});

test("enterprise logout, switch to another person, and multi-account identity switching", async t => {
  const home = tempDir("agentbox-multi-acct-");
  enableTestInvites(home);
  const previousHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined;
  t.after(() => {
    stop?.();
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });

  writeFileSync(
    join(home, "principals.json"),
    JSON.stringify({
      principals: [
        { id: "p-alice", name: "Alice", role: "driver", identities: [] },
        { id: "p-bob", name: "Bob", role: "viewer", identities: [] },
      ],
      installation: { mode: "organisation" },
    }),
  );

  const token = "operator-secret-token";
  let base = "";
  stop = await startWebServer({
    port: 0,
    host: "127.0.0.1",
    token,
    useBox: false,
    onLog: () => {},
    onReady: url => { base = url; },
  });

  const adminHeaders = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const inviteFor = async (principalId: string): Promise<string> => {
    const r = await fetch(`${base}/api/channels/invite`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ principalId }),
    });
    assert.equal(r.status, 200);
    return ((await r.json()) as { code: string }).code;
  };

  const jar = new CookieJar();

  // 1. Sign in as Alice via invite code
  const codeAlice = await inviteFor("p-alice");
  const loginAlice = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: codeAlice }),
  });
  assert.equal(loginAlice.status, 200);
  jar.absorb(loginAlice);
  assert.ok(jar.map.has(SESSION_COOKIE));
  assert.equal(jar.map.has(SESSION_ACCOUNTS_COOKIE), false, "single-account login sets only agentbox_who");

  const meAlice = (await (await fetch(`${base}/api/me`, { headers: { cookie: jar.header() } })).json()) as {
    principalId: string;
    name: string;
    role: string;
    accounts: { principalId: string; name: string; active: boolean }[];
  };
  assert.equal(meAlice.principalId, "p-alice");
  assert.equal(meAlice.name, "Alice");
  assert.equal(meAlice.role, "driver");
  assert.equal(meAlice.accounts.length, 1);
  assert.equal(meAlice.accounts[0]!.active, true);

  // 2. Sign in as Bob in the same browser — Alice's session stays preserved
  const codeBob = await inviteFor("p-bob");
  const loginBob = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header() },
    body: JSON.stringify({ code: codeBob }),
  });
  assert.equal(loginBob.status, 200);
  jar.absorb(loginBob);

  const meBob = (await (await fetch(`${base}/api/me`, { headers: { cookie: jar.header() } })).json()) as {
    principalId: string;
    name: string;
    role: string;
    accounts: { principalId: string; name: string; active: boolean }[];
  };
  assert.equal(meBob.principalId, "p-bob");
  assert.equal(meBob.name, "Bob");
  assert.equal(meBob.role, "viewer");
  assert.equal(meBob.accounts.length, 2);
  assert.equal(meBob.accounts.find(a => a.principalId === "p-bob")?.active, true);
  assert.equal(meBob.accounts.find(a => a.principalId === "p-alice")?.active, false);

  // 3. Switch identity back to Alice without re-entering a code
  const switched = await fetch(`${base}/api/accounts/switch`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header() },
    body: JSON.stringify({ principalId: "p-alice" }),
  });
  assert.equal(switched.status, 200);
  jar.absorb(switched);

  const meBack = (await (await fetch(`${base}/api/me`, { headers: { cookie: jar.header() } })).json()) as {
    principalId: string;
    name: string;
    role: string;
  };
  assert.equal(meBack.principalId, "p-alice");
  assert.equal(meBack.role, "driver");

  // 4. Cannot switch to an unsigned principal
  const forged = await fetch(`${base}/api/accounts/switch`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header() },
    body: JSON.stringify({ principalId: "nobody-here" }),
  });
  assert.equal(forged.status, 401);

  // 5. Log out current account (Alice): active session is cleared, Bob remains saved on /login
  const loggedOut = await fetch(`${base}/api/logout`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header() },
    body: JSON.stringify({ scope: "current" }),
  });
  assert.equal(loggedOut.status, 200);
  const outBody = (await loggedOut.json()) as {
    ok: boolean;
    signedOut: boolean;
    redirect: string;
    remaining: { principalId: string }[];
  };
  assert.equal(outBody.signedOut, true);
  assert.equal(outBody.redirect, "/login");
  assert.deepEqual(outBody.remaining.map(a => a.principalId), ["p-bob"]);
  jar.absorb(loggedOut);

  // Protected API now refuses until the user switches into Bob or signs in again
  const denied = await fetch(`${base}/api/me`, { headers: { cookie: jar.header() } });
  assert.equal(denied.status, 401);

  // /api/accounts still shows Bob for quick re-entry on /login
  const listed = (await (await fetch(`${base}/api/accounts`, { headers: { cookie: jar.header() } })).json()) as {
    activePrincipalId: string | null;
    accounts: { principalId: string; active: boolean }[];
  };
  assert.equal(listed.activePrincipalId, null);
  assert.deepEqual(listed.accounts.map(a => a.principalId), ["p-bob"]);

  // Switch into Bob directly from the signed-out /login state
  const enterBob = await fetch(`${base}/api/accounts/switch`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header() },
    body: JSON.stringify({ principalId: "p-bob" }),
  });
  assert.equal(enterBob.status, 200);
  jar.absorb(enterBob);
  const meBobAgain = (await (await fetch(`${base}/api/me`, { headers: { cookie: jar.header() } })).json()) as {
    principalId: string;
  };
  assert.equal(meBobAgain.principalId, "p-bob");

  // 6. Admin revocation invalidates Bob's saved session immediately
  const revoke = await fetch(`${base}/api/principals/logout`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ principalId: "p-bob" }),
  });
  assert.equal(revoke.status, 200);
  const afterRevoke = (await (await fetch(`${base}/api/accounts`, { headers: { cookie: jar.header() } })).json()) as {
    accounts: { principalId: string }[];
  };
  assert.deepEqual(afterRevoke.accounts, []);
  const switchRevoked = await fetch(`${base}/api/accounts/switch`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header() },
    body: JSON.stringify({ principalId: "p-bob" }),
  });
  assert.equal(switchRevoked.status, 401);

  // 7. Log out all accounts clears all cookies
  const outAll = await fetch(`${base}/api/logout`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header() },
    body: JSON.stringify({ scope: "all" }),
  });
  assert.equal(outAll.status, 200);
  jar.absorb(outAll);
  assert.equal(jar.map.has(SESSION_COOKIE), false);
  assert.equal(jar.map.has(SESSION_ACCOUNTS_COOKIE), false);

  // 8. Rendered /login and / pages contain the new controls with zero unrendered i18n tokens
  for (const lang of ["zh", "en"]) {
    const loginHtml = await (await fetch(`${base}/login?lang=${lang}`)).text();
    assert.match(loginHtml, /id="saved"/);
    assert.doesNotMatch(loginHtml, /\{\{ui\./);
    const appHtml = await (await fetch(`${base}/?lang=${lang}`, { headers: { authorization: `Bearer ${token}` } })).text();
    assert.match(appHtml, /id="acct-btn"/);
    assert.doesNotMatch(appHtml, /\{\{ui\./);
  }
});

test("a personal installation opened with its own credential has nothing to sign out of; an organisation, a signed-in browser and a gateway do", () => {
  const deps = (mode: "single-machine" | "organisation") => ({
    principals: { isKnown: () => true, resolve: () => ({ id: "p", name: "P", role: "admin", identities: ["web:p"] }), installation: () => ({ mode, ownerId: "p" }) },
    epochs: { of: () => 0 }, sessionSecret: "k", secureCookies: false, roleLabel: () => "owner",
  }) as unknown as AccountSessionDeps;
  const signedIn = `${SESSION_COOKIE}=${encodeURIComponent(makeSession("web:p", "k"))}`;
  assert.deepEqual(accountView(undefined, deps("single-machine"), false), { authMode: "session", accounts: [], signOut: false });
  assert.equal(accountView(signedIn, deps("single-machine"), false).signOut, true);
  assert.equal(accountView(undefined, deps("organisation"), false).signOut, true);
  assert.deepEqual(accountView(signedIn, deps("single-machine"), true), { authMode: "gateway", accounts: [], signOut: true });
});
