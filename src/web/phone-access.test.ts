import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { connectPhoneIk, generateX25519Keypair, pairPhoneWithOffer, parsePairingOfferUri } from "../mobile-relay/index.ts";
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
    devices: { store, holds: () => true, ended: () => {} }, record: () => {}, recordMint: () => {}, log: () => {},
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
