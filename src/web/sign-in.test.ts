import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pilotRoute } from "./pilot-policy.ts";
import { Activations } from "../host/activations.ts";
import { ADDRESS_BACKOFF, type SignInRecord } from "./sign-in-limits.ts";
import { pilotNetwork } from "./organisation-pilot.ts";
import { startWebServer } from "./server.ts";
import { SESSION_COOKIE } from "./session.ts";
import { invitationLink, loginPageWithDoors, signInAgainWays, SIGN_IN_DOORS_MARKER, webSignInDoors } from "./sign-in.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const orgs = createRequire(import.meta.url)("../../electron/organisations.cjs") as {
  parseOrganisationAddress(input: string): { origin: string; code?: string };
  readOrganisation(origin: string, token: string): Promise<{ identity: string; name: string; role: string }>;
  sessionTokenIn(cookies: { name: string; value: string }[]): string | undefined;
};
const { allowedRequest } = createRequire(import.meta.url)("../../electron/installations.cjs") as {
  allowedRequest(url: string, origin: string): boolean;
};

test("a door is offered only for a Feishu or DingTalk channel with its app set on an installation with a public address; an invite link needs that address too (INV-1701, INV-729)", () => {
  const records = [
    { id: "feishu", name: "Feishu", type: "feishu" },
    { id: "feishu-b", name: "", type: "feishu" },
    { id: "ding", name: "DingTalk", type: "dingtalk" },
    { id: "telegram", name: "Telegram", type: "telegram" },
  ];
  const set = (record: { id: string }) => record.id !== "feishu-b";
  assert.deepEqual(webSignInDoors(records, set, "https://org.example"), [{ id: "feishu", name: "Feishu", type: "feishu" }, { id: "ding", name: "DingTalk", type: "dingtalk" }]);
  assert.deepEqual(webSignInDoors(records, () => true, "https://org.example").map(door => door.name), ["Feishu", "feishu-b", "DingTalk"], "no name: the id; no web sign-in for Telegram");
  assert.deepEqual(webSignInDoors(records, () => true, undefined), [], "the vendor has nowhere to send the person back to");
  const page = `<p>${SIGN_IN_DOORS_MARKER}</p>`;
  assert.equal(loginPageWithDoors(page, [], "en"), "<p></p>");
  const doors = loginPageWithDoors(page, [{ id: "a&b", name: "<Acme>", type: "feishu" }], "en");
  assert.match(doors, /href="\/auth\/a%26b"/);
  assert.match(doors, /Sign in with &lt;Acme&gt;/);
  assert.match(loginPageWithDoors(page, [{ id: "feishu", name: "飞书", type: "feishu" }], "zh"), /用飞书登录/);
  // Signing in again: the channel this session came through, else the ones the person is linked to, else the sign-in page.
  const both = [{ id: "ding", name: "dingtalk", type: "dingtalk" as const }, { id: "lark", name: "Acme", type: "feishu" as const }];
  assert.deepEqual(signInAgainWays(both, ["ding", "lark"], "/?connect=phone", "zh"), [{ href: "/auth/ding?next=%2F%3Fconnect%3Dphone", channel: "钉钉" }]);
  assert.deepEqual(signInAgainWays(both, ["web", "lark"], "/", "en"), [{ href: "/auth/lark?next=%2F", channel: "Acme" }]);
  assert.deepEqual(signInAgainWays(both, ["web"], "/?connect=phone", "en"), [{ href: "/login?next=%2F%3Fconnect%3Dphone" }]);
  assert.deepEqual(invitationLink("https://org.example/", "4F7KQZ"), { link: "https://org.example/login?code=4F7KQZ" });
  assert.deepEqual(invitationLink(undefined, "4F7KQZ"), { linkUnavailable: "public-url-unset" });
  assert.deepEqual(invitationLink(" ", "4F7KQZ"), { linkUnavailable: "public-url-unset" });
});

test("Feishu web and device sign-in queue verified employees, not contacts; rostered users and invite links still work (INV-1701)", async t => {
  const home = tempDir("inv1701-sign-in-");
  const previousHome = process.env.AGENTBOX_HOME, previousUrl = process.env.AGENTBOX_PUBLIC_URL;
  const publicUrl = "https://org.example";
  process.env.AGENTBOX_HOME = home; process.env.AGENTBOX_PUBLIC_URL = publicUrl;
  let stop: (() => void) | undefined;
  t.after(() => {
    stop?.();
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previousHome;
    if (previousUrl === undefined) delete process.env.AGENTBOX_PUBLIC_URL; else process.env.AGENTBOX_PUBLIC_URL = previousUrl;
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(join(home, "channels.json"), JSON.stringify({ channels: [{ id: "fixture", name: "Fixture", type: "feishu", incarnation: 1, boxId: "default", createdAt: new Date().toISOString() }] }));
  writeFileSync(join(home, "config.json"), JSON.stringify({ env: { FIXTURE_APP_ID: "app", FIXTURE_APP_SECRET: "secret" } }));
  const secondAdmin = { id: "p-bao", name: "Bao", role: "admin", identities: ["fixture:ou_bao"] };
  writeFileSync(join(home, "principals.json"), JSON.stringify({
    principals: [{ id: "p-ana", name: "Ana", role: "admin", identities: ["fixture:ou_ana"] }, secondAdmin],
    installation: { mode: "organisation" },
  }));
  // The vendor, faked: the authorization code is the open_id it vouches for.
  const loginFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get("authorization");
    if (url.pathname.endsWith("oauth/token")) return Response.json({ access_token: JSON.parse(String(init!.body)).code });
    if (url.pathname.endsWith("/user_info")) return Response.json({ code: 0, data: { open_id: auth!.slice(7), name: auth!.slice(7) } });
    if (url.pathname.endsWith("/tenant_access_token/internal")) {
      assert.deepEqual(JSON.parse(String(init?.body)), { app_id: "app", app_secret: "secret" });
      return Response.json({ code: 0, tenant_access_token: "feishu-tenant" });
    }
    assert.match(url.pathname, /^\/open-apis\/contact\/v3\/users\/ou_/);
    assert.equal(url.searchParams.get("user_id_type"), "open_id");
    assert.equal(auth, "Bearer feishu-tenant");
    const subject = url.pathname.split("/").at(-1);
    if (subject === "ou_other_tenant") return Response.json({ code: 41050 }, { status: 400 });
    return Response.json({ code: 0, data: { user: {
      open_id: subject === "ou_mismatch" ? "ou_employee" : subject,
      ...(subject === "ou_contact" ? {} : { department_ids: ["0"] }),
      status: { is_resigned: subject === "ou_departed" },
    } } });
  }) as typeof fetch;
  let base = "";
  stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "fixture", useBox: false, loginFetch, onLog: () => {}, onReady: url => { base = url; } });

  const login = await (await fetch(`${base}/login?lang=en`)).text();
  const door = /<a class="door"[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/.exec(login);
  assert.ok(door, "the sign-in page has a door button");
  assert.equal(door[1], "/auth/fixture");
  assert.equal(door[2], "Sign in with Fixture");
  assert.doesNotMatch(login, /id="code"|invite code|api\/login/i);
  const postPolicy = (enabled: boolean, cookie?: string) => fetch(base + "/api/people/invite-policy", {
    method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : { authorization: "Bearer fixture" }) },
    body: JSON.stringify({ enabled }),
  });
  const redeem = (code: string) => fetch(base + "/api/login", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name: "Member" }),
  });
  assert.equal((await redeem("INVALID")).status, 403);

  const signIn = async (openId: string, path = door[1]) => {
    const begin = await fetch(base + path, { redirect: "manual" });
    assert.equal(begin.status, 302);
    const vendor = new URL(begin.headers.get("location")!);
    assert.equal(allowedRequest(vendor.href, base), false, "the desktop organisation view blocks the Feishu redirect");
    const state = vendor.searchParams.get("state")!;
    // The window that started the sign-in is the one the vendor sends back, with the cookie the entry gave it.
    return fetch(`${base}/auth/fixture/callback?state=${state}&code=${openId}`, { redirect: "manual", headers: { cookie: begin.headers.getSetCookie()[0]!.split(";")[0]! } });
  };
  const known = await signIn("ou_ana");
  assert.equal(known.status, 302);
  const cookies = known.headers.getSetCookie().map(line => { const [pair] = line.split(";"); const at = pair!.indexOf("="); return { name: pair!.slice(0, at), value: pair!.slice(at + 1) }; });
  const token = orgs.sessionTokenIn(cookies);
  assert.ok(token, "the door's sign-in sets the session cookie the app's join window waits for");
  assert.deepEqual(await orgs.readOrganisation(base, token), { identity: "fixture:ou_ana", principalId: "p-ana", name: "Ana", role: "admin" }, "and /api/me says who, and as what");

  const html = { accept: "text/html", "accept-language": "en" };
  const memberLogin = async (path: string, cookie = "") => {
    const response = await fetch(base + path, { headers: { ...html, cookie } });
    assert.equal(response.status, 200);
    assert.equal(new URL(response.url).pathname, "/login");
    const page = await response.text();
    assert.match(page, /data-sign-in-door="fixture"/);
    assert.doesNotMatch(page, /id="code"|api\/login/);
    assert.doesNotMatch(page, /op-unlock|ui-token|kubectl|operator-session|href="\/bootstrap"/);
    return page;
  };
  await memberLogin("/");
  assert.match(await memberLogin("/?lang=zh"), /登录 LumenBox/);
  assert.match(await memberLogin("/?view=settings", `${SESSION_COOKIE}=stale`), /data-next="\/\?view=settings"/);
  assert.doesNotMatch(await memberLogin("/?token=discard-me"), /discard-me/);
  const operator = await fetch(base + "/operator", { headers: html });
  assert.equal(operator.status, 401);
  assert.match(await operator.text(), /id="op-unlock" data-next="\/"/);
  const preview = "/?view=settings&pane=mine&skillDraft=weekly-notes&source=personal&digest=abc&lang=en";
  const previewLogin = await memberLogin(preview);
  assert.equal(/data-next="([^"]+)"/.exec(previewLogin)?.[1]?.replaceAll("&amp;", "&"), preview);
  const previewDoor = /<a class="door"[^>]*href="([^"]+)"/.exec(previewLogin)?.[1];
  assert.ok(previewDoor);
  const returned = await signIn("ou_ana", previewDoor);
  assert.equal(returned.headers.get("location"), preview);
  const unsafeLogin = await (await fetch(base + "/login?next=%2F%2Fother.example")).text();
  assert.match(unsafeLogin, /href="\/auth\/fixture"/);
  const desktopRecovery = await fetch(base + "/", {
    headers: { ...html, cookie: `${SESSION_COOKIE}=stale`, "user-agent": "Electron/38.0.0 LumenBoxOrgView/1" },
  });
  assert.equal(desktopRecovery.status, 401);
  const desktopPage = await desktopRecovery.text();
  assert.match(desktopPage, /Your session expired[\s\S]*Settings → Organisations[\s\S]*rejoin using its address or a fresh invite link/);
  assert.doesNotMatch(desktopPage, /href="\/login"|\?token=/);
  const expiredTarget = "/auth/fixture/callback?state=stale&code=stale";
  const expired = await fetch(base + expiredTarget, { headers: html });
  assert.equal(expired.status, 400);
  assert.match(await expired.text(), /Your sign-in QR code expired[\s\S]*href="\/login"/);
  const expiredApi = await fetch(base + expiredTarget);
  assert.equal(expiredApi.status, 400);
  assert.equal((await expiredApi.json()).code, "sign-in-expired");
  const removed = await fetch(base + "/api/principals/remove", {
    method: "POST", headers: { authorization: "Bearer fixture", "content-type": "application/json" }, body: JSON.stringify({ principalId: "p-ana" }),
  });
  assert.equal(removed.status, 200);
  const cookie = known.headers.getSetCookie()[0]!.split(";")[0]!;
  const removedPage = await fetch(base + "/", { headers: { ...html, cookie } });
  assert.equal(removedPage.status, 401);
  const recovery = await removedPage.text();
  assert.match(recovery, /Your access was removed[\s\S]*href="\/login"/);
  assert.doesNotMatch(recovery, /id="op-unlock"|ui-token|operator-session|\?token=/);
  const deniedApi = await fetch(base + "/api/me", { headers: { ...html, cookie } });
  assert.equal(deniedApi.status, 401);
  assert.match(deniedApi.headers.get("content-type")!, /^application\/json/);

  const verifier = "a".repeat(43);
  const redirectUri = "lumenbox://oauth/callback";
  const postOAuth = (action: "start" | "exchange", body: object) => fetch(`${base}/api/v1/auth/oauth/${action}`, {
    method: "POST", headers: { ...html, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const native = async (subject: string) => {
    const started = await postOAuth("start", {
      provider: "fixture", redirectUri, state: "feishu-state", codeChallengeMethod: "S256",
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    assert.equal(started.status, 200);
    const entry = new URL((await started.json()).authorizationUrl);
    const back = await signIn(subject, entry.pathname + entry.search);
    assert.equal(back.status, 302);
    assert.equal(back.headers.getSetCookie().length, 0);
    const link = new URL(back.headers.get("location")!);
    assert.ok(link.href.startsWith(redirectUri + "?"));
    assert.equal(link.searchParams.get("state"), "feishu-state");
    return link.searchParams;
  };
  const exchange = async (query: URLSearchParams) => postOAuth("exchange", {
    code: query.get("code"), codeVerifier: verifier, redirectUri, platform: "ios", deviceName: "Phone",
  });
  for (const subject of ["ou_contact", "ou_other_tenant", "ou_departed", "ou_mismatch"]) {
    const denied = await native(subject);
    assert.equal(denied.get("error"), "access_denied");
    assert.equal(denied.has("code"), false);
  }
  const deniedWeb = await signIn("ou_contact");
  assert.equal(deniedWeb.status, 403);
  assert.doesNotMatch(await deniedWeb.text(), /data-page="asked-to-join"/);
  const approvals = `${base}/api/activations`;
  const adminHeaders = { authorization: "Bearer fixture", "content-type": "application/json" };
  assert.deepEqual(await (await fetch(approvals + "?view=count", { headers: adminHeaders })).json(), { count: 0, held: 0 });
  const pendingExchange = await exchange(await native("ou_employee"));
  assert.equal(pendingExchange.status, 200);
  const receipt = await pendingExchange.json();
  assert.deepEqual(Object.keys(receipt).sort(), ["message", "status", "wait"]);
  assert.equal(receipt.status, "asked_to_join");
  assert.match(receipt.message, /admin/i);
  assert.equal(receipt.wait.checkAgainInSeconds, 15);
  const check = (waitToken: string, key?: string) => fetch(`${base}/api/v1/auth/join/check`, {
    method: "POST", headers: { ...html, "content-type": "application/json", ...(key !== undefined ? { "idempotency-key": key } : {}) },
    body: JSON.stringify({ waitToken, platform: "ios", deviceName: "Phone" }),
  });
  const waiting = await check(receipt.wait.token);
  assert.equal(waiting.headers.get("cache-control"), "no-store");
  assert.deepEqual(await waiting.json(), receipt, "still with the Admins: the same answer, and nothing is spent");
  const web = await signIn("ou_employee");
  // In a browser: an address of its own that says where the request stands, with a wait that is no session.
  assert.deepEqual([web.status, web.headers.get("location"), web.headers.getSetCookie().length], [302, "/join-request", 1]);
  const waitCookie = web.headers.getSetCookie()[0]!;
  assert.match(waitCookie, /^lumen-join=lbxw_[0-9a-f]{64}; Path=\/join-request; .*HttpOnly; SameSite=Lax$/);
  const wait = waitCookie.split(";")[0]!;
  const waitPage = async (cookie = wait) => { const shown = await fetch(`${base}/join-request`, { redirect: "manual", headers: { ...html, cookie } }); return { shown, text: await shown.text() }; };
  const waitState = async (cookie = wait) => (await (await fetch(`${base}/join-request/state`, { headers: { cookie } })).json()).state;
  const open = await waitPage();
  assert.equal(open.shown.headers.get("cache-control"), "no-store");
  assert.match(open.text, /data-page="asked-to-join" data-state="asked"[\s\S]*Waiting for an admin to approve[\s\S]*This page updates by itself/);
  assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: wait } })).status, 401, "a wait opens nothing");
  assert.equal((await (await check(wait.slice("lumen-join=".length))).json()).code, "join-wait-over", "and signs no phone in");
  assert.equal((await waitPage("lumen-join=lbxw_guess")).shown.headers.get("location"), "/login");
  assert.deepEqual([await waitState(), await waitState("")], ["asked", "unknown"]);
  const { requests } = await (await fetch(approvals + "?view=requests", { headers: adminHeaders })).json();
  assert.deepEqual(requests.map((row: { subject: string }) => row.subject), ["ou_employee"]);
  assert.equal((await fetch(approvals + "/person", {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({ channelId: "fixture", subject: "ou_employee", requestedAt: requests[0].at, role: "driver" }),
  })).status, 200);
  assert.deepEqual(await (await fetch(approvals + "?view=count", { headers: adminHeaders })).json(), { count: 0, held: 0 });
  assert.equal(await waitState(), "admitted");
  const letIn = await waitPage();
  assert.match(letIn.text, /You’ve been approved[\s\S]*href="\/auth\/fixture"/, "one press signs in, through the same channel");
  assert.equal(letIn.shown.headers.getSetCookie().length, 0);
  assert.doesNotMatch(readFileSync(join(process.env.AGENTBOX_HOME!, "activations.jsonl"), "utf8"), /"type":"admitted"/, "and looking is no sign-in");
  // The phone that waited goes in by itself, once; a lost answer asked for again with its key is the same one.
  const entered = await (await check(receipt.wait.token, "join-check-0001")).json();
  assert.deepEqual([entered.status, entered.wait, entered.me.credential.kind], ["authenticated", undefined, "device"]);
  assert.deepEqual(await (await check(receipt.wait.token, "join-check-0001")).json(), entered);
  assert.equal((await fetch(`${base}/api/v1/me`, { headers: { authorization: `Bearer ${entered.tokens.accessToken}` } })).status, 200);
  const spent = await check(receipt.wait.token);
  assert.deepEqual([spent.status, (await spent.json()).code], [400, "join-wait-over"]);
  assert.equal((await (await exchange(await native("ou_employee"))).json()).status, "authenticated");
  // An Admin turns a request down: the phone and the page that wait are told so without the reason, and signing in asks again.
  const declined = await (await exchange(await native("ou_second"))).json();
  assert.equal(declined.status, "asked_to_join");
  const second = (await signIn("ou_second")).headers.getSetCookie()[0]!.split(";")[0]!;
  assert.equal((await fetch(approvals + "/dismiss", { method: "POST", headers: adminHeaders, body: JSON.stringify({ channelId: "fixture", subject: "ou_second", reason: "Only for the Admins" }) })).status, 200);
  const refusedPage = await waitPage(second);
  assert.match(refusedPage.text, /data-state="declined"[\s\S]*Your request was declined[\s\S]*Ask again/);
  assert.doesNotMatch(refusedPage.text, /Only for the Admins/);
  const again = await (await exchange(await native("ou_second"))).json();
  assert.equal(again.status, "asked_to_join");
  assert.equal((await (await check(declined.wait.token)).json()).code, "join-declined", "the request turned down, not the newer one");
  assert.equal((await (await check(again.wait.token)).json()).status, "asked_to_join");

  const invite = async () => (await fetch(`${base}/api/channels/invite`, { method: "POST", headers: { authorization: "Bearer fixture", "content-type": "application/json" }, body: JSON.stringify({ role: "driver" }) })).json() as Promise<{ code: string; link?: string; linkUnavailable?: string }>;
  assert.equal((await invite()).code, "invites-disabled");
  assert.equal((await postPolicy(true)).status, 200);
  assert.match(await (await fetch(base + "/login")).text(), /id="code"/);
  const member = await redeem((await invite()).code);
  assert.equal(member.status, 200);
  assert.equal((await postPolicy(false, member.headers.getSetCookie()[0]!.split(";")[0]!)).status, 403);
  const pending = await invite();
  assert.equal((await postPolicy(false)).status, 200);
  assert.equal((await redeem(pending.code)).status, 403);
  assert.equal((await postPolicy(true)).status, 200);
  assert.equal((await redeem(pending.code)).status, 400);
  const withLink = await invite();
  assert.equal(withLink.link, `${publicUrl}/login?code=${withLink.code}`);
  assert.deepEqual(orgs.parseOrganisationAddress(withLink.link), { origin: publicUrl, code: withLink.code }, "the app takes the link as pasted");

  delete process.env.AGENTBOX_PUBLIC_URL;
  assert.doesNotMatch(await (await fetch(`${base}/login?lang=en`)).text(), /class="door"|sign-in-doors/, "no public address: the code form alone");
  const withoutLink = await invite();
  assert.equal(withoutLink.link, undefined);
  assert.equal(withoutLink.linkUnavailable, "public-url-unset");
});

test("the pilot separates native operations from web admission and desktop upgrades", () => {
  const route = (url: string, method = "GET", upgrade = false) => pilotRoute({ url, method }, "ding", upgrade);
  assert.equal(route("/enter"), "enter");
  assert.equal(route("/auth/ding/callback?state=test"), "callback");
  for (const url of ["/new-service", "/readyz", "/auth/other/callback", "/bootstrap", "/api/v2/new", "/api/v1/devices", "/api/v1/admin", "/api/v1/me/", "/mcp"]) {
    assert.equal(route(url), "deny");
  }
  for (const url of ["/enter", "/auth/ding/callback", "/api/v1/meta", "/api/accounts/switch", "/api/login", "/api/operator-session"]) {
    assert.equal(route(url, "POST"), "deny");
    assert.equal(route(url, "GET", true), "deny");
  }
  assert.equal(route("/desktop/1/websockify", "GET", true), "browser");
  for (const prefix of ["/desktop/1", "/desktop/b/office/2"]) {
    assert.equal(route(prefix + "/clipboard?mode=view", "POST"), "browser");
    assert.equal(route(prefix + "/websockify", "POST"), "deny");
    assert.equal(route(prefix + "/other/clipboard", "POST"), "deny");
  }
  assert.equal(route("/api/boxes"), "browser");
  assert.equal(route("/api/boxes/attach", "POST"), "browser");
  assert.equal(route("/api/boxes/register", "POST"), "deny");
  assert.equal(route("/api/logout", "POST"), "browser");
  assert.equal(route("/api/v1/meta"), "native");
  for (const path of ["/api/v1/auth/pair", "/api/v1/agents/a/pause", "/api/v1/desktops/a/tickets"]) assert.equal(route(path, "POST"), "deny");
});

test("pilot network requires a trusted proxy and explicit client policy", () => {
  const origin = "https://org.example";
  for (const invalid of [undefined, "", "0.0.0.0/0", "::/0", "192.0.2.1/", "invalid", "192.0.2.0/33"]) {
    assert.throws(() => pilotNetwork(origin, invalid, "192.0.2.10"), /AGENTBOX_TRUSTED_PROXIES/);
    assert.throws(() => pilotNetwork(origin, "192.0.2.10", invalid), /AGENTBOX_PILOT_CLIENTS/);
  }
  assert.throws(() => pilotNetwork(origin, "any", "any"), /AGENTBOX_TRUSTED_PROXIES/);
  const permitted = pilotNetwork(origin, "192.0.2.10", "2001:db8::/64");
  const headers = { host: "org.example", "x-forwarded-proto": "https", "x-forwarded-for": "2001:db8::1" };
  assert.equal(permitted({ socket: { remoteAddress: "192.0.2.10" }, headers }), true);
  assert.equal(permitted({ socket: { remoteAddress: "192.0.2.11" }, headers }), false);
  assert.equal(permitted({ socket: {}, headers }), false);
});

for (const pilot of [false, true, "any"] as const) test(pilot === "any" ? "roaming employees retain access across networks only with a valid DingTalk grant" : pilot ? "the public pilot discloses the application only after employee and roster checks" : "a DingTalk door signs in the organisation's employee as the identity their chat messages carry; a stranger, an outsider and a stale state get no session (INV-729)", async t => {
  const home = tempDir("inv729-dingtalk-sign-in-");
  const previousHome = process.env.AGENTBOX_HOME, previousUrl = process.env.AGENTBOX_PUBLIC_URL;
  process.env.AGENTBOX_HOME = home; process.env.AGENTBOX_PUBLIC_URL = "https://org.example";
  let stop: (() => void) | undefined;
  t.after(() => {
    stop?.();
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previousHome;
    if (previousUrl === undefined) delete process.env.AGENTBOX_PUBLIC_URL; else process.env.AGENTBOX_PUBLIC_URL = previousUrl;
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(join(home, "channels.json"), JSON.stringify({ channels: [{ id: "ding", name: "DingTalk", type: "dingtalk", incarnation: 1, boxId: "default", createdAt: new Date().toISOString() }] }));
  writeFileSync(join(home, "config.json"), JSON.stringify({ env: { DING_CLIENT_ID: "ding-app", DING_CLIENT_SECRET: "secret" } }));
  // The chat side names a person `<door>:<senderStaffId>` — the organisation's userid — so that is
  // what Ana's Principal was linked as, and what the web sign-in must arrive at.
  writeFileSync(join(home, "principals.json"), JSON.stringify({
    principals: [{ id: "p-ana", name: "Ana", role: "admin", identities: ["ding:ana-staff"] }],
    installation: { mode: "organisation" },
  }));
  // DingTalk, faked: the authorization code is the unionId it vouches for; the organisation knows
  // Ana and Bob as employees and Eve as an external contact, and nobody else.
  const employees: Record<string, { userid: string; contact_type?: number }> = {
    "union-ana": { userid: "ana-staff", contact_type: 0 }, "union-bob": { userid: "bob-staff", contact_type: 0 }, "union-eve": { userid: "eve-ext", contact_type: 1 },
  };
  const providerDeadlines: boolean[] = [];
  const lookups: { token: string | null; unionid: string }[] = [];
  const loginFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    providerDeadlines.push(init?.signal instanceof AbortSignal);
    const body = init?.body === undefined ? {} : JSON.parse(String(init.body));
    if (url.href === "https://api.dingtalk.com/v1.0/oauth2/userAccessToken") {
      assert.deepEqual({ clientId: body.clientId, grantType: body.grantType }, { clientId: "ding-app", grantType: "authorization_code" });
      return Response.json({ accessToken: body.code, refreshToken: "r", expireIn: 7200 });
    }
    if (url.href === "https://api.dingtalk.com/v1.0/contact/users/me") {
      const unionId = new Headers(init?.headers).get("x-acs-dingtalk-access-token")!;
      return Response.json({ unionId, openId: `open-${unionId}`, nick: unionId });
    }
    if (url.href === "https://api.dingtalk.com/v1.0/oauth2/accessToken") return Response.json({ accessToken: "app-token", expireIn: 7200 });
    if (url.origin + url.pathname === "https://oapi.dingtalk.com/topapi/user/getbyunionid") {
      lookups.push({ token: url.searchParams.get("access_token"), unionid: body.unionid });
      const found = employees[body.unionid];
      return Response.json(found ? { errcode: 0, errmsg: "ok", result: found } : { errcode: 60121, errmsg: "未找到对应员工" });
    }
    throw new Error(`unexpected vendor call ${url.href}`);
  }) as typeof fetch;
  let base = "", outside = "";
  if (pilot) {
    for (const [key, value] of Object.entries({ AGENTBOX_EXPOSURE: "public", AGENTBOX_TRUSTED_PROXIES: "127.0.0.1", AGENTBOX_PILOT_CLIENTS: pilot === "any" ? "any" : "192.0.2.10/32" })) {
      const old = process.env[key];
      process.env[key] = value;
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    }
  }
  stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "fixture", useBox: false, loginFetch, onLog: () => {}, onReady: url => { base = url; },
    ...(pilot && { pilot: { channel: "ding", port: 0, ready(port: number) { outside = "http://127.0.0.1:" + port; } } }) });

  if (pilot) {
    const listener = outside;
    let source = "192.0.2.10", host = "org.example", proto = "https";
    const proxy = createServer((req, res) => {
      const upstream = request(listener + req.url, {
        method: req.method,
        headers: { ...req.headers, host, "x-forwarded-for": source, "x-forwarded-proto": proto },
      }, reply => {
        res.writeHead(reply.statusCode!, reply.headers);
        reply.pipe(res);
        res.once("close", () => reply.destroy());
        reply.once("aborted", () => res.destroy());
      });
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    });
    await once(proxy.listen(0, "127.0.0.1"), "listening");
    t.after(() => { proxy.close(); proxy.closeAllConnections(); });
    const address = proxy.address();
    assert.ok(address && typeof address === "object");
    outside = "http://127.0.0.1:" + address.port;
    async function hidden(url: string, cookie = "") {
      const response = await fetch(url, { redirect: "manual", headers: { cookie } });
      assert.equal(response.status, 404);
      assert.equal(response.headers.get("location"), null);
      assert.equal(response.headers.getSetCookie().length, 0);
      assert.equal(await response.text(), "");
    }
    await hidden(listener + "/enter");
    for (source of ["", "invalid", "192.0.2.10, 198.51.100.8", ...(pilot === "any" ? [] : ["198.51.100.8"])]) {
      await hidden(outside + "/");
      await hidden(outside + "/enter");
    }
    source = "192.0.2.10";
    host = "elsewhere.example";
    await hidden(outside + "/enter");
    host = "org.example";
    proto = "http";
    await hidden(outside + "/enter");
    proto = "https";
    const landing = await (await fetch(outside)).text();
    const english = await fetch(outside, { headers: { "accept-language": "zh;q=0.1,en;q=0.9" } });
    assert.match(await english.text(), /Sign in with DingTalk/);
    assert.match(landing, /使用钉钉登录/);
    assert.match(landing, /<h1>LumenBox<\/h1>/);
    assert.doesNotMatch(landing, /agentbox|admin|<script|\/api|org.example|Ana/i);
    async function refused(response: Response) {
      assert.equal(response.status, 401);
      assert.equal(response.headers.getSetCookie().length, 0);
      assert.equal(response.headers.get("location"), null);
      assert.match(response.headers.get("cache-control")!, /no-store/);
      assert.equal(await response.text(), landing);
    }
    for (const path of ["/", "/admin", "/login", "/bootstrap", "/app.js", "/readyz", "/auth/ding/callback", "/unknown"]) {
      await refused(await fetch(outside + path, { redirect: "manual" }));
    }
    await refused(await fetch(outside + "/login", { method: "POST" }));
    const records = (): SignInRecord[] => readFileSync(join(home, "sign-ins.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    for (let i = 0; i < ADDRESS_BACKOFF.free + 4; i++) {
      await refused(await fetch(outside + "/api/admin/operations?note=fixture-query"));
    }
    const denied = records().filter(row => row.door === "pilot-api");
    assert.equal(denied.filter(row => row.outcome === "failed").length, ADDRESS_BACKOFF.free + 1);
    assert.equal(denied.filter(row => row.outcome === "limited").length, 1);
    assert.ok(denied.every(row => row.address === "192.0.2.10" && row.peer === "127.0.0.1"));
    assert.doesNotMatch(JSON.stringify(denied), /fixture-query/);
    async function signIn(code: string, internal = false, language = "zh") {
      const entry = await fetch(internal ? base + "/auth/ding" : outside + "/enter", { redirect: "manual" });
      assert.equal(entry.status, 302);
      if (!internal) assert.equal(entry.headers.getSetCookie().some(value => /agentbox|lumen/i.test(value)), false);
      const state = new URL(entry.headers.get("location")!).searchParams.get("state");
      const cookie = entry.headers.getSetCookie()[0]!.split(";")[0]!;
      const first = providerDeadlines.length;
      const result = await fetch((internal ? base : outside) + "/auth/ding/callback?state=" + state + "&code=" + code, { redirect: "manual", headers: { cookie, "accept-language": language } });
      const deadlines = providerDeadlines.slice(first);
      assert.ok(deadlines.length > 0 && deadlines.every(value => value === !internal), "only the pilot wraps every identity call with its deadline");
      return result;
    }
    employees["unknown-type"] = { userid: "ana-staff" };
    await refused(await fetch(outside + "/api/activations?view=count"));
    const jar = (response: Response) => response.headers.getSetCookie().map(row => row.split(";")[0]).join("; ");
    const internal = await signIn("union-ana", true);
    assert.equal(internal.status, 302);
    await refused(await fetch(outside, { headers: { cookie: jar(internal) } }));
    const ok = await signIn("union-ana");
    assert.equal(ok.status, 302);
    const audit = records();
    assert.ok(audit.some(row => row.door === "pilot-login" && row.outcome === "signed-in" && row.account === "p-ana"));
    assert.ok(audit.some(row => row.door === "door" && row.outcome === "signed-in"), "private login keeps its own ledger category");
    const headers = { cookie: jar(ok) };
    for (const path of ["/readyz", "/bootstrap", "/auth/ding", "/api/v1/devices", "/api/boxes/register", "/login"]) {
      await refused(await fetch(outside + path, { headers, redirect: "manual" }));
    }
    await refused(await fetch(outside + "/api/login", { headers, method: "POST" }));
    assert.equal((await fetch(outside + "/api/v1/meta", { headers })).status, 200);
    const meta = await (await fetch(outside + "/api/v1/meta")).json();
    assert.equal(meta.installation.mode, "organisation");
    assert.ok(meta.capabilities.includes("startOAuth") && !meta.capabilities.includes("pairDevice"));
    const providers = await (await fetch(outside + "/api/v1/auth/providers")).json();
    assert.deepEqual(providers.items.map((p: { id: string }) => p.id), ["ding"]);
    const verifier = "a".repeat(43);
    const start = {
      provider: "ding", codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
      codeChallengeMethod: "S256", redirectUri: "lumenbox://oauth/callback", state: "app-state",
    };
    const post = (server: string, path: string, body: object, authorization?: string) => fetch(server + "/api/v1/auth/" + path, {
      method: "POST", headers: { "content-type": "application/json", ...(authorization && { authorization }) }, body: JSON.stringify(body),
    });
    async function authorize(server: string, user: string) {
      const response = await post(server, "oauth/start", start);
      assert.equal(response.status, 200);
      const url = new URL((await response.json()).authorizationUrl);
      assert.equal(url.origin + url.pathname, "https://org.example/auth/ding");
      const entry = await fetch(server + url.pathname + url.search, { redirect: "manual" });
      assert.equal(entry.status, 302);
      const state = new URL(entry.headers.get("location")!).searchParams.get("state");
      const back = await fetch(server + "/auth/ding/callback?state=" + state + "&code=" + user, { redirect: "manual", headers: { cookie: jar(entry) } });
      assert.equal(back.status, 302);
      assert.equal(back.headers.getSetCookie().length, 0);
      const link = new URL(back.headers.get("location")!);
      assert.equal(link.protocol + "//" + link.host + link.pathname, start.redirectUri);
      assert.equal(link.searchParams.get("state"), start.state);
      return link.searchParams;
    }
    assert.equal((await post(outside, "oauth/start", { ...start, provider: "other" })).status, 400);
    assert.equal((await post(outside, "oauth/start", { ...start, redirectUri: "lumenbox://other" })).status, 400);
    assert.equal((await post(outside, "oauth/start", { ...start, state: undefined })).status, 400);
    const exchange = (server: string, link: URLSearchParams, codeVerifier = verifier) => post(server, "oauth/exchange", {
      code: link.get("code"), codeVerifier, redirectUri: start.redirectUri, deviceName: "Phone", platform: "android",
    });
    const unrecorded = t.mock.method(Activations.prototype, "request", () => { throw new Error("storage unavailable"); });
    const failed = await authorize(outside, "union-bob");
    unrecorded.mock.restore();
    assert.equal(failed.get("error"), "access_denied");
    assert.equal(failed.has("code"), false);
    const pendingCode = await authorize(outside, "union-bob");
    assert.equal(pendingCode.has("error"), false);
    assert.equal((await (await exchange(base, pendingCode)).json()).code, "auth-code-invalid");
    const pendingExchange = await exchange(outside, pendingCode);
    assert.equal(pendingExchange.status, 200);
    const receipt = await pendingExchange.json();
    assert.deepEqual(Object.keys(receipt).sort(), ["message", "status"]);
    assert.equal(receipt.status, "asked_to_join");
    assert.match(receipt.message, /管理员/);
    assert.equal((await (await exchange(outside, pendingCode)).json()).code, "auth-code-invalid");
    for (const user of ["union-nobody", "union-eve", "unknown-type"]) await refused(await signIn(user));
    const unknownEmployee = await authorize(outside, "unknown-type");
    assert.equal(unknownEmployee.get("error"), "access_denied");
    assert.equal(unknownEmployee.has("code"), false);
    const admissionAudit = records().filter(row => row.door === "pilot-admission");
    assert.ok(admissionAudit.some(row => row.reason === "not-a-member"));
    assert.ok(admissionAudit.some(row => row.reason === "not-activated"));
    for (const language of ["zh", "en"]) {
      const pending = await signIn("union-bob", false, language);
      assert.equal(pending.status, 202);
      assert.equal(pending.headers.getSetCookie().length, 0);
      assert.equal(pending.headers.get("location"), null);
      assert.match(pending.headers.get("cache-control")!, /no-store/);
      assert.equal(pending.headers.get("content-security-policy"), english.headers.get("content-security-policy"));
      const html = await pending.text();
      assert.match(html, language === "zh" ? /等待管理员审核.*重新登录/ : /Awaiting admin approval.*Sign in again/);
      assert.match(html, /href="\/enter"/);
      assert.doesNotMatch(html, /bob|<script|\/api|org.example/i);
    }
    assert.ok(records().some(row => row.door === "pilot-admission" && row.outcome === "limited"));
    const me = (access: string) => fetch(outside + "/api/v1/me", { headers: { authorization: "Bearer " + access } });
    const privateLink = await authorize(base, "union-ana");
    assert.equal((await (await exchange(outside, privateLink)).json()).code, "auth-code-invalid");
    const internalDevice = (await (await exchange(base, privateLink)).json()).tokens;
    assert.equal((await me(internalDevice.accessToken)).status, 401);
    assert.equal((await post(outside, "refresh", { refreshToken: internalDevice.refreshToken })).status, 401);
    const bad = await authorize(outside, "union-ana");
    assert.equal((await (await exchange(outside, bad, "b".repeat(43))).json()).code, "auth-code-invalid");
    const link = await authorize(outside, "union-ana");
    const issued = await (await exchange(outside, link)).json();
    assert.equal(issued.me.id, "p-ana");
    assert.equal((await fetch(base + "/api/v1/me", { headers: { authorization: "Bearer " + issued.tokens.accessToken } })).status, 401);
    assert.equal((await post(base, "refresh", { refreshToken: issued.tokens.refreshToken })).status, 401);
    assert.equal((await (await exchange(outside, link)).json()).code, "auth-code-invalid");
    assert.equal((await me(issued.tokens.accessToken)).status, 200);
    assert.equal((await fetch(outside + "/api/v1/me", { headers })).status, 401);
    const tokens = await (await post(outside, "refresh", { refreshToken: issued.tokens.refreshToken })).json();
    const authorization = "Bearer " + tokens.accessToken;
    assert.equal((await fetch(outside + "/api/v1/agents", { headers: { authorization } })).status, 200);
    await refused(await fetch(outside + "/admin", { headers: { authorization } }));
    await refused(await post(outside, "pair", {}));
    assert.equal((await post(outside, "logout", {}, authorization)).status, 200);
    assert.equal((await me(tokens.accessToken)).status, 401);
    source = "198.51.100.8";
    if (pilot === "any") {
      for (source of ["198.51.100.8", "2001:db8::7"]) {
        await refused(await fetch(outside + "/admin"));
        assert.equal((await fetch(outside + "/admin", { headers })).status, 200);
      }
    } else await hidden(outside + "/admin", headers.cookie);
    source = "192.0.2.10";
    const admin = await fetch(outside + "/admin", { headers, redirect: "manual" });
    assert.equal(admin.status, 200);
    assert.notEqual(await admin.text(), landing);
    const activations = outside + "/api/activations";
    const { requests } = await (await fetch(activations + "?view=requests", { headers })).json();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].subject, "bob-staff");
    const approved = await fetch(activations + "/person", {
      method: "POST", headers: { ...headers, origin: "https://org.example", "content-type": "application/json" },
      body: JSON.stringify({ channelId: "ding", subject: "bob-staff", requestedAt: requests[0].at, role: "driver" }),
    });
    assert.equal(approved.status, 200);
    assert.deepEqual(await (await fetch(activations + "?view=count", { headers })).json(), { count: 0, held: 0 });
    const member = await signIn("union-bob");
    assert.equal(member.status, 302);
    const nativeMember = await (await exchange(outside, await authorize(outside, "union-bob"))).json();
    assert.equal(nativeMember.status, "authenticated");
    assert.equal((await me(nativeMember.tokens.accessToken)).status, 200);
    const memberHeaders = { cookie: jar(member) };
    assert.equal((await fetch(outside + "/api/me", { headers: memberHeaders })).status, 200);
    for (const view of ["count", "requests"]) {
      assert.equal((await fetch(activations + "?view=" + view, { headers: memberHeaders })).status, 403);
    }
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 3601000 });
    await refused(await fetch(outside, { headers }));
    await refused(await fetch(outside + "/api/me", { headers }));
    assert.ok(records().some(row => row.door === "pilot-api" && row.reason === "grant-expired"));
    t.mock.timers.reset();
    const stream = await fetch(outside + "/api/events", { headers, signal: AbortSignal.timeout(5000) });
    assert.equal(stream.status, 200);
    const closed = stream.text().then(() => true, error => error.name === "TypeError");
    const logout = await fetch(outside + "/api/logout", { method: "POST", headers: { ...headers, origin: "https://org.example", "content-type": "application/json" }, body: "{}" });
    assert.equal(logout.status, 200);
    assert.equal(await closed, true, "logout cuts off the existing event stream before the client times out");
    await refused(await fetch(outside, { headers }));
    const again = await signIn("union-ana");
    assert.equal(again.status, 302);
    const restored = { cookie: jar(again) };
    let exhausted = false;
    for (let i = 0; i < 25; i++) {
      const entry = await fetch(outside + "/enter", { redirect: "manual" });
      if (entry.status === 302) continue;
      await refused(entry);
      exhausted = true;
      break;
    }
    assert.equal((await post(outside, "oauth/start", start)).status, 429);
    assert.ok(exhausted, "excess starts get the same neutral page and no provider redirect");
    assert.equal((await fetch(outside + "/admin", { headers: restored })).status, 200);
    writeFileSync(join(home, "principals.json"), JSON.stringify({ principals: [], installation: { mode: "organisation" } }));
    await refused(await fetch(outside + "/admin", { headers: restored }));
    assert.equal((await me(nativeMember.tokens.accessToken)).status, 401);
    assert.equal((await post(outside, "refresh", { refreshToken: nativeMember.tokens.refreshToken })).status, 401);
    return;
  }

  const login = await (await fetch(`${base}/login?lang=en`)).text();
  assert.match(login, /<a class="door"[^>]*href="\/auth\/ding"[^>]*>Sign in with DingTalk<\/a>/, "/login offers the DingTalk door");

  // One browser: what the entry sets, the callback presents (the app's sign-in window keeps one cookie jar for both).
  let browser = "";
  const begin = async (next?: string) => {
    const response = await fetch(`${base}/auth/ding${next === undefined ? "" : `?next=${encodeURIComponent(next)}`}`, { redirect: "manual", headers: browser === "" ? {} : { cookie: browser } });
    assert.equal(response.status, 302);
    const bound = response.headers.getSetCookie()[0]!;
    assert.match(bound, /^agentbox_signin=[0-9a-f]{32}; Path=\/auth; Secure; Max-Age=600; HttpOnly; SameSite=Lax$/, "the entry ties the sign-in to this browser, over https only");
    if (browser !== "") assert.equal(bound.split(";")[0], browser, "a browser that already holds one keeps it, so two tabs do not undo each other");
    browser = bound.split(";")[0]!;
    const vendor = new URL(response.headers.get("location")!);
    assert.equal(vendor.origin + vendor.pathname, "https://login.dingtalk.com/oauth2/auth");
    assert.deepEqual(
      ["client_id", "response_type", "scope", "prompt", "redirect_uri"].map(key => vendor.searchParams.get(key)),
      ["ding-app", "code", "openid", "consent", "https://org.example/auth/ding/callback"],
    );
    return vendor.searchParams.get("state")!;
  };
  // DingTalk returns the code as both `code` and `authCode`.
  const callback = (state: string, unionId: string) =>
    fetch(`${base}/auth/ding/callback?state=${state}&code=${unionId}&authCode=${unionId}`, { redirect: "manual", headers: { "accept-language": "en", cookie: `pref=100%; ${browser}` } }); // beside a cookie of somebody else's that does not decode

  const known = await callback(await begin("/?view=settings"), "union-ana");
  assert.equal(known.status, 302);
  assert.equal(known.headers.get("location"), "/?view=settings", "back where they were going");
  assert.deepEqual(lookups.at(-1), { token: "app-token", unionid: "union-ana" }, "the unionId is mapped by the app's own organisation");
  const cookies = known.headers.getSetCookie().map(line => { const [pair] = line.split(";"); const at = pair!.indexOf("="); return { name: pair!.slice(0, at), value: pair!.slice(at + 1) }; });
  const token = orgs.sessionTokenIn(cookies);
  assert.ok(token, "a linked employee gets the session");
  assert.deepEqual(await orgs.readOrganisation(base, token), { identity: "ding:ana-staff", principalId: "p-ana", name: "Ana", role: "admin" }, "as the identity the DingTalk chat mints");

  const offSite = await callback(await begin("https://evil.example/steal"), "union-ana");
  assert.equal(offSite.headers.get("location"), "/", "a return address off this origin goes through safeNext to /");

  const stranger = await callback(await begin(), "union-bob");
  assert.deepEqual([stranger.status, stranger.headers.get("location")], [302, "/join-request"], "an employee nobody linked is not let in");
  const [waitOnly, ...others] = stranger.headers.getSetCookie();
  assert.match(waitOnly!, /^lumen-join=/); assert.equal(others.length, 0, "no session");
  const strangerPage = await (await fetch(`${base}/join-request`, { headers: { "accept-language": "en", cookie: waitOnly!.split(";")[0]! } })).text();
  assert.match(strangerPage, /Waiting for an admin to approve[\s\S]*signed in with DingTalk as union-bob/, "and told their request waits for an Admin (INV-2202)");

  for (const unionId of ["union-nobody", "union-eve"]) {
    const outsider = await callback(await begin(), unionId);
    assert.equal(outsider.status, 403, `${unionId}: not a member of the door's organisation`);
    assert.equal(outsider.headers.getSetCookie().length, 0);
    assert.match(await outsider.text(), /not on the organisation’s staff list/);
  }

  const forged = await fetch(`${base}/auth/ding/callback?state=forged&code=union-ana`, { redirect: "manual" });
  assert.equal(forged.status, 400);
  assert.equal((await forged.json()).code, "sign-in-expired", "a state this server never issued is refused");
  // A finished link handed to somebody else: their browser did not start it, so it signs nobody in — and the state is spent (INV-2204).
  for (const other of [undefined, `agentbox_signin=${"0".repeat(32)}`]) {
    const handed = await fetch(`${base}/auth/ding/callback?state=${await begin()}&code=union-ana`, { redirect: "manual", ...(other !== undefined ? { headers: { cookie: other } } : {}) });
    assert.equal(handed.status, 400);
    assert.equal(handed.headers.getSetCookie().length, 0);
    assert.equal((await handed.json()).code, "sign-in-expired");
  }
  const replayState = await begin();
  assert.equal((await callback(replayState, "union-ana")).status, 302);
  assert.equal((await callback(replayState, "union-ana")).status, 400, "a state is used once");

  const late = await begin();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 11 * 60_000 });
  const expired = await callback(late, "union-ana");
  t.mock.timers.reset();
  assert.equal(expired.status, 400, "a state older than ten minutes is refused");
  assert.equal(expired.headers.getSetCookie().length, 0);
  assert.equal((await expired.json()).code, "sign-in-expired");
});
