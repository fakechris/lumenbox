/**
 * Tests for the gateway, against a real socket and a real box stand-in.
 *
 * The claims worth testing are the ones a mistake makes silently false: that a session cannot be
 * forged, that a box's UI token never reaches the browser, that a cookie a client sets cannot be
 * forwarded as a credential, and that one tenant's session cannot open another tenant's box.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { connect as netConnect, type Socket } from "node:net";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { SqliteControlStore } from "./store.ts";
import { StaticAllocator, type BoxAllocator, type BoxHandle, type BoxSpec } from "./allocator.ts";
import { signIdentity, verifyIdentity } from "../web/gateway-identity.ts";
import { forwardableCookies, Gateway, PasswordListIdentity, routeOf, SESSION_COOKIE, SessionSigner, stripIdentityHeaders } from "./gateway.ts";
import { safeNext } from "../web/auth.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** A stand-in box UI: reports back exactly what it was sent, so leaks are visible. */
async function fakeBoxUi(expectedToken: string): Promise<{ url: string; close: () => void }> {
  const server: Server = createServer((req, res) => {
    const authorization = req.headers.authorization ?? "";
    if (authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("box: unauthorized");
      return;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      // A box setting a cookie must not reach the gateway's origin.
      "set-cookie": "agentbox_ui=box-side-cookie; Path=/",
    });
    res.end(
      JSON.stringify({
        saw: {
          path: req.url,
          cookie: req.headers.cookie ?? null,
          authorization,
          user: req.headers["x-agentbox-user"] ?? null,
          role: req.headers["x-agentbox-role"] ?? null,
          identity: req.headers["x-agentbox-identity"] ?? null,
        },
      })
    );
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

async function serve(gateway: Gateway): Promise<{ url: string; close: () => void }> {
  const server = createServer((req, res) => {
    void gateway.handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.on("upgrade", (req, socket, head) => {
    void gateway.handleUpgrade(req, socket as Socket, head).catch(() => socket.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

/** A person who is a member of the tenant, as the gateway checks on every request. */
function memberOf(store: SqliteControlStore, tenantId: string, username: string, role: Parameters<SqliteControlStore["putMembership"]>[2] = "owner"): string {
  const user = store.upsertUser({ username });
  store.putMembership(user.id, tenantId, role);
  return user.id;
}

function fixture() {
  const dir = tempDir("agentbox-gateway-");
  const store = new SqliteControlStore({ path: join(dir, "control.db") });
  return {
    store,
    cleanup() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("a session cookie cannot be forged, edited or outlived", () => {
  const signer = new SessionSigner(Buffer.from("a".repeat(32)));
  const session = { userId: "u1", tenantId: "tenant-1", role: "member" as const };
  const issued = signer.issue(session);
  assert.deepEqual(signer.verify(issued), session);

  // The whole reason the cookie is signed: otherwise each of these is a way to become someone else.
  const [, , , expires, signature] = issued.split(".");
  assert.equal(
    signer.verify(`u1.tenant-2.member.${expires}.${signature}`),
    undefined,
    "swapped tenant"
  );
  assert.equal(
    signer.verify(`u2.tenant-1.member.${expires}.${signature}`),
    undefined,
    "swapped user"
  );
  assert.equal(
    signer.verify(`u1.tenant-1.owner.${expires}.${signature}`),
    undefined,
    "promoted role — the reason the role can travel in the cookie at all"
  );
  assert.equal(signer.verify(`${issued}x`), undefined, "edited signature");
  assert.equal(signer.verify("u1.tenant-1.member"), undefined, "no signature at all");
  assert.equal(signer.verify(undefined), undefined);
  assert.equal(signer.verify(""), undefined);

  // Another gateway's secret does not open this one's sessions.
  assert.equal(new SessionSigner(randomBytes(32)).verify(issued), undefined);

  // Expiry is checked, so a stolen cookie stops working.
  const old = signer.issue(session, Date.now() - 13 * 60 * 60 * 1000);
  assert.equal(signer.verify(old), undefined, "a session past its expiry is not a session");

  // A signed cookie carrying a role nobody defined means the signing key is not what we think it
  // is, so the whole cookie is refused rather than the role being guessed at.
  const forgedRole = new SessionSigner(Buffer.from("a".repeat(32)));
  const body = `u1.tenant-1.superuser.${Date.now() + 60_000}`;
  const validSignature = (forgedRole as unknown as { sign(body: string): string }).sign(body);
  assert.equal(forgedRole.verify(`${body}.${validSignature}`), undefined);
});

test("only the box's own paths are forwarded; the gateway keeps three", () => {
  assert.deepEqual(routeOf("/gateway/login", "GET"), { kind: "login-page" });
  assert.deepEqual(routeOf("/gateway/login", "POST"), { kind: "login-submit" });
  assert.deepEqual(routeOf("/gateway/logout", "GET"), { kind: "logout" });
  // Everything else, including the root, belongs to the box.
  assert.deepEqual(routeOf("/", "GET"), { kind: "proxy", path: "/" });
  assert.deepEqual(routeOf("/api/agents", "GET"), { kind: "proxy", path: "/api/agents" });
  assert.deepEqual(routeOf("/desktop/1/", "GET"), { kind: "proxy", path: "/desktop/1/" });
  // Templates: the control plane's own shapes are answered here; the box's import/share/download
  // stay the box's (docs/29 §6 B).
  assert.deepEqual(routeOf("/api/templates", "POST"), { kind: "template-api" });
  assert.deepEqual(routeOf("/api/templates/z7xup0Ax1SBl2K84PELqF/document", "GET"), { kind: "template-api" });
  assert.deepEqual(routeOf("/api/templates/import", "POST"), { kind: "proxy", path: "/api/templates/import" });
  assert.deepEqual(routeOf("/api/templates/download", "GET"), { kind: "proxy", path: "/api/templates/download" });
  assert.deepEqual(routeOf("/t/z7xup0Ax1SBl2K84PELqF", "GET"), { kind: "share-page", shareId: "z7xup0Ax1SBl2K84PELqF" });
  assert.deepEqual(routeOf("/t/short", "GET"), { kind: "proxy", path: "/t/short" });
  assert.equal(safeNext("/?import=z7xup0Ax1SBl2K84PELqF"), "/?import=z7xup0Ax1SBl2K84PELqF");
  assert.equal(safeNext("//evil.example/"), undefined);
  assert.equal(safeNext("https://evil.example/"), undefined);
});

test("a client cannot smuggle a box credential through the cookie header", () => {
  // agentbox_ui is the box UI's own auth cookie. Forwarding one a client set would let someone
  // present another box's token and have the gateway pass it on faithfully.
  assert.equal(forwardableCookies("agentbox_ui=stolen-token"), undefined);
  assert.equal(forwardableCookies(`${SESSION_COOKIE}=mine`), undefined);
  assert.equal(
    forwardableCookies(`${SESSION_COOKIE}=mine; agentbox_ui=stolen; theme=dark`),
    "theme=dark",
    "unrelated cookies still work, so the UI keeps its preferences"
  );
  assert.equal(forwardableCookies(undefined), undefined);
});

test("the password list refuses a wrong password and an unknown user alike", async () => {
  const identity = PasswordListIdentity.parse("alice:secret:acme, bob:hunter2:beta");
  assert.equal(await identity.authenticate("alice", "secret"), "acme");
  assert.equal(await identity.authenticate("bob", "hunter2"), "beta");
  assert.equal(await identity.authenticate("alice", "Secret"), undefined);
  assert.equal(await identity.authenticate("nobody", "secret"), undefined);
  assert.equal(await identity.authenticate("", ""), undefined);
  // A malformed entry is skipped rather than becoming a user with an empty password.
  assert.equal(await PasswordListIdentity.parse("broken").authenticate("broken", ""), undefined);
  assert.equal(identity.plain, 2, "and it says how many passwords it holds in clear (docs/10 S-3)");

  // A hashed entry (what `agentbox control hash-password` prints) holds no password, and still signs in.
  const { hashPassword, hashPasswordFrom } = await import("./passwords.ts");
  const hashed = await hashPassword("correct horse", 10);
  assert.doesNotMatch(hashed, /correct/);
  const mixed = PasswordListIdentity.parse(`carol:${hashed}:gamma, bob:hunter2:beta`);
  assert.equal(await mixed.authenticate("carol", "correct horse"), "gamma");
  assert.equal(await mixed.authenticate("carol", "correct hors"), undefined);
  assert.equal(await mixed.authenticate("carol", hashed), undefined, "the hash is not itself a password");
  assert.equal(await mixed.authenticate("nobody", "correct horse"), undefined);
  assert.equal(mixed.plain, 1);
  assert.notEqual(await hashPassword("correct horse", 10), hashed, "salted: the same password never hashes the same twice");
  const piped = await hashPasswordFrom((async function* () { yield Buffer.from("correct horse\n"); })());
  assert.equal(await PasswordListIdentity.parse(`carol:${piped}:gamma`).authenticate("carol", "correct horse"), "gamma", "the trailing newline of a piped password is not part of it");
});

test("signing in reaches the box, and the box's token never reaches the browser", async () => {
  const { store, cleanup } = fixture();
  const box = await fakeBoxUi("the-ui-token");
  const gateway = new Gateway({
    store,
    allocator: new StaticAllocator(store, {
      boxdUrl: "http://127.0.0.1:1",
      uiUrl: box.url,
      tokens: { box: "the-box-token", ui: "the-ui-token" },
    }),
    identity: PasswordListIdentity.parse("alice:secret:acme"),
    sessionSecret: Buffer.from("b".repeat(32)),
    image: "agentbox/box:test",
  });
  const server = await serve(gateway);
  try {
    // Not signed in: a page navigation is sent to the form, an API call gets a status.
    const anonymous = await fetch(`${server.url}/`, {
      redirect: "manual",
      headers: { accept: "text/html" },
    });
    assert.equal(anonymous.status, 302);
    assert.equal(anonymous.headers.get("location"), "/gateway/login");
    const anonymousApi = await fetch(`${server.url}/api/agents`, { redirect: "manual" });
    assert.equal(anonymousApi.status, 401, "an API call is not redirected to HTML");

    // A wrong password does not create a session.
    const refused = await fetch(`${server.url}/gateway/login`, {
      method: "POST",
      body: new URLSearchParams({ username: "alice", password: "wrong" }),
      redirect: "manual",
    });
    assert.equal(refused.status, 401);
    assert.equal(refused.headers.get("set-cookie"), null, "no cookie on a failed sign-in");

    const signIn = await fetch(`${server.url}/gateway/login`, {
      method: "POST",
      body: new URLSearchParams({ username: "alice", password: "secret" }),
      redirect: "manual",
    });
    assert.equal(signIn.status, 302);
    const setCookie = signIn.headers.get("set-cookie") ?? "";
    assert.match(setCookie, new RegExp(`^${SESSION_COOKIE}=`));
    assert.match(setCookie, /HttpOnly/, "a script must not be able to read the session");
    assert.match(setCookie, /SameSite=Lax/);
    // The session names a tenant. It must not carry the box's credential.
    assert.ok(!setCookie.includes("the-ui-token"), "the box's token is not in the cookie");
    assert.ok(!setCookie.includes("the-box-token"));

    const session = setCookie.split(";")[0]!;
    const proxied = await fetch(`${server.url}/api/agents?x=1`, {
      headers: { cookie: `${session}; agentbox_ui=smuggled; theme=dark` },
    });
    assert.equal(proxied.status, 200, "the box accepted the injected token");
    const body = (await proxied.json()) as { saw: Record<string, string | null> };
    assert.equal(body.saw.path, "/api/agents?x=1", "the query survives the hop");
    assert.equal(body.saw.authorization, "Bearer the-ui-token");
    assert.equal(body.saw.cookie, "theme=dark", "the smuggled and session cookies were stripped");

    // Nothing about the box's credential comes back to the browser, including its Set-Cookie.
    const returned = JSON.stringify([...proxied.headers.entries()]);
    assert.ok(!returned.includes("box-side-cookie"), "the box's Set-Cookie is not forwarded");
    assert.equal(proxied.headers.get("set-cookie"), null);

    // Signing out invalidates the browser's copy.
    const out = await fetch(`${server.url}/gateway/logout`, {
      headers: { cookie: session },
      redirect: "manual",
    });
    assert.match(out.headers.get("set-cookie") ?? "", /Max-Age=0/);
  } finally {
    server.close();
    box.close();
    cleanup();
  }
});

test("one tenant's session cannot open another tenant's box", async () => {
  const { store, cleanup } = fixture();
  const acmeBox = await fakeBoxUi("acme-ui-token");
  const betaBox = await fakeBoxUi("beta-ui-token");
  try {
    const acme = store.upsertTenant({ name: "acme" });
    const beta = store.upsertTenant({ name: "beta" });
    const boxes = new Map<string, BoxHandle>([
      [
        acme.id,
        {
          tenantId: acme.id,
          id: "box-acme",
          externalId: "agentbox-acme",
          boxdUrl: "http://127.0.0.1:1",
          uiUrl: acmeBox.url,
          tokens: { box: "acme-box-token", ui: "acme-ui-token" },
          createdAt: new Date().toISOString(),
          state: "ready",
        },
      ],
      [
        beta.id,
        {
          tenantId: beta.id,
          id: "box-beta",
          externalId: "agentbox-beta",
          boxdUrl: "http://127.0.0.1:1",
          uiUrl: betaBox.url,
          tokens: { box: "beta-box-token", ui: "beta-ui-token" },
          createdAt: new Date().toISOString(),
          state: "ready",
        },
      ],
    ]);
    // A two-tenant allocator, so routing is what is under test rather than allocation.
    const allocator: BoxAllocator = {
      kind: "compose",
      async allocate(tenantId: string, _spec: BoxSpec) {
        return boxes.get(tenantId)!;
      },
      async find(tenantId: string) {
        return boxes.get(tenantId);
      },
      async stop() {},
      async destroy() {},
      async list() {
        return [...boxes.values()];
      },
      async reconcile(handle) {
        return handle;
      },
    };

    const signer = new SessionSigner(Buffer.from("c".repeat(32)));
    const gateway = new Gateway({
      store,
      allocator,
      identity: PasswordListIdentity.parse("alice:secret:acme,bob:secret:beta"),
      sessionSecret: Buffer.from("c".repeat(32)),
      image: "agentbox/box:test",
    });
    const server = await serve(gateway);
    try {
      const asAcme = `${SESSION_COOKIE}=${signer.issue({ userId: memberOf(store, acme.id, "u-acme"), tenantId: acme.id, role: "owner" })}`;
      const asBeta = `${SESSION_COOKIE}=${signer.issue({ userId: memberOf(store, beta.id, "u-beta"), tenantId: beta.id, role: "owner" })}`;

      const one = await fetch(`${server.url}/api/agents`, { headers: { cookie: asAcme } });
      const two = await fetch(`${server.url}/api/agents`, { headers: { cookie: asBeta } });
      const oneBody = (await one.json()) as { saw: { authorization: string } };
      const twoBody = (await two.json()) as { saw: { authorization: string } };

      // The session decides which box and which credential. Nothing the request carries can move it.
      assert.equal(oneBody.saw.authorization, "Bearer acme-ui-token");
      assert.equal(twoBody.saw.authorization, "Bearer beta-ui-token");

      // Presenting the other tenant's box token by hand changes nothing: the gateway overwrites it.
      const attempt = await fetch(`${server.url}/api/agents`, {
        headers: { cookie: asAcme, authorization: "Bearer beta-ui-token" },
      });
      const attemptBody = (await attempt.json()) as { saw: { authorization: string } };
      assert.equal(
        attemptBody.saw.authorization,
        "Bearer acme-ui-token",
        "a client-supplied Authorization header is replaced, not merged"
      );
    } finally {
      server.close();
    }
  } finally {
    acmeBox.close();
    betaBox.close();
    cleanup();
  }
});

test("a suspended tenant is refused, and a box that is starting says so", async () => {
  const { store, cleanup } = fixture();
  try {
    const tenant = store.upsertTenant({ name: "acme" });
    const signer = new SessionSigner(Buffer.from("d".repeat(32)));
    const starting: BoxAllocator = {
      kind: "compose",
      async allocate() {
        throw new Error("still pulling the image");
      },
      async find() {
        return undefined;
      },
      async stop() {},
      async destroy() {},
      async list() {
        return [];
      },
      async reconcile() {
        return undefined;
      },
    };
    const gateway = new Gateway({
      store,
      allocator: starting,
      identity: PasswordListIdentity.parse("alice:secret:acme"),
      sessionSecret: Buffer.from("d".repeat(32)),
      image: "agentbox/box:test",
    });
    const server = await serve(gateway);
    try {
      const session = `${SESSION_COOKIE}=${signer.issue({ userId: memberOf(store, tenant.id, "u-tenant"), tenantId: tenant.id, role: "owner" })}`;

      // Allocation is slow and can fail. The person gets a page that retries, not a hung request.
      const waiting = await fetch(`${server.url}/`, { headers: { cookie: session } });
      assert.equal(waiting.status, 503);
      assert.equal(waiting.headers.get("retry-after"), "5");
      assert.match(await waiting.text(), /Starting your box/);

      store.setTenantState(tenant.id, "suspended");
      const suspended = await fetch(`${server.url}/`, { headers: { cookie: session } });
      assert.equal(suspended.status, 403, "a suspended tenant is stopped before their box is");
      assert.match(await suspended.text(), /suspended/);

      // A session naming a tenant that no longer exists is not a way in.
      const ghost = `${SESSION_COOKIE}=${signer.issue({ userId: "u1", tenantId: "00000000-0000-0000-0000-000000000000", role: "owner" })}`;
      const gone = await fetch(`${server.url}/`, { headers: { cookie: ghost } });
      assert.equal(gone.status, 403);
    } finally {
      server.close();
    }
  } finally {
    cleanup();
  }
});

test("a box that stops answering is marked unreachable by the request that noticed", async () => {
  const { store, cleanup } = fixture();
  try {
    const tenant = store.upsertTenant({ name: "acme" });
    const dead = await fakeBoxUi("token");
    dead.close(); // nothing is listening on that port any more

    const handle: BoxHandle = {
      tenantId: tenant.id,
      id: "box-acme",
      externalId: "agentbox-acme",
      boxdUrl: "http://127.0.0.1:1",
      uiUrl: dead.url,
      tokens: { box: "b", ui: "token" },
      createdAt: new Date().toISOString(),
      state: "ready",
    };
    store.createBox({
      id: handle.id,
      tenantId: tenant.id,
      allocatorKind: "compose",
      externalId: handle.externalId,
      boxdUrl: handle.boxdUrl,
      uiUrl: handle.uiUrl,
      state: "ready",
      image: "agentbox/box:test",
      createdAt: handle.createdAt,
    });

    const signer = new SessionSigner(Buffer.from("e".repeat(32)));
    const gateway = new Gateway({
      store,
      allocator: {
        kind: "compose",
        async allocate() {
          return handle;
        },
        async find() {
          return handle;
        },
        async stop() {},
        async destroy() {},
        async list() {
          return [handle];
        },
        async reconcile() {
          return handle;
        },
      },
      identity: PasswordListIdentity.parse("alice:secret:acme"),
      sessionSecret: Buffer.from("e".repeat(32)),
      image: "agentbox/box:test",
    });
    const server = await serve(gateway);
    try {
      const response = await fetch(`${server.url}/`, {
        headers: { cookie: `${SESSION_COOKIE}=${signer.issue({ userId: memberOf(store, tenant.id, "u-tenant"), tenantId: tenant.id, role: "owner" })}` },
      });
      assert.equal(response.status, 502);
      // A failed proxy is usually the first thing that notices a dead box, so it is what tells the
      // store — the reaper and the collector both read that state.
      assert.equal(store.getBox("box-acme")?.state, "unreachable");
    } finally {
      server.close();
    }
  } finally {
    cleanup();
  }
});

test("a client cannot assert its own identity", async () => {
  // The rule that fails silently if forgotten: a client sending `X-Agentbox-Role: owner` must have
  // it removed, not forwarded to a box that trusts it. Same rule as Authorization and agentbox_ui.
  const stripped = stripIdentityHeaders({
    "x-agentbox-user": "somebody-else",
    "X-Agentbox-Role": "owner",
    "content-type": "application/json",
  });
  assert.deepEqual(stripped, { "content-type": "application/json" });
  // Case-insensitively, because a comparison that assumes Node's lower-casing breaks the moment
  // this is reused somewhere that does not.
  assert.deepEqual(stripIdentityHeaders({ "X-AGENTBOX-USER": "x" }), {});
});

test("the box is told who is asking, and cannot be lied to about it", async () => {
  const { store, cleanup } = fixture();
  const box = await fakeBoxUi("the-ui-token");
  try {
    const tenant = store.upsertTenant({ name: "acme" });
    const user = store.upsertUser({ username: "alice" });
    store.putMembership(user.id, tenant.id, "viewer");
    const signer = new SessionSigner(Buffer.from("f".repeat(32)));
    const signing = generateKeyPairSync("ed25519");
    const gateway = new Gateway({
      store,
      allocator: new StaticAllocator(store, {
        boxdUrl: "http://127.0.0.1:1",
        uiUrl: box.url,
        tokens: { box: "b", ui: "the-ui-token" },
      }),
      identity: PasswordListIdentity.parse("alice:secret:acme"),
      sessionSecret: Buffer.from("f".repeat(32)),
      identityKey: signing.privateKey,
      image: "agentbox/box:test",
    });
    const server = await serve(gateway);
    try {
      const session = `${SESSION_COOKIE}=${signer.issue({
        userId: user.id,
        tenantId: tenant.id,
        role: "viewer",
      })}`;

      const response = await fetch(`${server.url}/api/state`, {
        headers: {
          cookie: session,
          // Both attempts at asserting an identity, which must reach the box as neither.
          "x-agentbox-user": "somebody-else",
          "x-agentbox-role": "owner",
          // And a signed one copied from another request: the gateway's own replaces it.
          "x-agentbox-identity": signIdentity(signing.privateKey, { userId: "somebody-else", role: "owner" }, Date.now() + 60_000),
        },
      });
      const body = (await response.json()) as { saw: { user: string; role: string; identity: string } };
      assert.equal(body.saw.user, user.id, "the session decides who, not the request");
      assert.equal(body.saw.role, "viewer", "and what — the claimed owner did not survive");
      // A box told the gateway's public key reads the same person from what the gateway signed (docs/10 S-4).
      assert.deepEqual(verifyIdentity(signing.publicKey, body.saw.identity), { userId: user.id, role: "viewer" });
    } finally {
      server.close();
    }
  } finally {
    box.close();
    cleanup();
  }
});

test("signing in creates the person, and the first one owns the tenant", async () => {
  const { store, cleanup } = fixture();
  const box = await fakeBoxUi("t");
  try {
    const gateway = new Gateway({
      store,
      allocator: new StaticAllocator(store, {
        boxdUrl: "http://127.0.0.1:1",
        uiUrl: box.url,
        tokens: { box: "b", ui: "t" },
      }),
      identity: PasswordListIdentity.parse("alice:secret:acme,bob:secret:acme"),
      sessionSecret: Buffer.from("g".repeat(32)),
      image: "agentbox/box:test",
    });
    const server = await serve(gateway);
    try {
      const signIn = async (username: string) =>
        fetch(`${server.url}/gateway/login`, {
          method: "POST",
          body: new URLSearchParams({ username, password: "secret" }),
          redirect: "manual",
        });

      await signIn("alice");
      const tenant = store.listTenants()[0]!;
      // Somebody has to be able to invite the second person, and a tenant whose only member cannot
      // manage it is a dead end.
      assert.deepEqual(
        store.membersOf(tenant.id).map(entry => [entry.username, entry.role]),
        [["alice", "owner"]]
      );

      await signIn("bob");
      assert.deepEqual(
        store.membersOf(tenant.id).map(entry => [entry.username, entry.role]).sort(),
        [["alice", "owner"], ["bob", "member"]]
      );

      // Signing in again never changes a role: an owner demoting themselves by reconnecting would be
      // a locked-out tenant.
      store.putMembership(store.findUserByName("bob")!.id, tenant.id, "owner");
      await signIn("bob");
      assert.equal(store.membership(store.findUserByName("bob")!.id, tenant.id)?.role, "owner");
    } finally {
      server.close();
    }
  } finally {
    box.close();
    cleanup();
  }
});

test("a suspended person, a suspended tenant or a removed member is refused on the page and on the desktop socket", async () => {
  const { store, cleanup } = fixture();
  // The box UI: says which role it was told, and counts every desktop socket the gateway opens to it.
  let upstreamConnects = 0;
  const desktop = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ saw: { role: req.headers["x-agentbox-role"] ?? null } }));
  });
  desktop.on("upgrade", (_req, socket: Socket) => {
    upstreamConnects += 1;
    socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\n");
  });
  await new Promise<void>(resolve => desktop.listen(0, "127.0.0.1", resolve));
  try {
    const tenant = store.upsertTenant({ name: "acme" });
    const user = store.upsertUser({ username: "alice" });
    store.putMembership(user.id, tenant.id, "owner");
    const signer = new SessionSigner(Buffer.from("h".repeat(32)));
    const gateway = new Gateway({
      store,
      allocator: new StaticAllocator(store, {
        boxdUrl: "http://127.0.0.1:1",
        uiUrl: `http://127.0.0.1:${(desktop.address() as { port: number }).port}`,
        tokens: { box: "b", ui: "t" },
      }),
      identity: PasswordListIdentity.parse("alice:secret:acme"),
      sessionSecret: Buffer.from("h".repeat(32)),
      image: "agentbox/box:test",
    });
    const server = await serve(gateway);
    try {
      const session = `${SESSION_COOKIE}=${signer.issue({ userId: user.id, tenantId: tenant.id, role: "owner" })}`;
      const page = () => fetch(`${server.url}/api/state`, { headers: { cookie: session } });
      const upgrade = () => new Promise<string>(resolve => {
        const { port, hostname, host } = new URL(server.url);
        const socket = netConnect(Number(port), hostname, () => socket.write(`GET /desktop/1/websockify HTTP/1.1\r\nHost: ${host}\r\nCookie: ${session}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`));
        let head = "";
        socket.on("data", data => { head += String(data); });
        socket.once("close", () => resolve(head.split("\r\n")[0] ?? ""));
        socket.on("error", () => {});
      });

      assert.equal((await page()).status, 200);
      assert.equal(await upgrade(), "HTTP/1.1 101 Switching Protocols");
      assert.equal(upstreamConnects, 1);

      // A role lowered in the store is what the box is told, not the cookie's.
      store.putMembership(user.id, tenant.id, "viewer");

      // Checked on every request and every socket, which is what makes suspending someone, suspending
      // their tenant or removing them take effect now rather than when their cookie expires.
      const refusals: [string, () => void, () => void, RegExp][] = [
        ["suspended person", () => store.setUserState(user.id, "suspended"), () => store.setUserState(user.id, "active"), /suspended/],
        ["suspended tenant", () => store.setTenantState(tenant.id, "suspended"), () => store.setTenantState(tenant.id, "active"), /suspended/],
        ["removed member", () => store.removeMembership(user.id, tenant.id), () => store.putMembership(user.id, tenant.id, "viewer"), /no longer a member/],
      ];
      const boxId = store.boxForTenant(tenant.id)!.id;
      const staged = store.stageTemplate({ tenantId: tenant.id, ownerUserId: user.id, ownerName: "alice", boxId, sourceAgentId: "agent-1", name: "Team bot", description: "", visibility: "tenant", document: "{}" });
      store.activateTemplateVersion(staged.shareId, staged.version, boxId);
      const sharePage = async () => (await fetch(`${server.url}/t/${staged.shareId}`, { headers: { cookie: session } })).status;
      assert.equal(await sharePage(), 200);
      for (const [name, revoke, restore, why] of refusals) {
        revoke();
        assert.equal(await sharePage(), 404, `${name}: a team-only share page too`);
        const refused = await page();
        assert.equal(refused.status, 403, name);
        assert.match(await refused.text(), why, name);
        assert.equal(await upgrade(), "HTTP/1.1 403 Forbidden", `${name}: the desktop socket too`);
        assert.equal(upstreamConnects, 1, `${name}: the box is never reached`);
        restore();
      }
      const body = (await (await page()).json()) as { saw: { role: string } };
      assert.equal(body.saw.role, "viewer", "the membership's role, not the one the cookie carries");
    } finally {
      server.close();
    }
  } finally {
    desktop.close();
    cleanup();
  }
});

test("the password form waits after wrong tries, by address and by name, and a cross-site request cannot spend the session (INV-2204)", async () => {
  const { signInGuard, SignInLimiter } = await import("../web/sign-in-limits.ts");
  const { store, cleanup } = fixture();
  const box = await fakeBoxUi("the-ui-token");
  let now = Date.now();
  const OURS = "https://gateway.example.test";
  const gateway = new Gateway({
    store,
    allocator: new StaticAllocator(store, { boxdUrl: "http://127.0.0.1:1", uiUrl: box.url, tokens: { box: "the-box-token", ui: "the-ui-token" } }),
    identity: PasswordListIdentity.parse("alice:secret:acme"),
    sessionSecret: Buffer.from("b".repeat(32)),
    image: "agentbox/box:test",
    publicOrigin: OURS,
    behindProxy: true,
    // As control/main.ts wires it off local: the limiter, and the store's audit as the record.
    signIns: signInGuard({
      enabled: true, limiter: new SignInLimiter(() => now), log: () => {},
      record: entry => store.audit({ tenantId: undefined, actor: entry.account ?? "", action: `signin.${entry.outcome}`, target: "gateway", detail: { address: entry.address, reason: entry.reason, seconds: entry.seconds } }),
    }),
  });
  const server = await serve(gateway);
  try {
    const signIn = (username: string, password: string, address: string, more: Record<string, string> = {}) =>
      fetch(`${server.url}/gateway/login`, { method: "POST", body: new URLSearchParams({ username, password }), redirect: "manual", headers: { "x-forwarded-for": `198.51.100.250, ${address}`, ...more } });

    for (let n = 0; n < 6; n += 1) assert.equal((await signIn("alice", "guess", "203.0.113.1")).status, 401);
    const waiting = await signIn("alice", "secret", "203.0.113.1");
    assert.equal(waiting.status, 429, "refused before the password is compared — the right one learns nothing either");
    assert.equal(waiting.headers.get("retry-after"), "2");
    assert.equal(waiting.headers.get("set-cookie"), null);
    assert.equal((await signIn("alice", "secret", "203.0.113.2")).status, 302, "alice herself, from her own address, is not locked out by it");
    now += 3_000;
    assert.equal((await signIn("alice", "guess", "203.0.113.1")).status, 401, "after the wait, one more try");
    assert.equal((await signIn("alice", "secret", "203.0.113.1")).headers.get("retry-after"), "4", "and a wrong one doubles it");

    // Many addresses at one name: the name waits, whoever asks.
    for (let n = 0; n < 11; n += 1) await signIn("bob", "guess", `192.0.2.${n + 1}`);
    assert.equal((await signIn("bob", "guess", "192.0.2.99")).status, 429);

    const audit = store.recentAudit(100);
    assert.ok(audit.some(row => row.action === "signin.failed" && row.actor === "alice" && (row.detail as { address: string }).address === "203.0.113.1"), "a failed try is where sign-ins are: who, and from where the proxy saw it");
    assert.ok(audit.some(row => row.action === "signin.limited" && row.actor === "bob"));
    assert.ok(audit.some(row => row.action === "signin" && row.actor === "alice" && (row.detail as { address?: string }).address === "203.0.113.2"), "and a sign-in that worked says from where too");
    assert.ok(!JSON.stringify(audit).includes("guess"), "never the password tried");

    const session = (await signIn("alice", "secret", "203.0.113.2")).headers.get("set-cookie")!.split(";")[0]!;
    const change = (headers: Record<string, string>) => fetch(`${server.url}/api/agents`, { method: "POST", headers: { cookie: session, ...headers }, body: "{}" });
    assert.equal((await change({ origin: "https://evil.example" })).status, 403, "another site's page cannot spend alice's session");
    assert.equal((await change({ origin: OURS })).status, 200);
    assert.equal((await signIn("alice", "secret", "203.0.113.2", { origin: "https://evil.example" })).status, 403, "nor sign her in from a form of its own");
    const page = await fetch(`${server.url}/gateway/login`);
    assert.match(page.headers.get("content-security-policy") ?? "", /form-action 'self'/);
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  } finally {
    server.close();
    box.close();
    cleanup();
  }
});
