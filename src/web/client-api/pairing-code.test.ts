/**
 * What a scanned code is (pairing-code.ts), for both kinds of code: the one answer, its three failures, and that
 * asking spends nothing. Over HTTP and through the relay on the real server: contract.test.ts, phone-relay.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  type CodeLook, DEFAULT_PAIR_OFFER_TTL_MS, describeOfferFromPhone, ENDED_CODE_TTL_MS, EndedCodes, generateX25519Keypair, type HostConnectorOptions,
  PairingOfferManager, pairPhoneWithOffer, parsePairingOfferUri, startHostRelayConnector, startRelayServer,
} from "../../mobile-relay/index.ts";
import { DeviceSignIns, PAIRING_TTL_MS, type PairingFor } from "../device-sign-in.ts";
import { pairingCodeOf } from "./pairing-code.ts";

const DEE: PairingFor = { principalId: "dee", identity: "ding:dee", via: "sign-in" };
const HOST = generateX25519Keypair();
const mint = (offers: PairingOfferManager, relayUrl = "ws://127.0.0.1:1") => parsePairingOfferUri(offers.mintOffer({ hostPublicKey: HOST.publicKey, relayUrl, routeId: "host_x", holder: DEE }).uri);

test("a look at a code spends nothing, and tells used, expired and unknown apart for an hour, on both kinds of code", () => {
  let now = Date.parse("2027-01-01T00:00:00Z");
  const signIns = new DeviceSignIns(() => now), offers = new PairingOfferManager({ now: () => now });
  const utf8 = (code: Uint8Array) => Buffer.from(code).toString("utf8");
  const kinds: { name: string; ttl: number; show(): Uint8Array; look(code: Uint8Array): CodeLook<unknown>; spend(code: Uint8Array): unknown }[] = [
    { name: "organisation", ttl: PAIRING_TTL_MS, show: () => Buffer.from(signIns.showPairing(DEE).code), look: code => signIns.lookAtPairing(utf8(code)), spend: code => signIns.pair(utf8(code)) },
    { name: "Mac", ttl: DEFAULT_PAIR_OFFER_TTL_MS, show: () => mint(offers).pairSecret, look: code => offers.look(code), spend: code => offers.redeem(code)?.holder },
  ];
  for (const { name, ttl, show, look, spend } of kinds) {
    const shownAt = now, code = show();
    now += 30_000;
    for (let times = 0; times < 3; times += 1) assert.deepEqual(look(code), { status: "ready", holder: DEE, expiresAt: shownAt + ttl }, name);
    assert.deepEqual(spend(code), DEE, name);
    assert.deepEqual(look(code), { status: "used" }, name);
    assert.equal(spend(code), undefined, `${name}: once`);
    const late = show();
    now += ttl - 1;
    assert.equal(look(late).status, "ready", name);
    now += 1;
    assert.deepEqual(look(late), { status: "expired" }, `${name}: over at its two minutes, not a moment later`);
    now += 1;
    assert.deepEqual(look(late), { status: "expired" }, name);
    assert.equal(spend(late), undefined, name);
    assert.deepEqual(look(late), { status: "expired" }, `${name}: a try that came too late does not make it used`);
    // One byte off a code that works is not that code, and learns nothing from it.
    const live = show(), near = Uint8Array.from(live);
    near[near.length - 1]! ^= 1;
    assert.deepEqual([look(near).status, look(Buffer.from("never-shown")).status, look(live).status], ["unknown", "unknown", "ready"], name);
    now += ENDED_CODE_TTL_MS + 1;
    assert.deepEqual([look(code), look(late)], [{ status: "unknown" }, { status: "unknown" }], `${name}: remembered for an hour`);
    // The hour runs from the expiry, whether or not anybody looked before it was over.
    for (const [after, status] of [[ENDED_CODE_TTL_MS, "expired"], [ENDED_CODE_TTL_MS + 1, "unknown"]] as const) {
      const idle = show();
      now += ttl + after;
      assert.deepEqual(look(idle), { status }, `${name}: first looked at ${after} ms after it expired`);
    }
  }
});

test("a code shown by somebody who signed out since is expired, and a flood of ended codes does not become memory", () => {
  const signIns = new DeviceSignIns(), code = signIns.showPairing(DEE).code, other = signIns.showPairing({ ...DEE, principalId: "pat", identity: "ding:pat" }).code;
  signIns.dropFor([DEE.identity], true);
  assert.deepEqual([signIns.lookAtPairing(code).status, signIns.lookAtPairing(other).status], ["expired", "ready"]);
  // A code already over when its person signs out ended at its own expiry, not at the sign-out.
  let now = Date.parse("2027-01-01T00:00:00Z");
  const idle = new DeviceSignIns(() => now), old = idle.showPairing(DEE).code;
  now += PAIRING_TTL_MS + ENDED_CODE_TTL_MS + 1;
  idle.dropFor([DEE.identity], true);
  assert.equal(idle.lookAtPairing(old).status, "unknown");
  const ended = new EndedCodes();
  for (let i = 0; i <= 10_000; i += 1) ended.note(`h${i}`, "used");
  assert.deepEqual([ended.why("h0"), ended.why("h1"), ended.why("h10000")], [undefined, "used", "used"]);
});

test("the answer: the installation, the account and the time left while it works, and the status alone once it does not", () => {
  const installation = { mode: "organisation", id: "box-1", name: "Example" };
  let here = true;
  const world = { installation: () => installation, person: (id: string) => (id === "dee" ? { name: "Dee" } : undefined), holds: () => here };
  const at = Date.parse("2027-01-01T00:02:00Z"), ready: CodeLook<PairingFor> = { status: "ready", holder: DEE, expiresAt: at };
  assert.deepEqual(pairingCodeOf(ready, world, at - 61_900), { status: "ready", installation, account: { name: "Dee" }, expiresInSeconds: 61, expiresAt: "2027-01-01T00:02:00Z" }, "never more time than there is");
  for (const status of ["used", "expired", "unknown"] as const) assert.deepEqual(pairingCodeOf({ status }, world), { status });
  // Removed since the code was shown: the pairing would be refused, so the code is over before the person confirms.
  here = false;
  assert.deepEqual(pairingCodeOf(ready, world, at - 60_000), { status: "expired" });
  here = true;
  assert.deepEqual(pairingCodeOf({ ...ready, holder: { ...DEE, principalId: "gone" } }, world, at - 60_000), { status: "expired" });
});

test("through the relay: a Mac older than the question refuses it and its code still pairs; a question with a phone's key in it is refused, and pairs nobody", async t => {
  const relay = await startRelayServer(0, "127.0.0.1");
  t.after(() => relay.close());
  const registered: string[] = [];
  const mac = async (describeOffer?: HostConnectorOptions["describeOffer"]) => {
    const offers = new PairingOfferManager();
    const connector = await startHostRelayConnector({
      routeId: "host_x", hostKeypair: HOST, relayUrl: relay.url, offerManager: offers, ...(describeOffer ? { describeOffer } : {}),
      handlers: { onHttpRequest: async () => ({ status: 404, headers: {} }), onOpenStream: async () => {} },
      deviceStore: {
        findByPublicKey: () => undefined, touchLastSeen: () => {}, trackLiveSession: () => () => {},
        register: input => { registered.push(input.deviceName); return { deviceId: "dev_1", connId: "conn_1", publicKey: "", deviceName: input.deviceName, platform: "ios", scopes: [], pairedAt: "", lastSeenAt: "" }; },
      },
    });
    return { offer: mint(offers, relay.url), close: () => connector.close() };
  };
  const phone = { deviceKeypair: generateX25519Keypair(), platform: "ios" as const };

  const old = await mac();
  await assert.rejects(describeOfferFromPhone(old.offer), /Missing pairSecret or deviceStaticPub/);
  await pairPhoneWithOffer({ offer: old.offer, deviceName: "after an old Mac's refusal", ...phone });
  await old.close();

  const current = await mac(look => ({ status: look.status }));
  t.after(() => current.close());
  const both = { offer: current.offer, deviceName: "asks and pairs at once", ...phone, extra: { describe: true as unknown as string } };
  await assert.rejects(pairPhoneWithOffer(both));
  assert.deepEqual(await describeOfferFromPhone(current.offer), { status: "ready" });
  await pairPhoneWithOffer({ offer: current.offer, deviceName: "confirmed", ...phone });
  assert.deepEqual(await describeOfferFromPhone(current.offer), { status: "used" });
  assert.deepEqual(registered, ["after an old Mac's refusal", "confirmed"]);
});
