/**
 * Tests for UI access.
 *
 * The case that matters is the one the in-box topology created: the UI binds 0.0.0.0 there,
 * and only Docker's publish address keeps it local. A rule that failed open would be the one
 * mistake that cannot be walked back, so these check the closed direction hardest.
 */

import { enableTestInvites } from "../testing/invite-fixture.ts";
import { Principals } from "../host/principals.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { gatewayTrust, publicKeyText, signIdentity } from "./gateway-identity.ts";
import {
COOKIE_NAME, authorize, parseCookies,
  boxSideRefusal,
  callerOf,
  mayDrive,
  refusalToDrive,
} from "./auth.ts";
import { isLoopbackHost as isLoopback } from "../egress/loopback.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const TOKEN = "s3cret-token-value";

test("no token is only acceptable because the server bound loopback", () => {
  const decision = authorize({ host: "127.0.0.1" }, {});
  assert.equal(decision.allow, true);
  assert.equal(decision.allow && decision.reason, "loopback");
  assert.equal(isLoopback("127.0.0.1"), true);
  assert.equal(isLoopback("::1"), true);
  assert.equal(isLoopback("0.0.0.0"), false);
});

test("a request with nothing is refused once a token is configured", () => {
  const decision = authorize({ token: TOKEN, host: "0.0.0.0" }, {});
  assert.equal(decision.allow, false);
  assert.equal(!decision.allow && decision.reason, "missing");
});

test("the wrong token is refused, and distinguished from none", () => {
  const wrongHeader = authorize(
    { token: TOKEN, host: "0.0.0.0" },
    { authorization: "Bearer nope" }
  );
  assert.equal(wrongHeader.allow, false);
  assert.equal(!wrongHeader.allow && wrongHeader.reason, "wrong");

  const wrongCookie = authorize(
    { token: TOKEN, host: "0.0.0.0" },
    { cookie: `${COOKIE_NAME}=nope` }
  );
  assert.equal(wrongCookie.allow, false);

  // A prefix must not pass: the comparison is length-checked before it is timing-safe.
  const prefix = authorize(
    { token: TOKEN, host: "0.0.0.0" },
    { authorization: `Bearer ${TOKEN.slice(0, 5)}` }
  );
  assert.equal(prefix.allow, false);
});

test("a header, a cookie or a query token all work", () => {
  const config = { token: TOKEN, host: "0.0.0.0" };
  assert.equal(authorize(config, { authorization: `Bearer ${TOKEN}` }).allow, true);
  assert.equal(authorize(config, { cookie: `${COOKIE_NAME}=${TOKEN}` }).allow, true);
  assert.equal(authorize(config, { query: TOKEN }).allow, true);
});

test("a query token is turned into a cookie, because an iframe cannot send a header", () => {
  // The desktop is an iframe and a recording is a video element. Neither can carry an
  // Authorization header, so without this the API would be protected and the screen would
  // not.
  const decision = authorize({ token: TOKEN, host: "0.0.0.0" }, { query: TOKEN });
  assert.equal(decision.allow, true);
  const cookie = "setCookie" in decision ? decision.setCookie : undefined;
  assert.ok(cookie, "no cookie was issued to bootstrap from");
  assert.match(cookie, new RegExp(`^${COOKIE_NAME}=`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);

  // Reopening with ?token= while an older valid cookie is still present must reissue Set-Cookie
  // so Max-Age slides forward instead of expiring 30 days after the first launch.
  const refreshed = authorize(
    { token: TOKEN, host: "127.0.0.1" },
    { cookie: `${COOKIE_NAME}=${TOKEN}`, query: TOKEN }
  );
  assert.equal(refreshed.allow, true);
  assert.match("setCookie" in refreshed ? refreshed.setCookie ?? "" : "", new RegExp(`^${COOKIE_NAME}=`));

  // A valid cookie still admits the request if an unrelated/wrong query token is present.
  const fallback = authorize(
    { token: TOKEN, host: "127.0.0.1" },
    { cookie: `${COOKIE_NAME}=${TOKEN}`, query: "wrong" }
  );
  assert.equal(fallback.allow, true);
  assert.equal("setCookie" in fallback ? fallback.setCookie : undefined, undefined);
});

test("cookies are parsed the way a browser sends them", () => {
  const cookies = parseCookies(`other=1; ${COOKIE_NAME}=abc%20def; trailing=x`);
  assert.equal(cookies.get(COOKIE_NAME), "abc def");
  assert.equal(cookies.get("other"), "1");
  assert.equal(parseCookies(undefined).size, 0);
  assert.equal(parseCookies("malformed").size, 0);
  // Another application's cookie on the same host that does not decode is kept as sent, not thrown on.
  assert.equal(parseCookies(`pref=100%; ${COOKIE_NAME}=abc`).get(COOKIE_NAME), "abc");
  assert.equal(parseCookies("pref=100%").get("pref"), "100%");
});

// ── who is asking, and what they may do ────────────────────────────────────────────────

test("identity is read only from a request authentication accepted", () => {
  const headers = { "x-agentbox-user": "u1", "x-agentbox-role": "viewer" };

  // A box reachable directly — a developer's laptop, a misconfigured publish — would otherwise
  // accept any claimed identity. The token is the proof the request came through the gateway.
  assert.deepEqual(callerOf(headers, false, true), { userId: undefined, role: undefined });
  assert.deepEqual(callerOf(headers, true, true), { userId: "u1", role: "viewer" });
});

test("without a gateway in front, identity headers are nobody's word: a box holding the token cannot claim to be anyone (INV-1543)", () => {
  // On a desktop the UI token is the operator's own. A box agent that reached it sent
  // x-agentbox-user and x-agentbox-role: owner and was believed, as admin.
  const claimed = { "x-agentbox-user": "someone-else", "x-agentbox-role": "owner" };
  assert.deepEqual(callerOf(claimed, true, false), { userId: undefined, role: undefined });
  assert.deepEqual(callerOf(claimed, true, true), { userId: "someone-else", role: "admin" }, "behind a gateway that sends plain headers, as before");

  // Behind a gateway that signs (docs/10 S-4): the UI token in the box's environment no longer names anyone.
  const gateway = generateKeyPairSync("ed25519"), other = generateKeyPairSync("ed25519");
  const signed = (key: KeyObject, who: { userId: string; role: string }, exp = Date.now() + 60_000) => ({ "x-agentbox-identity": signIdentity(key, who, exp) });
  assert.deepEqual(callerOf(claimed, true, gateway.publicKey), { userId: undefined, role: undefined }, "plain headers are nobody's word once the box has the key");
  assert.deepEqual(callerOf({ ...claimed, ...signed(gateway.privateKey, { userId: "u-ana", role: "member" }) }, true, gateway.publicKey), { userId: "u-ana", role: "driver" }, "what was signed, not what was written beside it");
  assert.deepEqual(callerOf(signed(other.privateKey, { userId: "u-ana", role: "owner" }), true, gateway.publicKey), { userId: undefined, role: undefined }, "another key");
  assert.deepEqual(callerOf(signed(gateway.privateKey, { userId: "u-ana", role: "owner" }, Date.now() - 1), true, gateway.publicKey), { userId: undefined, role: undefined }, "expired");
  assert.deepEqual(callerOf(signed(gateway.privateKey, { userId: "u-ana", role: "owner" }), false, gateway.publicKey), { userId: undefined, role: undefined }, "and never without the token");
  const tampered = signed(gateway.privateKey, { userId: "u-ana", role: "viewer" })["x-agentbox-identity"].split(".");
  tampered[1] = Buffer.from(JSON.stringify({ u: "u-ana", r: "owner", exp: Date.now() + 60_000 })).toString("base64url");
  assert.deepEqual(callerOf({ "x-agentbox-identity": tampered.join(".") }, true, gateway.publicKey).role, undefined, "an edited role breaks the signature");
  assert.throws(() => gatewayTrust(true, "bm90IGEga2V5"), /AGENTBOX_GATEWAY_IDENTITY_KEY is not a public key/, "a box told a key it cannot read does not start believing everyone");
  assert.equal(gatewayTrust(false, publicKeyText(gateway.privateKey)), false, "no gateway in front, no key matters");
  assert.equal(gatewayTrust(true, undefined), true);
  assert.equal((gatewayTrust(true, publicKeyText(gateway.privateKey)) as KeyObject).equals(gateway.publicKey), true);
});

test("the gateway's words are translated here and nowhere else; an absent role asserts nothing (INV-537)", () => {
  // Three cases, and conflating the last two is a privilege escalation.
  assert.equal(callerOf({}, true, true).role, undefined, "nobody asserted anything; the server decides what that means");
  assert.equal(callerOf({ "x-agentbox-role": "owner" }, true, true).role, "admin");
  assert.equal(callerOf({ "x-agentbox-role": "member" }, true, true).role, "driver");
  assert.equal(callerOf({ "x-agentbox-role": "viewer" }, true, true).role, "viewer");
  assert.equal(
    callerOf({ "x-agentbox-role": "superuser" }, true, true).role,
    "viewer",
    "something upstream is wrong, so the answer is least privilege, not most"
  );
  // And an unasserted caller — the installation's own credential — still drives.
  assert.equal(mayDrive(callerOf({}, true, true)), true);
});

test("a viewer may watch but not drive, and is told which role would", () => {
  const viewer = callerOf({ "x-agentbox-role": "viewer" }, true, true);
  const member = callerOf({ "x-agentbox-role": "member" }, true, true);

  const reason = refusalToDrive(viewer);
  assert.ok(reason, "a viewer cannot drive");
  assert.match(reason, /driver or an admin/, "a blank 403 generates a support conversation");
  assert.equal(refusalToDrive(member), undefined);
  assert.equal(mayDrive(viewer), false);
  assert.equal(mayDrive(member), true);
});

test("driving is not asked about the agent any more: authority lives on the box (INV-540)", () => {
  const alice = callerOf({ "x-agentbox-user": "u-alice", "x-agentbox-role": "member" }, true, true);
  const bob = callerOf({ "x-agentbox-user": "u-bob", "x-agentbox-role": "member" }, true, true);
  const viewer = callerOf({ "x-agentbox-user": "u-vic", "x-agentbox-role": "viewer" }, true, true);

  // Two drivers get the same answer about the same work, whoever created it — docs/22 §0's
  // uniformity, which the retired per-agent `visibility` check made false in the running
  // system for weeks. What separates two people now is two boxes with different members
  // (INV-538, `mayEnterBox`), asked by the same callers right after this.
  assert.equal(refusalToDrive(alice), undefined);
  assert.equal(refusalToDrive(bob), undefined);
  assert.ok(refusalToDrive(viewer), "the role still decides");
});


test("a published installation refuses plain HTTP unless somebody says only this machine reaches it (INV-578, INV-2204)", async () => {
  // docs/10 S-2 said "use TLS" for months, which is the kind of advice that is read after
  // the incident. A person's session is a person's work, and anybody on the path has it.
  const { startWebServer } = await import("./server.ts");
  const home = tempDir("agentbox-https-");
  const previous = { home: process.env.AGENTBOX_HOME, url: process.env.AGENTBOX_PUBLIC_URL, insecure: process.env.AGENTBOX_INSECURE, exposure: process.env.AGENTBOX_EXPOSURE };
  process.env.AGENTBOX_HOME = home;
  delete process.env.AGENTBOX_PUBLIC_URL;
  delete process.env.AGENTBOX_INSECURE;
  delete process.env.AGENTBOX_EXPOSURE;
  let stop: (() => void) | undefined;
  try {
    await assert.rejects(
      () => startWebServer({ port: 7951, host: "0.0.0.0", token: "t0k", useBox: false, onLog: () => {} }),
      /Refusing to serve .* without TLS/,
      "a non-loopback bind with no https address does not start"
    );

    // "I mean it" is no longer an answer (INV-2204): a tailnet is a network, and a server on one
    // is held to HTTPS like any other that machines besides this one can reach.
    process.env.AGENTBOX_INSECURE = "1";
    await assert.rejects(
      () => startWebServer({ port: 7951, host: "0.0.0.0", token: "t0k", useBox: false, onLog: () => {} }),
      /AGENTBOX_INSECURE=1 no longer starts/
    );
    delete process.env.AGENTBOX_INSECURE;

    // The deliberate statement that remains — only this machine reaches the port, as with a
    // container published on loopback — which says so on every start rather than once.
    process.env.AGENTBOX_EXPOSURE = "local";
    const lines: string[] = [];
    stop = await startWebServer({ port: 7951, host: "0.0.0.0", token: "t0k", useBox: false, onLog: line => lines.push(line) });
    assert.ok(lines.some(line => /exposure local, declared, on 0\.0\.0\.0:7951: this says only this machine reaches the port/.test(line)), "and it says it out loud");
  } finally {
    stop?.();
    for (const [key, value] of Object.entries({ AGENTBOX_HOME: previous.home, AGENTBOX_PUBLIC_URL: previous.url, AGENTBOX_INSECURE: previous.insecure, AGENTBOX_EXPOSURE: previous.exposure })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  }
});

test("a published web server keeps member sessions across restarts without logging its operator token (INV-2045, INV-2046)", async t => {
  const { startWebServer } = await import("./server.ts");
  const home = tempDir("agentbox-session-restart-");
  enableTestInvites(home);
  // An organisation's server as it is deployed: every interface, HTTPS in front, so private (INV-2204). The operator's calls below are the CLI's, from the server itself.
  const set = { AGENTBOX_HOME: home, AGENTBOX_INSECURE: undefined, AGENTBOX_EXPOSURE: undefined, AGENTBOX_UI_TOKEN: undefined, AGENTBOX_NO_TOKEN: undefined, AGENTBOX_PUBLIC_URL: "https://box.example.test" };
  const previous = Object.fromEntries(Object.keys(set).map(key => [key, process.env[key]]));
  const env = (values: typeof previous) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  };
  let stop: (() => void) | undefined;
  t.after(() => { stop?.(); env(previous); rmSync(home, { recursive: true, force: true }); });
  env(set);
  const logs: string[] = [];
  let base = "";
  const start = async () => startWebServer({
    port: 0, host: "0.0.0.0", useBox: false, onLog: line => logs.push(line),
    onReady: url => { base = url.replace("0.0.0.0", "127.0.0.1"); },
  });
  writeFileSync(join(home, "principals.json"), JSON.stringify({ principals: [], installation: { mode: "organisation" } }));
  stop = await start();
  const path = join(home, "ui-token");
  const token = readFileSync(path, "utf8").trim();
  assert.ok(token);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.ok(logs.some(line => line.includes(path)));
  async function joinAs(name: string, role: string) {
    const invite = await fetch(base + "/api/channels/invite", {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ role }),
    });
    assert.equal(invite.status, 200);
    const { code } = await invite.json() as { code: string };
    const login = await fetch(base + "/api/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name }),
    });
    assert.equal(login.status, 200);
    return login.headers.getSetCookie()[0]!.split(";")[0]!;
  }
  const members = [];
  for (const [name, role] of [["Ana", "admin"], ["Alice", "driver"], ["Bob", "viewer"]] as const) {
    members.push({ role, cookie: await joinAs(name, role) });
  }
  const revoked = await joinAs("Revoked", "driver");
  const { identity } = await (await fetch(base + "/api/me", { headers: { cookie: revoked } })).json() as { identity: string };
  const logout = await fetch(base + "/api/principals/logout", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ principalId: new Principals().resolve(identity).id }),
  });
  assert.equal(logout.status, 200);
  stop(); stop = await start();
  assert.ok(readFileSync(path, "utf8").trim() === token, "the saved credential was not replaced");
  assert.ok(logs.every(line => !line.includes(token)), "the operator credential is never printed");
  for (const { cookie, role } of members) {
    const me = await fetch(base + "/api/me", { headers: { cookie } });
    assert.equal(me.status, 200);
    assert.equal((await me.json() as { role: string }).role, role);
  }
  assert.equal((await fetch(base + "/api/me", { headers: { cookie: revoked } })).status, 401);
});

test("a login's next is a path on this origin or nothing, as a browser would resolve it (INV-724)", async () => {
  const { safeNext } = await import("./auth.ts");
  for (const ok of ["/", "/ok", "/?import=z7xup0Ax1SBl2K84PELqF", "/agents/ada?tab=chat#bottom"]) {
    assert.equal(safeNext(ok), ok, ok);
  }
  // Each of these reaches another origin in a browser, or is only ever written by an attempt.
  // `/\` and `/<TAB>/` are the ones the old `startsWith("//")` check let through.
  for (const bad of [
    "//evil.example/", "/\\evil.example", "/\\/evil.example", "/\t/evil.example", "/\n/evil.example",
    "/\r/evil.example", "/x\u007f", "https://evil.example/", "/foo://x", "evil.example", "", "/".padEnd(600, "a"),
  ]) {
    assert.equal(safeNext(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(safeNext(null), undefined);
  assert.equal(safeNext(undefined), undefined);
});

test("under the names a box uses for this machine, only the agents' MCP face is served (INV-1543)", () => {
  // The box's Chromium opened this page as host.docker.internal:7777 and kept the UI token in
  // its cookie jar; on OrbStack the connection even arrived from 127.0.0.1.
  assert.match(boxSideRefusal("host.docker.internal:7777", "/") ?? "", /how a box reaches this machine/);
  assert.ok(boxSideRefusal("HOST.DOCKER.INTERNAL", "/api/tasks"), "case and a missing port do not matter");
  assert.ok(boxSideRefusal("0.250.250.254:7777", "/api/config"), "OrbStack's address for it too");
  assert.ok(boxSideRefusal("host.docker.internal:7777", "/mcp"), "the people's door is not the agents' face");
  assert.equal(boxSideRefusal("host.docker.internal:7777", `/mcp/r/${"a".repeat(32)}`), undefined, "the face is how a box's delegates call LumenBox");
  for (const host of ["127.0.0.1:7777", "localhost:7777", "lumen.example.com", "192.168.1.20:7777", undefined]) {
    assert.equal(boxSideRefusal(host, "/api/tasks"), undefined, `${host} is served as before`);
  }
});
