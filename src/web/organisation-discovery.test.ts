import { test } from "node:test";
import assert from "node:assert/strict";
import { organisationDiscoveryQr } from "./organisation-discovery.ts";

test("organisation discovery QR contains only a normalized HTTPS origin", () => {
  const shown = organisationDiscoveryQr("https://org.example.test/");
  assert.ok("link" in shown);
  assert.equal(shown.link, "lumenbox://org#server=https%3A%2F%2Forg.example.test");
  assert.equal(shown.serverOrigin, "https://org.example.test");
  const encodedServer = shown.link.match(/#server=(.+)$/)?.[1] ?? "";
  assert.equal(decodeURIComponent(encodedServer), shown.serverOrigin);
  assert.match(shown.qrSvg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.equal(new URL(shown.link).host, "org");
  assert.equal(new URLSearchParams(new URL(shown.link).hash.slice(1)).size, 1);
  assert.doesNotMatch(shown.link, /(?:code|token|invite)=/i);
});

test("organisation discovery QR refuses non-HTTPS and non-origin addresses", () => {
  for (const address of [
    undefined,
    "",
    "http://org.example.test",
    "https://user:password@org.example.test",
    "https://org.example.test/path",
    "https://org.example.test?tenant=acme",
  ]) {
    assert.deepEqual(organisationDiscoveryQr(address), { unavailableReason: "https-required" }, address ?? "undefined");
  }

  const longHost = `${Array(4).fill("a".repeat(60)).join(".")}.test`;
  assert.deepEqual(organisationDiscoveryQr(`https://${longHost}`), { unavailableReason: "too-long" });
});
