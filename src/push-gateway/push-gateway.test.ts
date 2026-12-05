import assert from "node:assert/strict";
import { createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  DEFAULT_PUSH_GATEWAY_URL,
  ProviderTokenCache,
  PushDeviceStore,
  isWithinQuietHours,
  parseLumenPushToken,
  parsePushGatewayUrl,
  sendWakes,
  signApnsJwt,
  signFcmServiceAccountAssertion,
  startPushGatewayServer,
} from "./index.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { heldBack, silentAt } from "./wake-rules.ts";

useTempDirCleanup();

test("ES256 APNs JWT and RS256 FCM service-account JWT signatures verify cryptographically and cache properly", async () => {
  const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const ecPrivPem = ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const ecPubPem = ec.publicKey.export({ type: "spki", format: "pem" }).toString();

  const jwt = signApnsJwt({
    keyId: "ABC1234567",
    teamId: "TEAM987654",
    privateKeyPem: ecPrivPem,
    issuedAtSec: 1_795_000_000,
  });
  const [hB64, pB64, sB64] = jwt.split(".");
  assert.ok(hB64 && pB64 && sB64);
  assert.deepEqual(JSON.parse(Buffer.from(hB64, "base64url").toString("utf8")), {
    alg: "ES256",
    kid: "ABC1234567",
  });
  assert.deepEqual(JSON.parse(Buffer.from(pB64, "base64url").toString("utf8")), {
    iss: "TEAM987654",
    iat: 1_795_000_000,
  });
  const rawSig = Buffer.from(sB64, "base64url");
  assert.equal(rawSig.byteLength, 64);
  const okEs256 = createVerify("SHA256")
    .update(`${hB64}.${pB64}`)
    .verify({ key: createPublicKey(ecPubPem), dsaEncoding: "ieee-p1363" }, rawSig);
  assert.equal(okEs256, true);

  // 50-minute JWT cache reuses the token within window and refreshes past 50m
  const cache = new ProviderTokenCache();
  const cached1 = cache.getApnsJwt({
    keyId: "ABC1234567",
    teamId: "TEAM987654",
    privateKeyPem: ecPrivPem,
    nowSec: 1_000,
  });
  const cached2 = cache.getApnsJwt({
    keyId: "ABC1234567",
    teamId: "TEAM987654",
    privateKeyPem: ecPrivPem,
    nowSec: 1_000 + 49 * 60,
  });
  assert.equal(cached1, cached2);
  const cached3 = cache.getApnsJwt({
    keyId: "ABC1234567",
    teamId: "TEAM987654",
    privateKeyPem: ecPrivPem,
    nowSec: 1_000 + 51 * 60,
  });
  assert.notEqual(cached1, cached3);

  // RS256 FCM assertion verification + OAuth token cache
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const rsaPrivPem = rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const rsaPubPem = rsa.publicKey.export({ type: "spki", format: "pem" }).toString();
  const sa = {
    project_id: "lumenbox-push-test",
    client_email: "push@lumenbox-push-test.iam.gserviceaccount.com",
    private_key: rsaPrivPem,
    token_uri: "http://127.0.0.1/oauth2/token",
  };
  const { assertion } = signFcmServiceAccountAssertion({
    serviceAccount: sa,
    issuedAtSec: 1_795_000_000,
  });
  const [fh, fp, fsig] = assertion.split(".");
  assert.ok(fh && fp && fsig);
  const okRs256 = createVerify("RSA-SHA256")
    .update(`${fh}.${fp}`)
    .verify(createPublicKey(rsaPubPem), Buffer.from(fsig, "base64url"));
  assert.equal(okRs256, true);

  let oauthFetchCalls = 0;
  const tokA = await cache.getFcmAccessToken({
    serviceAccount: sa,
    nowSec: 2_000,
    fetchImpl: async () => {
      oauthFetchCalls += 1;
      return new Response(JSON.stringify({ access_token: "ya29.mock", expires_in: 3600 }), {
        status: 200,
      });
    },
  });
  const tokB = await cache.getFcmAccessToken({
    serviceAccount: sa,
    nowSec: 2_500,
    fetchImpl: async () => {
      oauthFetchCalls += 1;
      return new Response("{}", { status: 500 });
    },
  });
  assert.equal(tokA, "ya29.mock");
  assert.equal(tokB, "ya29.mock");
  assert.equal(oauthFetchCalls, 1);
});

test("PushDeviceStore preserves token across updates, supersedes stale install on reinstall, and guards race deactivation", () => {
  const store = new PushDeviceStore(":memory:");
  try {
    const first = store.register({
      appId: "io.lumenbox.app",
      deviceId: "dev-uuid-1111",
      platform: "ios",
      provider: "apns",
      nativeToken: "AABBCCDDEEFF00112233445566778899AABBCCDDEEFF00112233445566778899",
      environment: "production",
    });
    assert.ok(parseLumenPushToken(first.token));

    // Rotating native token for the same (appId, deviceId) returns the exact same LumenPushToken
    const rotated = store.register({
      appId: "io.lumenbox.app",
      deviceId: "dev-uuid-1111",
      platform: "ios",
      provider: "apns",
      nativeToken: "1111222233334444555566667777888811112222333344445555666677778888",
      environment: "development",
    });
    assert.equal(rotated.token, first.token);

    // Reinstall generates a new deviceId ("dev-uuid-2222") with the same native token -> supersedes old row!
    const reinstalled = store.register({
      appId: "io.lumenbox.app",
      deviceId: "dev-uuid-2222",
      platform: "ios",
      provider: "apns",
      nativeToken: "1111222233334444555566667777888811112222333344445555666677778888",
      environment: "development",
    });
    assert.notEqual(reinstalled.token, first.token);
    const oldRow = store.getByTokenId(first.tokenId);
    assert.equal(oldRow?.active, false);
    assert.equal(oldRow?.inactiveReason, "superseded");

    // Race-safe deactivation: if an old send fails for an outdated native token after the install
    // already registered a fresh native token, the fresh native token stays active!
    store.register({
      appId: "io.lumenbox.app",
      deviceId: "dev-uuid-2222",
      platform: "ios",
      provider: "apns",
      nativeToken: "9999999999999999999999999999999999999999999999999999999999999999",
      environment: "production",
    });
    const deactivatedStale = store.deactivateIfMatchingNativeToken(
      reinstalled.tokenId,
      "1111222233334444555566667777888811112222333344445555666677778888",
    );
    assert.equal(deactivatedStale, false);
    assert.equal(store.getByTokenId(reinstalled.tokenId)?.active, true);
  } finally {
    store.close();
  }
});

test("End-to-end: the gateway and the host's sendWakes carry zero plaintext, limit per recipient, and report DeviceNotRegistered (the server's half: client-api/push.test.ts)", async () => {
  const tmpHome = tempDir("lumenbox-push-e2e-");
  const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const ecPrivPem = ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const rsaPrivPem = rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const capturedApnsCalls: Array<{ url: string; headers: Headers; body: unknown }> = [];
  const capturedFcmCalls: Array<{ url: string; body: unknown }> = [];
  let apnsShouldReturnUnregistered = false;

  const mockProviderFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "fcm-access-tok", expires_in: 3600 }), {
        status: 200,
      });
    }
    if (url.includes("/3/device/")) {
      capturedApnsCalls.push({
        url,
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      if (apnsShouldReturnUnregistered) {
        return new Response(JSON.stringify({ reason: "Unregistered" }), { status: 410 });
      }
      return new Response("", { status: 200 });
    }
    if (url.includes("/messages:send")) {
      capturedFcmCalls.push({
        url,
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify({ name: "projects/p/messages/m1" }), { status: 200 });
    }
    throw new Error(`Unexpected provider URL: ${url}`);
  };

  const gateway = await startPushGatewayServer(0, "127.0.0.1", {
    allowedAppIds: ["io.lumenbox.ios", "io.lumenbox.android"],
    sendRateLimitPerRecipientPerMinute: 2,
    registerRateLimitPerMinute: 10,
    fetchImpl: mockProviderFetch,
    apns: {
      keyId: "KEY1234567",
      teamId: "TEAM123456",
      privateKeyPem: ecPrivPem,
      productionOrigin: "http://127.0.0.1:9",
    },
    fcm: {
      project_id: "lumenbox-proj",
      client_email: "svc@lumenbox-proj.iam.gserviceaccount.com",
      private_key: rsaPrivPem,
      token_uri: "http://127.0.0.1:9/oauth2/token",
      apiOrigin: "http://127.0.0.1:9",
    },
  });

  try {
    // 1. Disallowed appId is rejected with 403 APP_NOT_ALLOWED
    const badAppRes = await fetch(`${gateway.url}/v1/devices/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deviceId: "device-00000001",
        appId: "com.evil.clone",
        platform: "ios",
        pushToken: "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899",
      }),
    });
    assert.equal(badAppRes.status, 403);

    // 2. Register iOS and Android devices on the gateway
    const iosReg = (await (
      await fetch(`${gateway.url}/v1/devices/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deviceId: "ios-install-0001",
          appId: "io.lumenbox.ios",
          platform: "ios",
          pushToken: "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899",
        }),
      })
    ).json()) as { token: string };
    assert.ok(parseLumenPushToken(iosReg.token));

    const androidReg = (await (
      await fetch(`${gateway.url}/v1/devices/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deviceId: "and-install-0001",
          appId: "io.lumenbox.android",
          platform: "android",
          pushToken: "fcm_registration_token_example_1234567890",
        }),
      })
    ).json()) as { token: string };
    assert.ok(parseLumenPushToken(androidReg.token));

    // 3. Gateway strictly rejects any request attempting to send plaintext title/body!
    const leakAttempt = await fetch(`${gateway.url}/v1/push/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        to: iosReg.token,
        connId: "conn_corp_a",
        seq: 1,
        title: "Secret M&A Project",
      }),
    });
    assert.equal(leakAttempt.status, 400);

    // 4. The host wakes: one request of { to, connId, seq } per phone, through the gateway; nothing else is sent.
    const gatewayUrl = parsePushGatewayUrl(gateway.url);
    assert.ok("url" in gatewayUrl, JSON.stringify(gatewayUrl));
    const androidOnly = await sendWakes(gatewayUrl.url, [{ token: androidReg.token, connId: "conn_alice_org" }], 1);
    assert.deepEqual(androidOnly, { sent: 1, gone: [] });
    assert.equal(capturedApnsCalls.length, 0);
    assert.equal(capturedFcmCalls.length, 1);
    // The FCM payload has no title or body — only { kind: "wake", connId, seq }.
    assert.deepEqual(capturedFcmCalls[0]?.body, {
      message: {
        token: "fcm_registration_token_example_1234567890",
        android: { priority: "HIGH", ttl: "3600s" },
        data: { kind: "wake", connId: "conn_alice_org", seq: "1" },
      },
    });

    // 5. Both phones for one change: iOS gets an alert with mutable-content and the generic words, never the server's.
    const both = await sendWakes(gatewayUrl.url, [{ token: iosReg.token, connId: "conn_alice_org" }, { token: androidReg.token, connId: "conn_alice_org" }], 2);
    assert.deepEqual(both, { sent: 2, gone: [] });
    assert.equal(capturedApnsCalls.length, 1);
    assert.equal(capturedApnsCalls[0]?.headers.get("apns-priority"), "10");
    assert.equal(capturedApnsCalls[0]?.headers.get("apns-push-type"), "alert");
    assert.equal(capturedApnsCalls[0]?.headers.get("apns-topic"), "io.lumenbox.ios");
    assert.deepEqual(capturedApnsCalls[0]?.body, {
      aps: {
        alert: { title: "LumenBox", body: "New activity waiting" },
        "mutable-content": 1,
        sound: "default",
      },
      body: { connId: "conn_alice_org", seq: 2 },
    });

    // 7. Per-recipient rate limit: Android already received 2 sends in this minute (limit=2),
    //    while iOS received 1. Sending to both now throttles Android ONLY while iOS succeeds!
    const batchRes = await fetch(`${gateway.url}/v1/push/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        to: [iosReg.token, androidReg.token],
        connId: "conn_alice_org",
        seq: 2,
      }),
    });
    const batchTickets = (await batchRes.json()) as {
      data: Array<{ status: string; details?: { error?: string } }>;
    };
    assert.equal(batchTickets.data[0]?.status, "ok");
    assert.equal(batchTickets.data[1]?.status, "error");
    assert.equal(batchTickets.data[1]?.details?.error, "MessageRateExceeded");

    // 8. DeviceNotRegistered: register a fresh iOS device, simulate APNs 410 Unregistered, and the host is told
    //    which capability is gone (the device store forgets it: client-api/push.test.ts).
    const iosDeadReg = (await (
      await fetch(`${gateway.url}/v1/devices/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deviceId: "ios-uninstalled-0099",
          appId: "io.lumenbox.ios",
          platform: "ios",
          pushToken: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        }),
      })
    ).json()) as { token: string };

    apnsShouldReturnUnregistered = true;
    const told: string[] = [];
    const dead = await sendWakes(gatewayUrl.url, [{ token: iosDeadReg.token, connId: "conn_carol" }], 3, { gone: token => told.push(token) });
    assert.deepEqual(dead, { sent: 0, gone: [iosDeadReg.token] }, "the app is gone from that phone: the host is told which capability to forget");
    assert.deepEqual(told, [iosDeadReg.token], "as its batch is answered, so a later batch that fails loses nothing");
  } finally {
    await gateway.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("where wakes go: LumenBox's gateway unless AGENTBOX_PUSH_GATEWAY_URL says, https only (http on this machine), never where it redirects; quiet hours in their own zone, across midnight", async () => {
  assert.deepEqual(parsePushGatewayUrl(undefined), { url: DEFAULT_PUSH_GATEWAY_URL });
  assert.deepEqual(parsePushGatewayUrl("  "), { url: DEFAULT_PUSH_GATEWAY_URL });
  assert.deepEqual(parsePushGatewayUrl("https://push.example.com/some/path"), { url: "https://push.example.com" });
  assert.deepEqual(parsePushGatewayUrl("http://127.0.0.1:8123"), { url: "http://127.0.0.1:8123" });
  assert.ok("error" in parsePushGatewayUrl("http://push.example.com"), "a phone's capability is not sent in the clear");
  assert.ok("error" in parsePushGatewayUrl("not a url"));
  // A gateway that redirects: the capabilities are not carried on to where it points, checked by nobody.
  const elsewhere: string[] = [];
  const target = http.createServer((req, res) => { elsewhere.push(String(req.url)); res.end("{}"); });
  await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
  const redirecting = http.createServer((_req, res) => { res.writeHead(307, { location: `http://127.0.0.1:${(target.address() as net.AddressInfo).port}/v1/push/send` }); res.end(); });
  await new Promise<void>((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
  try {
    await assert.rejects(sendWakes(`http://127.0.0.1:${(redirecting.address() as net.AddressInfo).port}`, [{ token: "LumenPushToken[AAAAAAAAAAAAAAAAAAAAAA]", connId: "c1" }], 1));
    assert.deepEqual(elsewhere, [], "nothing reached the address it redirected to");
  } finally {
    redirecting.close();
    target.close();
  }
  const at = new Date("2026-11-28T15:30:00Z"); // 23:30 in Shanghai
  assert.equal(isWithinQuietHours({ from: "22:00", until: "07:00", timeZone: "Asia/Shanghai" }, at), true);
  assert.equal(isWithinQuietHours({ from: "22:00", until: "07:00", timeZone: "UTC" }, at), false);
  assert.equal(isWithinQuietHours({ from: "15:00", until: "16:00", timeZone: "UTC" }, at), true);
  assert.equal(isWithinQuietHours({ from: "15:31", until: "16:00", timeZone: "UTC" }, at), false, "to the minute");
  assert.equal(isWithinQuietHours(undefined, at), false);
});

test("quiet hours hold back completions only, across midnight and in the device's own zone; what needs the person goes and is shown silently; urgent is never held nor hushed (INV-2705)", () => {
  const night = { from: "23:00", until: "08:00", timeZone: "Asia/Shanghai" };
  const all = { level: "needs-you-and-completions", quiet: night } as const;
  const lateEvening = new Date("2026-11-28T15:30:00Z"), earlyMorning = new Date("2026-11-28T23:30:00Z"), afternoon = new Date("2026-11-28T06:00:00Z");
  // 23:30 and 07:30 in Shanghai are both inside one window that crosses midnight; 14:00 is not.
  assert.deepEqual([heldBack("completion", all, lateEvening), heldBack("completion", all, earlyMorning), heldBack("completion", all, afternoon)], ["quiet-hours", "quiet-hours", undefined]);
  for (const wake of ["needs-you", "urgent"] as const) assert.equal(heldBack(wake, all, lateEvening), undefined, `${wake} goes through quiet hours`);
  assert.deepEqual([silentAt("needs-you", night, earlyMorning), silentAt("urgent", night, earlyMorning), silentAt("needs-you", night, afternoon)], [true, false, false]);
  // The same instant in the zone the phone moved to: 23:30 UTC is mid-afternoon in Los Angeles, and nothing is held.
  const moved = { ...all, quiet: { ...night, timeZone: "America/Los_Angeles" } };
  assert.equal(heldBack("completion", moved, earlyMorning), undefined);
  // A phone that asked only for what needs the person never gets completions, quiet hours or not; urgent is held by nothing.
  assert.equal(heldBack("completion", { level: "needs-you" }, afternoon), "level");
  assert.equal(heldBack("urgent", { level: "needs-you", quiet: night }, earlyMorning), undefined, "nothing holds back urgent: not the level, not quiet hours");
});
