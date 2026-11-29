/** One address classification for the host's web reader and the egress relay (INV-1343). */

import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyAddress, forbiddenAddress, type AddressClass } from "./address.ts";
import { hardDeniedAddress } from "./hard-deny.ts";

/** Every IPv4 range the classifier names, by one address in it. */
const INSIDE: [string, AddressClass][] = [
  ["127.0.0.1", "loopback"],
  ["10.0.0.1", "private"],
  ["192.168.1.1", "private"],
  ["172.16.0.1", "private"],
  ["169.254.169.254", "link-local"],
  ["100.64.0.1", "carrier"],
  ["0.0.0.0", "unspecified"],
  ["224.0.0.1", "multicast"],
];

/** The two hex groups an IPv4 address is in IPv6 notation: 127.0.0.1 is 7f00:1. */
function hexGroups(v4: string): string {
  const [a, b, c, d] = v4.split(".").map(Number) as [number, number, number, number];
  return `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}

/**
 * The IPv6 spellings that carry an IPv4 address (RFC 4291 §2.5.5, RFC 6052, RFC 3056, RFC 4380),
 * each of which must be classified as the IPv4 address it carries.
 */
function ipv6Forms(v4: string): string[] {
  const hex = hexGroups(v4);
  const [a, b, c, d] = v4.split(".").map(Number) as [number, number, number, number];
  const client = [a, b, c, d].map(byte => byte ^ 0xff);
  const teredoClient = `${((client[0]! << 8) | client[1]!).toString(16)}:${((client[2]! << 8) | client[3]!).toString(16)}`;
  return [
    `::ffff:${v4}`, // mapped, dotted (a dual-stack socket's spelling)
    `::ffff:${hex}`, // mapped, hex (the URL parser's spelling)
    `[::ffff:${hex}]`,
    `::FFFF:${hex.toUpperCase()}`,
    `0:0:0:0:0:ffff:${hex}`,
    `0000:0000:0000:0000:0000:ffff:${v4}`,
    `::ffff:0:${hex}`, // IPv4-translated (RFC 2765)
    `::${hex}`, // IPv4-compatible, deprecated (RFC 4291 §2.5.5.1)
    `64:ff9b::${hex}`, // NAT64 well-known prefix (RFC 6052)
    `64:ff9b::${v4}`,
    `2002:${hex}::1`, // 6to4 (RFC 3056)
    `2001:0:808:808:0:0:${teredoClient}`, // Teredo: a public server, this address as the client
    `2001:0:${hex}:0:0:f7f7:f7f7`, // Teredo: this address as the server
  ];
}

test("an IPv4 address is classified as itself in every IPv6 spelling that carries it (INV-2363)", () => {
  for (const [v4, kind] of INSIDE) {
    assert.equal(classifyAddress(v4), kind, v4);
    for (const form of ipv6Forms(v4)) {
      // ::0.0.0.0 is ::, unspecified in its own right; the compatible form of 0.0.0.0 is no other address.
      assert.equal(classifyAddress(form), kind, `${form} carries ${v4}`);
      assert.notEqual(forbiddenAddress(form), undefined, form);
    }
  }
  // A public IPv4 address stays public in the forms meant for reaching one.
  for (const v4 of ["93.184.216.34", "8.8.8.8", "198.18.0.1"]) {
    assert.equal(classifyAddress(v4), "public", v4);
    for (const form of [`::ffff:${v4}`, `::ffff:${hexGroups(v4)}`, `64:ff9b::${hexGroups(v4)}`, `2002:${hexGroups(v4)}::1`]) {
      assert.equal(classifyAddress(form), "public", form);
    }
  }
});

test("classes, in both families", () => {
  const table: [string, AddressClass][] = [
    ["[::1]", "loopback"],
    ["0:0:0:0:0:0:0:1", "loopback"],
    ["::", "unspecified"],
    ["[::]", "unspecified"],
    ["172.31.0.1", "private"],
    ["fd00:ec2::254", "private"],
    ["64:ff9b:1::a00:1", "private"], // RFC 8215 local-use NAT64: whatever it reaches is the operator's own
    ["fe80::1", "link-local"],
    ["fe80::1%eth0", "link-local"],
    ["ff02::1", "multicast"],
    ["198.18.0.1", "public"], // the fake-IP range of transparent proxies stays reachable
    ["172.15.255.255", "public"],
    ["172.32.0.1", "public"],
    ["100.128.0.1", "public"],
    ["2606:4700::1111", "public"],
    ["2a00:1450:4001:80b::200e", "public"],
    ["2001:db8::1", "public"],
    // What a socket or the URL parser never hands over is not guessed at.
    ["1.2.3", "malformed"],
    ["127.1", "malformed"],
    ["0177.0.0.1", "malformed"],
    ["2130706433", "malformed"],
    ["localhost", "malformed"],
    ["1::2::3", "malformed"],
    ["", "malformed"],
  ];
  for (const [ip, kind] of table) assert.equal(classifyAddress(ip), kind, ip);
});

test("the web reader refuses everything inside; the relay refuses only metadata and the host off its channel ports", () => {
  const channels = { channelPorts: [7777] };
  assert.notEqual(forbiddenAddress("10.1.2.3"), undefined);
  assert.match(forbiddenAddress("::ffff:a9fe:a9fe") ?? "", /credentials/);
  assert.equal(hardDeniedAddress("10.1.2.3", 443, channels), undefined, "a box reaching the user's LAN is what the relay is for");
  assert.equal(hardDeniedAddress("::ffff:a00:1", 443, channels), undefined, "and the same LAN in IPv6 spelling");
  assert.equal(hardDeniedAddress("169.254.169.254", 80, channels), "cloud metadata address");
  assert.equal(hardDeniedAddress("fe80::1", 80, channels), "cloud metadata address");
  assert.equal(hardDeniedAddress("fd00:ec2::254", 80, channels), "cloud metadata address");
  assert.equal(hardDeniedAddress("fd00:ec2:0:0:0:0:0:254", 80, channels), "cloud metadata address");
  assert.match(hardDeniedAddress("127.0.0.1", 9, channels) ?? "", /host port 9 is not an explicit channel/);
  assert.match(hardDeniedAddress("0.0.0.0", 9, channels) ?? "", /host port 9/);
  for (const form of ipv6Forms("127.0.0.1")) assert.match(hardDeniedAddress(form, 9, channels) ?? "", /host port 9/, form);
  for (const form of ipv6Forms("169.254.169.254")) assert.equal(hardDeniedAddress(form, 80, channels), "cloud metadata address", form);
  assert.equal(hardDeniedAddress("127.0.0.1", 7777, channels), undefined);
  assert.equal(hardDeniedAddress("93.184.216.34", 443, channels), undefined);
});
