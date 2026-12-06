/**
 * The client API end to end, as a phone app meets it (INV-2217, docs/110): a reference client written against the contract
 * package (testing/reference-client.test.ts) walks both modes on a real server — a temporary home, a scripted model, a
 * stand-in sandbox — and every answer it gets is held to the package's document.
 *
 * - **Personal**: a Mac's installation connects out to a relay running as a process of its own; the client pairs from the
 *   QR code's `#fragment` (`Noise_NK`), resumes through the relay (`Noise_IK`), reads and writes `/api/v1` there, rotates
 *   its refresh token, and is removed alone: its session closes, its key is refused, its token answers `access-removed`,
 *   the other phone goes on.
 * - **Organisation**: the client signs in with PKCE through a stand-in DingTalk door, rotates its refresh token, and a
 *   copied refresh token presented late ends the device; it asks to be woken, a stand-in push gateway is sent `{ to,
 *   connId, seq }` when something comes to wait on its person, and the words come from `/notifications/{seq}`; it gets a
 *   read-only desktop ticket that opens the desktop; and when its person leaves, every call answers `401 access-removed`.
 *
 * `npm run accept:api` runs this file alone; the suite runs it too.
 */

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ConnectedPhoneSession, connectPhoneIk, generateX25519Keypair, installationIdOf, pairPhoneWithOffer, parsePairingOfferUri } from "../../mobile-relay/index.ts";
import { AttachedBoxProvisioner } from "../../box/provisioner.ts";
import { fakeBox, scriptedModel } from "./testing/fakes.ts";
import { server } from "./testing/contract-world.test.ts";
import { overHttp, overRelay, pairingOfferFromLink, ReferenceClient } from "./testing/reference-client.test.ts";

import { tempDir, useTempDirCleanup } from "../../testing/temp-dir.ts";

useTempDirCleanup();

/** The relay, in a process of its own (scripts/local-relay.mjs): its address, and how to stop it. */
async function relayProcess(t: TestContext): Promise<string> {
  const child = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", fileURLToPath(new URL("../../../scripts/local-relay.mjs", import.meta.url))], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { child.kill("SIGTERM"); });
  return new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", chunk => {
      out += String(chunk);
      const url = /^relay (ws:\/\/\S+)$/m.exec(out)?.[1];
      if (url !== undefined) resolve(url);
    });
    child.on("exit", code => reject(new Error(`the relay process exited (${code}) before it listened`)));
  });
}

const KEYS = ["AGENTBOX_HOME", "AGENTBOX_UI_TOKEN", "AGENTBOX_NO_TOKEN", "AGENTBOX_PUBLIC_URL", "AGENTBOX_EXPOSURE", "AGENTBOX_MOBILE_RELAY", "AGENTBOX_PROVIDER", "AGENTBOX_BASE_URL", "AGENTBOX_API_KEY"] as const;

/** A personal installation on this Mac: the Owner alone, one agent, its model and sandbox standing in, the relay's address. */
async function personal(t: TestContext, relayUrl: string) {
  const home = tempDir("inv2217-accept-");
  const previous = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  const model = await scriptedModel(t), sandbox = await fakeBox(t);
  Object.assign(process.env, { AGENTBOX_HOME: home, AGENTBOX_MOBILE_RELAY: relayUrl, AGENTBOX_PROVIDER: "custom", AGENTBOX_BASE_URL: model.url, AGENTBOX_API_KEY: "fixture-not-real" });
  writeFileSync(join(home, "principals.json"), JSON.stringify({ principals: [{ id: "local:owner", name: "Owner", role: "admin", identities: [] }], installation: { mode: "single-machine", ownerId: "local:owner" } }));
  const { AgentRegistry } = await import("../../agents/registry.ts");
  const registry = new AgentRegistry(join(home, "agents"));
  registry.updateBox(registry.box.id, { members: ["old-owner-id"] });
  registry.create({ name: "Ada" });
  const { startWebServer } = await import("../server.ts");
  let base = "";
  const stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "t0k", boxProvisioner: new AttachedBoxProvisioner({ baseUrl: `http://127.0.0.1:${sandbox.port}`, token: "daemon" }), onLog: () => {}, onReady: url => { base = url.replace(/\/$/, ""); } });
  t.after(() => {
    stop();
    for (const key of KEYS) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    rmSync(home, { recursive: true, force: true });
  });
  /** The page, as the Owner on this Mac: what shows the QR code and removes a phone. */
  const page = async (path: string, body: unknown) => {
    const answer = await fetch(`${base}${path}`, { method: "POST", headers: { authorization: "Bearer t0k", "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: answer.status, data: await answer.json() as Record<string, unknown> };
  };
  return { base, page };
}

/** A phone paired from a fresh QR code: its key and the device's first tokens, from inside the Noise_NK channel. */
async function pair(page: Awaited<ReturnType<typeof personal>>["page"], name: string) {
  let shown = await page("/api/devices/pairing", {});
  // The server connects out to the relay as it starts; until it has, the page says so.
  for (let tries = 0; shown.status !== 200 && tries < 100; tries += 1) { await new Promise(resolve => setTimeout(resolve, 50)); shown = await page("/api/devices/pairing", {}); }
  assert.equal(shown.status, 200, JSON.stringify(shown.data));
  const link = shown.data.link as string;
  const offer = pairingOfferFromLink(link);
  assert.deepEqual(offer, { ...parsePairingOfferUri(link), directUrls: [...parsePairingOfferUri(link).directUrls] }, "the app reads the fragment as the server wrote it");
  const keypair = generateX25519Keypair();
  const paired = await pairPhoneWithOffer({ offer, deviceKeypair: keypair, deviceName: name, platform: "ios" });
  return { offer, keypair, tokens: paired.reply.tokens as { accessToken: string; refreshToken: string; deviceId: string } };
}

test("personal mode: pair from the QR code's fragment, resume through a relay process with Noise_IK, read and write /api/v1, rotate, and be removed alone", async t => {
  const relayUrl = await relayProcess(t);
  const { page } = await personal(t, relayUrl);
  const a = await pair(page, "Owner's phone");
  const b = await pair(page, "Owner's tablet");
  const resume = (phone: typeof a) => connectPhoneIk({ hostPublicKey: phone.offer.hostPublicKey, deviceKeypair: phone.keypair, relayUrl: phone.offer.relayUrl, routeId: phone.offer.routeId });
  const sessionA: ConnectedPhoneSession = await resume(a), sessionB = await resume(b);
  assert.equal(sessionA.mode, "relay");
  const phoneA = (await ReferenceClient.over(overRelay(sessionA.mux)));
  phoneA.keep(a.tokens);
  const phoneB = (await ReferenceClient.over(overRelay(sessionB.mux)));
  phoneB.keep(b.tokens);

  // Read: who, what changed, the agents and their conversations — each answer the package's document allows, nothing more.
  const me = await phoneA.ok<{ id: string; credential: { kind: string; id: string } }>("getMe");
  assert.deepEqual([me.id, me.credential.kind, me.credential.id], ["local:owner", "device", a.tokens.deviceId]);
  // Which Mac this is (INV-2751): the fingerprint of the key the QR code carried and the handshake proved, the same for a second pairing.
  const meta = await phoneA.ok<{ installation: { mode: string; id: string; name: string } }>("getMeta", { token: null });
  assert.deepEqual([meta.installation.mode, meta.installation.id], ["single-machine", installationIdOf(a.offer.hostPublicKey)]);
  assert.equal(installationIdOf(b.offer.hostPublicKey), meta.installation.id);
  assert.equal(typeof meta.installation.name, "string");
  assert.equal(typeof (await phoneA.ok<{ durableSeq: number }>("getChanges", { query: { since: 0 } })).durableSeq, "number");
  const agents = await phoneA.ok<{ items: { id: string; name: string; boxId: string }[] }>("listAgents");
  assert.deepEqual(agents.items.map(agent => agent.name), ["Ada"]);
  // The boxes the Owner holds (INV-2752): on a Mac its one box, in the shape an organisation's list has — the one Ada is in.
  const held = await phoneA.ok<{ items: { id: string; needsYou?: number }[] }>("listBoxes");
  assert.deepEqual(held.items.map(box => [box.id, typeof box.needsYou]), [[agents.items[0]!.boxId, "number"]]);
  const desktop = { agentId: agents.items[0]!.id };
  await phoneA.ok("issueDesktopTicket", { params: desktop, body: { mode: "view" } });
  assert.deepEqual(await phoneA.ok("desktopClipboard", { params: desktop, body: { text: "From the phone", paste: true } }), { text: "From the phone", pasted: true });
  assert.deepEqual(await phoneA.ok("desktopClipboard", { params: desktop, body: {} }), { text: "From the phone" });
  await phoneA.refused("desktopClipboard", "api-not-found", { params: { agentId: "unknown-agent" }, body: {} });
  const conversations = await phoneA.ok<{ items: { id: string; agentId: string }[] }>("listConversations");
  const conversation = conversations.items.find(item => item.agentId === agents.items[0]!.id)!;
  // Write: a message to the agent, sent once whatever the retries.
  const sent = await phoneA.ok<{ messageId: string }>("sendMessage", { params: { id: conversation.id }, body: { clientMessageId: "accept-personal-0001", text: "Hello from the phone." } });
  const again = await phoneA.ok<{ messageId: string }>("sendMessage", { params: { id: conversation.id }, body: { clientMessageId: "accept-personal-0001", text: "Hello from the phone." } });
  assert.equal(again.messageId, sent.messageId);
  await phoneA.ok("listMessages", { params: { id: conversation.id } });
  // The refresh token rotates through the relay; the new access token works there.
  await phoneA.rotate();
  await phoneA.ok("getMe");

  // Removing phone A on the Mac: its session closes now, its key is refused on resume, its token is access-removed; B goes on.
  const closedA = new Promise<void>(resolve => sessionA.onClose(() => resolve()));
  assert.equal((await page("/api/devices/remove", { id: a.tokens.deviceId })).status, 200);
  await closedA;
  await assert.rejects(resume(a), /rejected|closed/i, "its key no longer opens a session");
  await phoneB.refused("getMe", "access-removed", { token: phoneA.access! });
  await phoneB.ok("getMe");
  assert.ok(phoneA.log.length >= 9 && phoneB.log.includes("getMe → 401 access-removed"), [...phoneA.log, ...phoneB.log].join("\n"));
  sessionB.close();
});

/** The system browser, between the app's PKCE start and its redirect address: the door, the vendor (stood in), the callback. */
async function browser(base: string, authorizationUrl: string, vendorCode: string): Promise<URL> {
  const entry = await fetch(`${base}${new URL(authorizationUrl).pathname}${new URL(authorizationUrl).search}`, { redirect: "manual" });
  assert.equal(entry.status, 302, "the door hands the browser to the vendor");
  const state = new URL(entry.headers.get("location")!).searchParams.get("state")!;
  const back = await fetch(`${base}/auth/ding/callback?state=${state}&code=${vendorCode}`, { redirect: "manual", headers: { cookie: entry.headers.getSetCookie()[0]!.split(";")[0]! } });
  assert.equal(back.status, 302);
  return new URL(back.headers.get("location")!);
}

/** The first line of the answer to a WebSocket upgrade. */
async function upgrade(base: string, path: string): Promise<string> {
  const { port, hostname } = new URL(base);
  return new Promise(resolve => {
    const socket = connect(Number(port), hostname, () => {
      socket.write(`GET ${path} HTTP/1.1\r\nhost: ${hostname}:${port}\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-version: 13\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nx-forwarded-for: 198.51.100.7\r\n\r\n`);
    });
    let answer = "";
    // The status line may come in pieces: wait for all of it before hanging up.
    socket.on("data", chunk => { answer += String(chunk); if (answer.includes("\r\n")) socket.destroy(); });
    socket.on("close", () => resolve(answer.split("\r\n")[0] ?? "closed"));
    socket.on("error", () => resolve("closed"));
  });
}

test("organisation mode: PKCE through the DingTalk door, rotation and a late copy ending the device, a wake through the push gateway and its words, a read-only desktop ticket, and access-removed when the person leaves", async t => {
  const box = await server(t, { door: true });
  const phone = await ReferenceClient.over(overHttp(box.base));

  // Sign in: the app's PKCE start, the system browser through the door and the vendor, the code and verifier exchanged.
  const started = await phone.startSignIn("ding", "lumenbox://oauth/callback");
  const back = await browser(box.base, started.authorizationUrl, "union-dee");
  const signedIn = await phone.finishSignIn(started, back, { name: "Dee's phone", platform: "android" });
  assert.deepEqual([signedIn.status, signedIn.me?.id], ["authenticated", "dee"]);
  // A code is good once: the same exchange again is refused.
  const replayed = await phone.call<{ code: string }>("exchangeOAuthCode", { token: null, body: { code: back.searchParams.get("code"), codeVerifier: started.verifier, redirectUri: started.redirectUri, deviceName: "again", platform: "android" } });
  assert.deepEqual([replayed.status, replayed.body.code], [400, "auth-code-invalid"]);

  // Rotation: each refresh gives a new pair, and the new access token works.
  await phone.rotate();
  await phone.rotate();
  await phone.ok("getMe");
  // Replay: a copied refresh token presented after the retry window ends that device, its current tokens with it.
  const copied = await ReferenceClient.over(overHttp(box.base, "198.51.100.8"));
  await copied.refused("refreshDeviceToken", "access-removed", { token: null, body: { refreshToken: box.reused.spent } });
  await copied.refused("refreshDeviceToken", "access-removed", { token: null, body: { refreshToken: box.reused.current } });
  await copied.refused("getMe", "access-removed", { token: box.reused.access });

  // A wake: the phone asks to be woken; something comes to wait on Dee; the gateway is sent who and which change, nothing else.
  await phone.ok("getChanges", { query: { since: 0, limit: 1000 } }); // what already waits is not news
  await phone.ok("setDevicePush", { body: { pushToken: `LumenPushToken[${"R".repeat(22)}]`, connId: "conn_reference", level: "needs-you" } });
  const from = box.gateway.sent.length;
  const conversations = await phone.ok<{ items: { id: string; agentId: string }[] }>("listConversations");
  const writer = conversations.items.find(item => item.agentId === box.ids.writer)!;
  await phone.ok("sendMessage", { params: { id: writer.id }, body: { clientMessageId: "accept-org-0001", text: "Ask me about the font." } });
  let wake: { to: string; connId: string; seq: number } | undefined;
  for (let tries = 0; tries < 200 && wake === undefined; tries += 1) {
    await phone.ok("getChanges", { query: { since: 0, limit: 1000 } });
    wake = (box.gateway.sent.slice(from) as { to: string; connId: string; seq: number }[][]).flat().find(item => item.connId === "conn_reference");
    if (wake === undefined) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(wake !== undefined, `woken: ${JSON.stringify(box.gateway.sent.slice(from))}`);
  assert.deepEqual(Object.keys(wake).sort(), ["connId", "seq", "to"], "no words in the wake");
  const words = await phone.ok<{ kind: string; title: string }>("getNotification", { params: { seq: String(wake.seq) } });
  assert.equal(words.kind, "question");
  assert.match(words.title, /font/);

  // A desktop, watched: the ticket is read-only for a driver who asked to watch, and opens the desktop once.
  const ticket = await phone.ok<{ mode: string; path: string }>("issueDesktopTicket", { params: { agentId: box.ids.writer }, body: { mode: "view" } });
  assert.equal(ticket.mode, "view");
  assert.match(await upgrade(box.base, ticket.path), /^HTTP\/1\.1 101 /, "the ticket opens the desktop");
  assert.doesNotMatch(await upgrade(box.base, ticket.path), /^HTTP\/1\.1 101 /, "once");
  assert.deepEqual(await phone.ok("desktopClipboard", { params: { agentId: box.ids.writer }, body: {} }), { text: "From the desktop" });

  // Dee leaves the organisation: an Admin removes her, and every call the phone makes answers access-removed.
  assert.equal((await fetch(`${box.base}/api/principals/remove`, { method: "POST", headers: box.operator, body: JSON.stringify({ principalId: "dee" }) })).status, 200);
  await phone.refused("getMe", "access-removed");
  await phone.refused("listInbox", "access-removed");
  await phone.refused("refreshDeviceToken", "access-removed", { token: null, body: { refreshToken: phone.refresh } });
});
