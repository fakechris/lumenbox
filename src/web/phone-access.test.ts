import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { connectPhoneIk, generateX25519Keypair, pairPhoneWithOffer, parsePairingOfferUri, startRelayServer, type DirectCandidatesNotice, type RelayConfigNotice } from "../mobile-relay/index.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { DeviceStore } from "./device-credentials.ts";
import { deviceRoute, type DeviceRouteDeps } from "./device-routes.ts";
import { localNetworks, phoneAccess } from "./phone-access.ts";

useTempDirCleanup();

test("local access excludes public, VPN and off-subnet addresses", () => {
  const iface = (address: string) => [{ address, netmask: "255.255.255.0", family: "IPv4" as const, mac: "", internal: false, cidr: address + "/24" }];
  const found = localNetworks({ en0: iface("192.168.7.4"), utun1: iface("10.1.1.1"), en1: iface("203.0.113.1") });
  assert.deepEqual(found.map(n => n.name), ["en0"]);
  assert.ok(found[0]!.allows("192.168.7.22"));
  assert.ok(!found[0]!.allows("192.168.8.22"));
  assert.ok(!found[0]!.allows("203.0.113.2"));
});

test("only a desktop owner opts in; recover offline, pair once, restart, revoke and disable", async t => {
  const home = tempDir("lan-phone-");
  const store = new DeviceStore(join(home, "devices.json"));
  let online = false;
  const start = (desktopLocal = true) => phoneAccess(undefined, {
    desktopLocal, home, installation: () => ({ mode: "single-machine", ownerId: "owner" }), publicUrl: () => undefined,
    networks: () => online ? [{ name: "test", address: "127.0.0.1", prefix: 8, allows: ip => ip === "127.0.0.1" }] : [],
    devices: { store, holds: () => true, ended: () => {}, describe: look => ({ status: look.status }) }, record: () => {}, recordMint: () => {}, log: () => {},
    handle: async () => false, connection: () => {},
  });
  let access = await start(false);
  t.after(() => access.close());
  assert.equal(access.pairing().lan, undefined);
  await access.close();
  access = await start();
  const route = (path: string, body: Record<string, unknown>, role: DeviceRouteDeps["role"] = "admin") =>
    deviceRoute("POST /api/devices/" + path, {
      readJson: async () => body, role, userId: "owner", freshSignIn: () => ({ ok: true }), publicUrl: () => undefined,
      principals: { isKnown: () => true, resolve: () => ({ id: "owner" }) } as never,
      devices: { list: () => [], showPairing: () => assert.fail(), remove: () => false }, ...access.pairing(),
    });
  assert.equal(access.pairing().lan?.state, "off");
  assert.equal((await route("pairing", {}))?.status, 503);
  assert.equal((await route("lan", { enabled: true }, "driver"))?.status, 403);
  assert.equal((await route("lan", {}))?.status, 400);
  assert.equal((await route("lan", { enabled: true }))?.status, 503);
  assert.equal(access.relay, undefined);
  online = true;
  assert.equal((await route("lan", { enabled: true }))?.status, 200);
  const shown = (await route("pairing", {}))?.body as { link: string; qrSvg: string };
  assert.ok(shown.qrSvg.startsWith("<svg"));
  const offer = parsePairingOfferUri(shown.link);
  assert.deepEqual(offer.directUrls, [offer.relayUrl]);
  const url = offer.relayUrl.replace("ws:", "http:");
  assert.equal((await fetch(new URL("/api/state", url))).status, 426);
  const deviceKeypair = generateX25519Keypair();
  const pair = () => pairPhoneWithOffer({ offer, deviceKeypair, deviceName: "Phone", platform: "android" });
  const paired = await pair();
  assert.equal(paired.mode, "direct");
  await assert.rejects(pair());
  const connect = () => connectPhoneIk({ ...offer, deviceKeypair });
  await access.close();
  access = await start();
  const session = await connect();
  assert.equal(session.mode, "direct");
  const closed = new Promise<void>(resolve => session.onClose(() => resolve()));
  store.remove(paired.deviceId, "removed", "owner");
  access.relay?.recheck();
  await closed;
  await assert.rejects(connect());
  assert.equal((await route("lan", { enabled: false }))?.status, 200);
  await assert.rejects(fetch(url));
  await access.close();
  access = await start();
  assert.equal(access.pairing().lan?.state, "off");
});

test("LAN access follows IP changes, advertises mDNS, includes Tailscale/MagicDNS, and stays reconnectable without re-pairing", async t => {
  const home = tempDir("lan-roam-");
  const store = new DeviceStore(join(home, "devices.json"));
  let mode: "a" | "offline" | "b" = "a";
  const mdnsEvents: Array<{ port: number; routeId: string; stopped: boolean }> = [];
  const access = await phoneAccess(undefined, {
    desktopLocal: true,
    home,
    installation: () => ({ mode: "single-machine", ownerId: "owner" }),
    publicUrl: () => undefined,
    networks: () =>
      mode === "offline"
        ? []
        : [{ name: mode === "a" ? "en0" : "en1", address: "127.0.0.1", prefix: 8, kind: "lan", allows: ip => ip === "127.0.0.1" }],
    tailscale: magicDns =>
      mode === "b"
        ? [{ name: "utun4", address: "127.0.0.1", prefix: 32, kind: "tailscale", ...(magicDns ? { magicDns } : {}), allows: ip => ip === "127.0.0.1" }]
        : [],
    readMagicDns: async () => (mode === "b" ? "studio.tail9a.ts.net" : undefined),
    mdns: ({ port, routeId }) => {
      const entry = { port, routeId, stopped: false };
      mdnsEvents.push(entry);
      return { stop() { entry.stopped = true; } };
    },
    devices: { store, holds: () => true, ended: () => {}, describe: look => ({ status: look.status }) },
    record: () => {},
    recordMint: () => {},
    log: () => {},
    handle: async () => false,
    connection: () => {},
  });
  t.after(() => access.close());

  const route = (path: string, body: Record<string, unknown>) =>
    deviceRoute("POST /api/devices/" + path, {
      readJson: async () => body, role: "admin", userId: "owner", freshSignIn: () => ({ ok: true }), publicUrl: () => undefined,
      principals: { isKnown: () => true, resolve: () => ({ id: "owner" }) } as never,
      devices: { list: () => [], showPairing: () => assert.fail(), remove: () => false }, ...access.pairing(),
    });

  assert.equal((await route("lan", { enabled: true }))?.status, 200);
  assert.equal(mdnsEvents.length, 1);
  assert.equal(mdnsEvents[0]!.stopped, false);

  const firstPairing = await route("pairing", {});
  assert.equal(firstPairing?.status, 200);
  const offer = parsePairingOfferUri((firstPairing!.body as { link: string }).link);
  const deviceKeypair = generateX25519Keypair();
  const paired = await pairPhoneWithOffer({ offer, deviceKeypair, deviceName: "Roaming Phone", platform: "ios" });
  assert.equal(paired.mode, "direct");

  // Drop offline: listener and mDNS stop cleanly.
  mode = "offline";
  await access.refresh();
  assert.equal(access.pairing().lan?.state, "offline");
  assert.equal(mdnsEvents[0]!.stopped, true);

  // Return on a new network with Tailscale MagicDNS: listener and mDNS recover automatically.
  mode = "b";
  await access.refresh();
  assert.equal(access.pairing().lan?.state, "on");
  assert.equal(mdnsEvents.length, 2);
  assert.equal(mdnsEvents[1]!.routeId, offer.routeId);
  assert.equal(mdnsEvents[1]!.stopped, false);

  // Pairing link now carries both LAN and Tailscale MagicDNS candidates.
  const secondPairing = await route("pairing", {});
  assert.equal(secondPairing?.status, 200);
  const nextOffer = parsePairingOfferUri((secondPairing!.body as { link: string }).link);
  assert.ok(nextOffer.directUrls.some(u => u.includes("studio.tail9a.ts.net")));

  // Previously paired phone reconnects directly using the mDNS-discovered port without re-scanning QR.
  const discoveredUrl = `ws://127.0.0.1:${mdnsEvents[1]!.port}/direct`;
  const session = await connectPhoneIk({
    hostPublicKey: offer.hostPublicKey,
    deviceKeypair,
    relayUrl: offer.relayUrl,
    routeId: offer.routeId,
    directUrls: [discoveredUrl],
  });
  t.after(() => session.close());
  assert.equal(session.mode, "direct");
});

test("relay mode pushes direct_candidates on connect and on network changes so a phone upgrades to direct", async t => {
  const relayServer = await startRelayServer(0, "127.0.0.1");
  t.after(() => relayServer.close());
  const home = tempDir("relay-upgrade-");
  const store = new DeviceStore(join(home, "devices.json"));
  let hasTailscale = false;
  const access = await phoneAccess(relayServer.url, {
    desktopLocal: true,
    home,
    installation: () => ({ mode: "single-machine", ownerId: "owner" }),
    publicUrl: () => undefined,
    networks: () => [{ name: "en0", address: "127.0.0.1", prefix: 8, kind: "lan", allows: ip => ip === "127.0.0.1" }],
    tailscale: magicDns =>
      hasTailscale
        ? [{ name: "utun4", address: "127.0.0.1", prefix: 32, kind: "tailscale", ...(magicDns ? { magicDns } : {}), allows: ip => ip === "127.0.0.1" }]
        : [],
    readMagicDns: async () => (hasTailscale ? "mac.tail1.ts.net" : undefined),
    mdns: () => ({ stop() {} }),
    devices: { store, holds: () => true, ended: () => {}, describe: look => ({ status: look.status }) },
    record: () => {},
    recordMint: () => {},
    log: () => {},
    handle: async () => false,
    connection: () => {},
  });
  t.after(() => access.close());

  // Wait for outbound relay registration.
  for (let i = 0; i < 60 && !access.relay?.upstreamConnected(); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  const route = () =>
    deviceRoute("POST /api/devices/pairing", {
      readJson: async () => ({}), role: "admin", userId: "owner", freshSignIn: () => ({ ok: true }), publicUrl: () => undefined,
      principals: { isKnown: () => true, resolve: () => ({ id: "owner" }) } as never,
      devices: { list: () => [], showPairing: () => assert.fail(), remove: () => false }, ...access.pairing(),
    });
  let shown = await route();
  for (let i = 0; i < 60 && shown?.status !== 200; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25));
    shown = await route();
  }
  assert.equal(shown?.status, 200);
  const offer = parsePairingOfferUri((shown!.body as { link: string }).link);
  assert.equal(offer.relayUrl, relayServer.url);
  assert.equal(offer.directUrls.length, 1);

  const deviceKeypair = generateX25519Keypair();
  await pairPhoneWithOffer({ offer, deviceKeypair, deviceName: "Relay Phone", platform: "ios" });

  // Connect strictly via relay first (no directUrls), and observe immediate direct_candidates & relay_config push.
  const notices: DirectCandidatesNotice[] = [];
  const relayConfigs: RelayConfigNotice[] = [];
  const relaySession = await connectPhoneIk({
    hostPublicKey: offer.hostPublicKey,
    deviceKeypair,
    relayUrl: relayServer.url,
    routeId: offer.routeId,
    directUrls: [],
    onDirectCandidates: notice => notices.push(notice),
    onRelayConfig: notice => relayConfigs.push(notice),
  });
  t.after(() => relaySession.close());
  assert.equal(relaySession.mode, "relay");

  for (let i = 0; i < 40 && (notices.length < 1 || relayConfigs.length < 1); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.version, 1);
  assert.deepEqual(notices[0]!.urls, offer.directUrls);
  assert.equal(relayConfigs.length, 1);
  assert.equal(relayConfigs[0]!.version, 1);
  assert.equal(relayConfigs[0]!.relayUrl, relayServer.url);

  // Tailscale comes online -> relay pushes updated candidate list with higher revision.
  hasTailscale = true;
  await access.refresh();
  for (let i = 0; i < 40 && notices.length < 2; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(notices.length, 2);
  assert.ok(notices[1]!.revision > notices[0]!.revision);
  assert.ok(notices[1]!.urls.some(u => u.includes("mac.tail1.ts.net")));

  // Phone upgrades to direct using the candidate exchanged over relay while relay session is still alive.
  const directSession = await connectPhoneIk({
    hostPublicKey: offer.hostPublicKey,
    deviceKeypair,
    relayUrl: relayServer.url,
    routeId: offer.routeId,
    directUrls: [notices[1]!.urls[0]!],
  });
  t.after(() => directSession.close());
  assert.equal(directSession.mode, "direct");
});

test("desktop owner can set, validate, lock, and clear a custom relay URL live in Phones", async t => {
  const relayServer = await startRelayServer(0, "127.0.0.1");
  t.after(() => relayServer.close());
  const home = tempDir("custom-relay-ui-");
  const store = new DeviceStore(join(home, "devices.json"));
  const savedUrls: Array<string | null> = [];
  let locked = false;

  const access = await phoneAccess(undefined, {
    desktopLocal: true,
    home,
    installation: () => ({ mode: "single-machine", ownerId: "owner" }),
    publicUrl: () => undefined,
    relayConfig: {
      locked: () => locked,
      save: url => { savedUrls.push(url); },
    },
    networks: () => [{ name: "en0", address: "127.0.0.1", prefix: 8, kind: "lan", allows: ip => ip === "127.0.0.1" }],
    mdns: () => ({ stop() {} }),
    devices: { store, holds: () => true, ended: () => {}, describe: look => ({ status: look.status }) },
    record: () => {},
    recordMint: () => {},
    log: () => {},
    handle: async () => false,
    connection: () => {},
  });
  t.after(() => access.close());

  const call = (method: "GET" | "POST", path: string, body: Record<string, unknown> = {}, role: DeviceRouteDeps["role"] = "admin") =>
    deviceRoute(`${method} /api/devices${path}`, {
      readJson: async () => body, role, userId: "owner", freshSignIn: () => ({ ok: true }), publicUrl: () => undefined,
      principals: { isKnown: () => true, resolve: () => ({ id: "owner" }) } as never,
      devices: { list: () => [], showPairing: () => assert.fail(), remove: () => false }, ...access.pairing(),
    });

  // Initially unset and in local-only mode.
  const initial = (await call("GET", ""))?.body as { lan?: string; relay?: { url: string | null; connected: boolean; state?: string; locked: boolean } };
  assert.equal(initial.lan, "off");
  assert.deepEqual(initial.relay, { url: null, connected: false, state: "off", locked: false });

  // Only owner/admin may change custom relay; invalid schemes & bad types are rejected.
  assert.equal((await call("POST", "/relay", { url: relayServer.url }, "driver"))?.status, 403);
  assert.equal((await call("POST", "/relay", { url: 123 }))?.status, 400);
  assert.equal((await call("POST", "/relay", { url: "ws://relay.example.com" }))?.status, 400);
  assert.equal((await call("POST", "/relay", { url: "https://relay.example.com" }))?.status, 400);
  assert.equal((await call("POST", "/relay", { url: `wss://relay.example.com/${"a".repeat(250)}` }))?.status, 400);

  for (const url of ["wss://user@relay.example.com", "wss://relay.example.com/?q", "wss://relay.example.com/#section"]) {
    assert.equal((await call("POST", "/relay", { url }))?.status, 400);
  }
  assert.deepEqual(savedUrls, []);

  // Environment-managed relay cannot be overwritten through UI.
  locked = true;
  assert.equal((await call("POST", "/relay", { url: relayServer.url }))?.status, 409);
  locked = false;

  // Save a valid relay URL -> switches live, connects, and pairing QR carries the custom relay.
  assert.equal((await call("POST", "/relay", { url: relayServer.url }))?.status, 200);
  assert.deepEqual(savedUrls, [relayServer.url]);
  for (let i = 0; i < 60 && !access.relay?.upstreamConnected(); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  const afterSet = (await call("GET", ""))?.body as { lan?: string; relay?: { url: string | null; connected: boolean; state?: string; error?: string; locked: boolean } };
  assert.equal(afterSet.lan, undefined);
  assert.deepEqual(afterSet.relay, { url: relayServer.url, connected: true, state: "connected", locked: false });

  let shown = await call("POST", "/pairing", {});
  for (let i = 0; i < 60 && shown?.status !== 200; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25));
    shown = await call("POST", "/pairing", {});
  }
  assert.equal(shown?.status, 200);
  const offer = parsePairingOfferUri((shown!.body as { link: string }).link);
  assert.equal(offer.relayUrl, relayServer.url);

  await relayServer.close();
  for (let i = 0; i < 60 && access.relay?.upstreamConnected(); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(access.relay?.connected(), "local pairing remains available");
  assert.equal(access.pairing().relaySettings?.connected, false, "a local listener cannot speak for an offline relay");
  assert.ok(["connecting", "error"].includes(access.pairing().relaySettings?.state ?? ""));

  // Clearing reverts back to local-only mode.
  assert.equal((await call("POST", "/relay", { url: null }))?.status, 200);
  assert.deepEqual(savedUrls, [relayServer.url, null]);
  const cleared = (await call("GET", ""))?.body as { lan?: string; relay?: { url: string | null; connected: boolean; state?: string; locked: boolean } };
  assert.equal(cleared.lan, "off");
  assert.deepEqual(cleared.relay, { url: null, connected: false, state: "off", locked: false });
});
